"""A window's accessibility elements as lines: one per control or text a model can act on or read.

An element is read in one batched message. A table or outline row is named by the first text of each of its cells
and shows its place in the list, #1 at the top; ax_walk.py decides which elements a snapshot reads.
"""

from __future__ import annotations

import json
from collections import deque
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Final, Protocol

from .ax_api import ATTRIBUTES, AxCallError, Frame

PRESS_ROLES: Final = frozenset(
	{
		"AXButton",
		"AXCheckBox",
		"AXRadioButton",
		"AXPopUpButton",
		"AXMenuButton",
		"AXMenuItem",
		"AXMenuBarItem",
		"AXLink",
		"AXDisclosureTriangle",
		"AXColorWell",
	}
)
VALUE_ROLES: Final = frozenset({"AXTextField", "AXTextArea", "AXComboBox", "AXSlider", "AXIncrementor", "AXDateField"})
MENU_ROLES: Final = frozenset({"AXPopUpButton", "AXMenuButton", "AXComboBox"})
TOGGLE_ROLES: Final = frozenset({"AXCheckBox", "AXRadioButton"})
TEXT_ROLES: Final = frozenset({"AXStaticText", "AXHeading"})
FIELD_ROLES: Final = frozenset({"AXTextField", "AXTextArea", "AXComboBox"})
ROW_ROLES: Final = frozenset({"AXRow"})
LIST_ROLES: Final = frozenset({"AXTable", "AXOutline", "AXList"})
# Containers worth a line of their own: where a dialog, menu or list sits.
CONTEXT_ROLES: Final = frozenset({"AXSheet", "AXPopover", "AXMenu"}) | LIST_ROLES
# Listed once they have a name: landmarks, and icons, whose description says what they show.
NAMED_ROLES: Final = frozenset({"AXGroup", "AXToolbar", "AXTabGroup", "AXRadioGroup", "AXImage"})
SHOWN_SUBROLES: Final = frozenset({"AXSearchField", "AXSecureTextField", "AXSwitch", "AXToggle"})
TEXT_LIMIT: Final = 80
# A query's matches show their text whole, up to this many characters: the way to read a long message or document.
FULL_TEXT_LIMIT: Final = 4000
# Apps show curly quotes where a model types straight ones: "Don't Save" names the button "Don\u2019t Save".
_STRAIGHT: Final = str.maketrans({"\u2018": "'", "\u2019": "'", "\u201c": '"', "\u201d": '"'})
# A row's name is the first text in each of its first cells, looked for this many levels into a cell and in at
# most this many reads per cell, so a row without text cannot stall a snapshot.
ROW_CELLS: Final = 8
CELL_DEPTH: Final = 3
CELL_READS: Final = 6
_CELL_TEXT_ROLES: Final = TEXT_ROLES | FIELD_ROLES
_CELL_ATTRIBUTES: Final = ("AXRole", "AXValue", "AXTitle", "AXDescription", "AXChildren")


class Reader(Protocol):
	def read(self, element: Any, attributes: Sequence[str] = ATTRIBUTES) -> dict[str, Any]: ...


class ElementError(ValueError):
	"""An element that cannot be named, found or given a value as asked; the message says what to do."""


@dataclass(frozen=True, slots=True)
class Node:
	"""One element as a line shows it: frame in target points, value as shown, and a row's place in its list; and what
	tells it apart once its app rebuilds it (see ax_ids): the id its app gave it, and its own title or description."""

	element: Any
	role: str
	subrole: str
	name: str
	value: str | None
	help: str
	frame: Frame | None
	flags: tuple[str, ...]
	path: tuple[int, ...]
	index: int | None = None
	identifier: str = ""
	title: str = ""

	@property
	def shown_role(self) -> str:
		return self.subrole if self.subrole in SHOWN_SUBROLES else self.role

	@property
	def actions(self) -> tuple[str, ...]:
		kinds = (("press", PRESS_ROLES), ("set_value", VALUE_ROLES), ("show_menu", MENU_ROLES), ("select", ROW_ROLES))
		return tuple(action for action, roles in kinds if self.role in roles)


@dataclass(frozen=True, slots=True)
class Selector:
	"""Listed elements by name (contained, any case), role (AX prefix optional) and exactly what they show (see
	shown); all given must match."""

	name: str | None = None
	role: str | None = None
	value: str | None = None

	def matches(self, node: Node) -> bool:
		return (
			(self.role is None or _bare(self.role) in (_bare(node.role), _bare(node.subrole)))
			and (self.name is None or fold(self.name) in fold(node.name))
			and (self.value is None or shown(node) == self.value)
		)

	def describe(self) -> str:
		parts = [self.role or "element"]
		if self.name is not None:
			parts.append(quote(self.name))
		if self.value is not None:
			parts.append(f"={quote(self.value)}")
		return " ".join(parts)


def describe(reader: Reader, element: Any) -> Node:
	"""Read one element as a line would show it."""
	return to_node(reader, element, reader.read(element), ())


def to_node(
	reader: Reader, element: Any, values: dict[str, Any], path: tuple[int, ...], *, focused: bool = False
) -> Node:
	role = str(values.get("AXRole", ""))
	subrole = str(values.get("AXSubrole", ""))
	position, size = values.get("AXPosition"), values.get("AXSize")
	flags = (
		("disabled", values.get("AXEnabled") is False),
		("focused", focused),
		("selected", values.get("AXSelected") is True),
	)
	name = _row_name(reader, values) if role in ROW_ROLES else _name(reader, role, values)
	index = values.get("AXIndex")
	return Node(
		element=element,
		role=role,
		subrole=subrole,
		name=name,
		value=_value(role, subrole, values.get("AXValue"), name),
		help=_clean(values.get("AXHelp")),
		frame=None if position is None or size is None else (*position, *size),
		flags=tuple(flag for flag, on in flags if on),
		path=path,
		index=index + 1 if role in ROW_ROLES and isinstance(index, int) else None,
		identifier=_identifier(values),
		title=_clean(values.get("AXTitle")) or _clean(values.get("AXDescription")),
	)


def listed(node: Node) -> bool:
	"""Whether a node gets a line: controls, text, focus, tooltips and named landmarks, when visible."""
	if node.frame is not None and (node.frame[2] <= 0 or node.frame[3] <= 0):
		return False
	if node.actions or node.role in CONTEXT_ROLES or "focused" in node.flags:
		return True
	if node.role in TEXT_ROLES:
		return bool(node.name)
	return bool(node.help) or (node.role in NAMED_ROLES and bool(node.name))


def line(node: Node, element_id: str, place: Callable[[Frame | None], str], limit: int = TEXT_LIMIT) -> str:
	"""`[e12] AXButton "Apply" @412,300 80x22 [press]`, plus value, tooltip and state when present; each text is
	clipped to `limit` characters."""
	parts = [f"[{element_id}]", label(node, limit)]
	if node.value is not None:
		parts.append(f"={quote(node.value, limit) if node.role not in TOGGLE_ROLES else node.value}")
	parts.append(place(node.frame))
	if node.actions:
		parts.append(f"[{','.join(node.actions)}]")
	if node.help:
		parts.append(f"help={quote(node.help, limit)}")
	parts.extend(node.flags)
	return " ".join(part for part in parts if part)


def label(node: Node, limit: int = TEXT_LIMIT) -> str:
	"""`AXButton "Apply"`; a row also says its place, `AXRow #2 "Banana"`."""
	shown = node.shown_role if node.index is None else f"{node.shown_role} #{node.index}"
	return f"{shown} {quote(node.name, limit)}" if node.name else shown


def shown(node: Node) -> str | None:
	"""What a check by value compares: the value; an element that holds none, as a row, button or text, shows its name."""
	return node.value if node.value is not None or node.role in VALUE_ROLES else node.name


def mentions(node: Node, query: str) -> bool:
	"""Whether a query names the node: its role, name, value or tooltip contains it, in any case."""
	text = " ".join((node.role, node.subrole, node.name, node.value or "", node.help))
	return fold(query) in fold(text)


def fold(text: str) -> str:
	"""Text as names compare: in any case, with curly quotes as straight ones."""
	return text.translate(_STRAIGHT).casefold()


def quote(text: str, limit: int = TEXT_LIMIT) -> str:
	shown = text if len(text) <= limit else f"{text[: limit - 3]}..."
	return json.dumps(shown, ensure_ascii=False)


def _name(reader: Reader, role: str, values: dict[str, Any]) -> str:
	"""Title or description, else the linked label, else the text itself, a placeholder or a developer id."""
	for attribute in ("AXTitle", "AXDescription"):
		if text := _clean(values.get(attribute)):
			return text
	label_element = values.get("AXTitleUIElement")
	if label_element is not None:
		try:
			label_values = reader.read(label_element, ("AXValue", "AXTitle"))
		except AxCallError:
			label_values = {}
		if text := _clean(label_values.get("AXValue")) or _clean(label_values.get("AXTitle")):
			return text
	if role in TEXT_ROLES:
		return _clean(values.get("AXValue"))
	named = _clean(values.get("AXPlaceholderValue")) or _identifier(values)
	if named or not values.get("AXSubrole") or (role not in PRESS_ROLES and role not in VALUE_ROLES):
		return named
	# A standard control without a label is named by what its subrole is: "close button", "search text field".
	return _clean(values.get("AXRoleDescription"))


def _identifier(values: dict[str, Any]) -> str:
	"""The developer id an app gave the element. AppKit numbers its own views "_NS:123", which says nothing about them."""
	identifier = _clean(values.get("AXIdentifier"))
	return "" if identifier.startswith("_NS:") else identifier


def find_under(
	reader: Reader, element: Any, wanted: Callable[[dict[str, Any]], bool], reads: int = CELL_READS
) -> tuple[Any, dict[str, Any]] | None:
	"""The first element at or under element, breadth first within CELL_DEPTH levels and reads reads, whose values
	wanted accepts, with those values; None when there is none or the app stops answering."""
	pending: deque[tuple[Any, int]] = deque([(element, 0)])
	for _ in range(reads):
		if not pending:
			return None
		current, depth = pending.popleft()
		try:
			values = reader.read(current, _CELL_ATTRIBUTES)
		except AxCallError:
			return None
		if wanted(values):
			return current, values
		if depth < CELL_DEPTH:
			pending.extend((child, depth + 1) for child in values.get("AXChildren", [])[:ROW_CELLS])
	return None


def _row_name(reader: Reader, values: dict[str, Any]) -> str:
	"""A row's title or description, else the first text in each of its first cells, joined by " | "."""
	own = _clean(values.get("AXTitle")) or _clean(values.get("AXDescription"))
	if own:
		return own
	texts: list[str] = []
	for cell in values.get("AXChildren", [])[:ROW_CELLS]:
		found = find_under(reader, cell, _shows_text)
		if found is not None:
			texts.append(_text_of(found[1]))
	return " | ".join(texts)


def _shows_text(values: dict[str, Any]) -> bool:
	return values.get("AXRole") in _CELL_TEXT_ROLES and bool(_text_of(values))


def _text_of(values: dict[str, Any]) -> str:
	return _clean(values.get("AXValue")) or _clean(values.get("AXTitle")) or _clean(values.get("AXDescription"))


def _value(role: str, subrole: str, raw: Any, name: str) -> str | None:
	if role in TEXT_ROLES:
		# Text is its own name, so only a labelled text ("Status") shows its text as a value.
		text = _clean(raw)
		return text if text and text != name else None
	if raw is None or subrole == "AXSecureTextField":
		return None
	if role in TOGGLE_ROLES and isinstance(raw, (int, float)):
		return {0: "off", 1: "on", 2: "mixed"}.get(int(raw), f"{raw:g}")
	if role not in VALUE_ROLES and role not in MENU_ROLES:
		return None
	if isinstance(raw, bool):
		return "on" if raw else "off"
	if isinstance(raw, (int, float)):
		return f"{raw:g}"
	return _clean(raw)


def _clean(text: Any) -> str:
	return " ".join(text.split()) if isinstance(text, str) else ""


def _bare(role: str) -> str:
	return role.casefold().removeprefix("ax")

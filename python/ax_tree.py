"""A window's accessibility tree, compactly: one line per control or text a model can act on or read.

The walk reads each element's attributes in one batched message, breadth first from the window, within a
node, depth, per-container and time budget, so a huge list or a slow app cannot stall a snapshot.
"""

from __future__ import annotations

import json
from collections import deque
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Final, Protocol

from .ax_api import ATTRIBUTES, AxCallError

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
# Containers worth a line of their own: where a dialog, menu or list sits.
CONTEXT_ROLES: Final = frozenset({"AXSheet", "AXPopover", "AXMenu", "AXList", "AXTable", "AXOutline"})
NAMED_ROLES: Final = frozenset({"AXGroup", "AXToolbar", "AXTabGroup", "AXRadioGroup"})
SHOWN_SUBROLES: Final = frozenset({"AXSearchField", "AXSecureTextField", "AXSwitch", "AXToggle"})
TEXT_LIMIT: Final = 80

Frame = tuple[float, float, float, float]


class Reader(Protocol):
	def read(self, element: Any, attributes: Sequence[str] = ATTRIBUTES) -> dict[str, Any]: ...


class ElementError(ValueError):
	"""An element that cannot be named, found or given a value as asked; the message says what to do."""


@dataclass(frozen=True, slots=True)
class Limits:
	"""How much of a window one walk reads."""

	nodes: int = 250
	depth: int = 40
	children: int = 60
	seconds: float = 3.0


@dataclass(frozen=True, slots=True)
class Node:
	"""One element as a line shows it; frame is in target points, value is the shown text of its value."""

	element: Any
	role: str
	subrole: str
	name: str
	value: str | None
	help: str
	frame: Frame | None
	flags: tuple[str, ...]
	path: tuple[int, ...]

	@property
	def shown_role(self) -> str:
		return self.subrole if self.subrole in SHOWN_SUBROLES else self.role

	@property
	def actions(self) -> tuple[str, ...]:
		kinds = (("press", PRESS_ROLES), ("set_value", VALUE_ROLES), ("show_menu", MENU_ROLES))
		return tuple(action for action, roles in kinds if self.role in roles)


@dataclass(frozen=True, slots=True)
class Walk:
	"""The listed elements in tree order, how many elements were read, and what the walk left out."""

	nodes: tuple[Node, ...]
	visited: int
	notes: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Selector:
	"""Listed elements by name (contained, any case), role (AX prefix optional) and exact value; all given must match."""

	name: str | None = None
	role: str | None = None
	value: str | None = None

	def matches(self, node: Node) -> bool:
		return (
			(self.role is None or _bare(self.role) in (_bare(node.role), _bare(node.subrole)))
			and (self.name is None or self.name.casefold() in node.name.casefold())
			and (self.value is None or node.value == self.value)
		)

	def describe(self) -> str:
		parts = [self.role or "element"]
		if self.name is not None:
			parts.append(quote(self.name))
		if self.value is not None:
			parts.append(f"={quote(self.value)}")
		return " ".join(parts)


def walk(reader: Reader, roots: Sequence[Any], limits: Limits, now: Callable[[], float], focus: Any = None) -> Walk:
	"""Read the elements under roots breadth first within limits, and list those worth a line; focus is flagged."""
	deadline = now() + limits.seconds
	queue: deque[tuple[Any, tuple[int, ...]]] = deque((root, (index,)) for index, root in enumerate(roots))
	nodes: list[Node] = []
	visited = unreadable = trimmed = 0
	notes: list[str] = []
	while queue:
		if visited >= limits.nodes or now() >= deadline:
			reason = f"{limits.nodes}-element" if visited >= limits.nodes else f"{limits.seconds:g} s"
			notes.append(f"stopped at the {reason} limit with {len(queue)} or more elements unread")
			break
		element, path = queue.popleft()
		visited += 1
		try:
			values = reader.read(element)
		except AxCallError:
			unreadable += 1
			continue
		node = to_node(reader, element, values, path, focused=focus is not None and element == focus)
		if listed(node):
			nodes.append(node)
		children = values.get("AXChildren", [])
		if len(path) < limits.depth:
			trimmed += max(0, len(children) - limits.children)
			queue.extend((child, (*path, index)) for index, child in enumerate(children[: limits.children]))
	if trimmed:
		notes.append(f"skipped {trimmed} children past the first {limits.children} of long containers")
	if unreadable:
		notes.append(f"{unreadable} elements could not be read")
	nodes.sort(key=lambda node: node.path)
	return Walk(tuple(nodes), visited, tuple(notes))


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
	return Node(
		element=element,
		role=role,
		subrole=subrole,
		name=_name(reader, role, values),
		value=_value(role, subrole, values.get("AXValue")),
		help=_clean(values.get("AXHelp")),
		frame=None if position is None or size is None else (*position, *size),
		flags=tuple(flag for flag, on in flags if on),
		path=path,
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


def line(node: Node, element_id: str, place: Callable[[Frame | None], str]) -> str:
	"""`[e12] AXButton "Apply" @412,300 80x22 [press]`, plus value, tooltip and state when present."""
	parts = [f"[{element_id}]", label(node)]
	if node.value is not None:
		parts.append(f"={quote(node.value) if node.role not in TOGGLE_ROLES else node.value}")
	parts.append(place(node.frame))
	if node.actions:
		parts.append(f"[{','.join(node.actions)}]")
	if node.help:
		parts.append(f"help={quote(node.help)}")
	parts.extend(node.flags)
	return " ".join(part for part in parts if part)


def label(node: Node) -> str:
	return f"{node.shown_role} {quote(node.name)}" if node.name else node.shown_role


def mentions(node: Node, query: str) -> bool:
	"""Whether a query names the node: its role, name, value or tooltip contains it, in any case."""
	text = " ".join((node.role, node.subrole, node.name, node.value or "", node.help))
	return query.casefold() in text.casefold()


def quote(text: str) -> str:
	shown = text if len(text) <= TEXT_LIMIT else f"{text[: TEXT_LIMIT - 3]}..."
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
	identifier = _clean(values.get("AXIdentifier"))
	# AppKit numbers its own views "_NS:123"; only identifiers an app chose say what an element is.
	return _clean(values.get("AXPlaceholderValue")) or ("" if identifier.startswith("_NS:") else identifier)


def _value(role: str, subrole: str, raw: Any) -> str | None:
	if raw is None or subrole == "AXSecureTextField" or role in TEXT_ROLES:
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

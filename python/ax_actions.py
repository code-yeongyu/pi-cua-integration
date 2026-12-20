"""Acting on one accessibility element: press it, focus it, open its menu, select it, or give it a value.

set_value works by role: text goes in through the focused field, a pop-up or menu button picks the menu item
with that title, a checkbox or radio button is pressed only when it is not already in that state, and a slider
or stepper takes a number. A table or outline row is selected the way a click selects it, and focus and set_value
on a row act on its editable cell. No action moves the pointer or types, so they work on windows in the background.
"""

from __future__ import annotations

import contextlib
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Final, Literal, get_args

from . import ax_tree
from .ax_api import CANNOT_COMPLETE, Api, AxCallError
from .ax_session import element_target
from .ax_tree import ElementError
from .input_actions import assert_never

Action = Literal["press", "set_value", "focus", "show_menu", "select"]
_ACTIONS: Final[dict[Any, Action]] = {action: action for action in get_args(Action)}
PICK_ROLES: Final = frozenset({"AXPopUpButton", "AXMenuButton"})
# A row's editable cell is looked for in at most this many reads.
FIELD_READS: Final = 24
# AppKit tracks a pop-up's menu inside the press, so the press may not answer until the menu closes: give up on the
# answer quickly and look for the opened menu instead. Pressing an item answers at once too, but the app takes the
# choice only after the menu's closing flash, a few hundred milliseconds later.
MENU_OPEN_TIMEOUT_S: Final = 0.25
MENU_WAIT_S: Final = 1.0
MENU_POLL_S: Final = 0.05
ON: Final = frozenset({"1", "on", "true", "yes", "checked"})
OFF: Final = frozenset({"0", "off", "false", "no", "unchecked"})


@dataclass(frozen=True, slots=True)
class ActRequest:
	"""An action on one element: an id from the latest tree, or a selector resolved when the action runs."""

	action: Action
	value: str | None
	target: str | ax_tree.Selector

	@classmethod
	def parse(cls, params: Mapping[str, Any]) -> ActRequest:
		action, value = _ACTIONS.get(params.get("action")), params.get("value")
		if action is None:
			raise ValueError(f"action must be one of {', '.join(_ACTIONS)}, got {params.get('action')!r}.")
		if action == "set_value" and not isinstance(value, str):
			raise ValueError("set_value needs a value (string).")
		return cls(action, value if isinstance(value, str) else None, element_target(params))


@dataclass(frozen=True, slots=True)
class Waiting:
	"""How an action waits inside its worker thread for a menu to open."""

	now: Callable[[], float] = time.monotonic
	sleep: Callable[[float], None] = time.sleep


def perform(api: Api, node: ax_tree.Node, request: ActRequest, waiting: Waiting = Waiting()) -> str:
	"""Run the request's action on a resolved element and say what was done."""
	shown = ax_tree.label(node)
	match request.action:
		case "press":
			api.perform(node.element, "AXPress")
			if node.role == "AXRadioButton" and not _on(api.read(node.element, ("AXValue",)).get("AXValue")):
				# Some apps (a spreadsheet's sheet tabs) list tabs as radio buttons that ignore AXPress.
				return f"Pressed {shown}, but it did not become selected; the app ignores the press, so click it instead."
			return f"Pressed {shown}."
		case "show_menu":
			api.perform(node.element, "AXShowMenu")
			return f"Opened the menu of {shown}."
		case "focus":
			field = _cell_field(api, node)
			api.set(field.element, "AXFocused", True)
			return f"Focused {ax_tree.label(field)}."
		case "set_value":
			value = request.value or ""
			if node.role in PICK_ROLES:
				return _pick(api, node, value, waiting)
			if node.role in ax_tree.TOGGLE_ROLES:
				return _toggle(api, node, value)
			return _enter(api, _cell_field(api, node), value)
		case "select":
			return _select(api, node)
		case unreachable:
			assert_never(unreachable)


def _on(value: Any) -> bool:
	return str(value).strip().lower() in ON


def _select(api: Api, node: ax_tree.Node) -> str:
	"""Select an element; a row becomes the list's selected row, as a click on it would make it."""
	shown = ax_tree.label(node)
	if "selected" in node.flags:
		return f"{shown} is already selected."
	list_element = api.read(node.element, ("AXParent",)).get("AXParent") if node.role in ax_tree.ROW_ROLES else None
	try:
		if list_element is None:
			api.set(node.element, "AXSelected", True)
		else:
			api.set(list_element, "AXSelectedRows", [node.element])
	except AxCallError:
		if list_element is None:
			raise
		api.set(node.element, "AXSelected", True)
	if api.read(node.element, ("AXSelected",)).get("AXSelected") is True:
		return f"Selected {shown}."
	return f"Asked to select {shown}, but the app kept its selection where it was; look for a dialog it opened."


def _cell_field(api: Api, node: ax_tree.Node) -> ax_tree.Node:
	"""What focus and set_value act on: a row's first editable cell, any other element itself."""
	if node.role not in ax_tree.ROW_ROLES:
		return node
	found = ax_tree.find_under(api, node.element, _is_field, FIELD_READS)
	if found is None:
		raise ElementError(f"{ax_tree.label(node)} has no editable cell; select it, then edit the fields it shows.")
	return ax_tree.describe(api, found[0])


def _is_field(values: dict[str, Any]) -> bool:
	return values.get("AXRole") in ax_tree.FIELD_ROLES


def _pick(api: Api, node: ax_tree.Node, value: str, waiting: Waiting) -> str:
	"""Open the element's menu and press the item titled value (exactly, else the one title containing it)."""
	shown = ax_tree.label(node)
	if node.value is not None and ax_tree.fold(node.value) == ax_tree.fold(value):
		return f"{shown} already shows {ax_tree.quote(node.value)}."
	try:
		api.perform(node.element, "AXPress", MENU_OPEN_TIMEOUT_S)
	except AxCallError as error:
		if error.code != CANNOT_COMPLETE:
			raise
	menu = _poll(waiting, lambda: _child_menu(api, node.element))
	if menu is None:
		raise ElementError(f"Pressing {shown} opened no menu; press it, then read the tree again and press the item.")
	# A web pop-up's menu (Chromium, Electron) shows its items before it names them.
	items = _poll(waiting, lambda: _named_items(api, menu)) or _menu_items(api, menu)
	wanted = ax_tree.fold(value)
	exact = [item for item in items if ax_tree.fold(item[1]) == wanted]
	partial = [item for item in items if wanted in ax_tree.fold(item[1])]
	chosen = exact or (partial if len(partial) == 1 else [])
	if not chosen:
		api.perform(menu, "AXCancel")
		titles = ", ".join(ax_tree.quote(title) for _, title in items if title)
		raise ElementError(f"{shown} has no single item {ax_tree.quote(value)}; its items are {titles}.")
	item, title = chosen[0]
	api.perform(item, "AXPress")
	if not _poll(waiting, lambda: _child_menu(api, node.element) is None):
		# A web pop-up's menu (Chromium, Electron) can let a press that lands while it is still opening go by.
		with contextlib.suppress(AxCallError):
			api.perform(item, "AXPress")
	return _chosen(api, node, menu, title, waiting)


def _chosen(api: Api, node: ax_tree.Node, menu: Any, title: str, waiting: Waiting) -> str:
	"""Say the item is picked once its menu has closed and, for a pop-up, the pop-up shows it."""
	shown = ax_tree.label(node)
	if not _poll(waiting, lambda: _child_menu(api, node.element) is None):
		# Already closed if it shut since the last look: the element is gone then.
		with contextlib.suppress(AxCallError):
			api.perform(menu, "AXCancel")
		raise ElementError(f"{shown} kept its menu open after {ax_tree.quote(title)} was pressed; it was closed unchosen.")
	if node.role == "AXPopUpButton":
		now = str(api.read(node.element, ("AXValue",)).get("AXValue", ""))
		if ax_tree.fold(now) != ax_tree.fold(title):
			raise ElementError(f"{ax_tree.quote(title)} was pressed, but {shown} shows {ax_tree.quote(now)}.")
	return f"Picked {ax_tree.quote(title)} in {shown}."


def _poll(waiting: Waiting, probe: Callable[[], Any]) -> Any:
	"""Ask probe until it answers something true or MENU_WAIT_S passes; its last answer."""
	deadline = waiting.now() + MENU_WAIT_S
	while not (answer := probe()) and waiting.now() < deadline:
		waiting.sleep(MENU_POLL_S)
	return answer


def _child_menu(api: Api, element: Any) -> Any | None:
	for child in api.read(element, ("AXChildren",)).get("AXChildren", []):
		if api.read(child, ("AXRole",)).get("AXRole") == "AXMenu":
			return child
	return None


def _named_items(api: Api, menu: Any) -> list[tuple[Any, str]]:
	items = _menu_items(api, menu)
	return items if any(title for _, title in items) else []


def _menu_items(api: Api, menu: Any) -> list[tuple[Any, str]]:
	items: list[tuple[Any, str]] = []
	for child in api.read(menu, ("AXChildren",)).get("AXChildren", []):
		values = api.read(child, ("AXRole", "AXTitle", "AXDescription", "AXValue"))
		if values.get("AXRole") == "AXMenuItem":
			title = next((str(values[key]) for key in ("AXTitle", "AXDescription", "AXValue") if values.get(key)), "")
			items.append((child, " ".join(title.split())))
	return items


def _toggle(api: Api, node: ax_tree.Node, value: str) -> str:
	shown = ax_tree.label(node)
	wanted = value.strip().casefold()
	if wanted not in ON | OFF:
		raise ElementError(f"{shown} takes on or off, not {value!r}.")
	if (node.value == "on") == (wanted in ON):
		return f"{shown} is already {node.value or 'off'}."
	if node.role == "AXRadioButton" and wanted in OFF:
		raise ElementError(f"{shown} turns off only when another choice is picked; set that one on instead.")
	api.perform(node.element, "AXPress")
	return f"Turned {shown} {'on' if wanted in ON else 'off'}."


def _enter(api: Api, node: ax_tree.Node, value: str) -> str:
	shown = ax_tree.label(node)
	unfocused = ""
	current = api.read(node.element, ("AXFocused", "AXValue"))
	if node.role in ax_tree.FIELD_ROLES and current.get("AXFocused") is not True:
		# Focus first so the text goes in through the field editor, as typing would, and apps that watch edits see it.
		try:
			api.set(node.element, "AXFocused", True)
		except AxCallError as error:
			unfocused = f" It could not be focused first ({error})."
	api.set(node.element, "AXValue", _typed(current.get("AXValue"), value, shown))
	return f"Set {shown} to {ax_tree.quote(value)}.{unfocused}"


def _typed(current: Any, value: str, shown: str) -> Any:
	"""The value in the type the element holds, so a slider or stepper gets a number."""
	if isinstance(current, bool):
		return value.strip().casefold() in ON
	if not isinstance(current, (int, float)):
		return value
	try:
		number = float(value)
	except ValueError as error:
		raise ElementError(f"{shown} holds a number; {value!r} is not one.") from error
	return int(number) if isinstance(current, int) and number.is_integer() else number

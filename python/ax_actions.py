"""Acting on one accessibility element: press it, focus it, open its menu, or give it a value.

set_value works by role: text goes in through the focused field, a pop-up or menu button picks the menu item
with that title, a checkbox or radio button is pressed only when it is not already in that state, and a slider
or stepper takes a number. No action moves the pointer or types, so they work on windows in the background.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Final, Literal, get_args

from . import ax_tree
from .ax_api import CANNOT_COMPLETE, Api, AxCallError
from .ax_session import text_param
from .ax_tree import ElementError
from .input_actions import assert_never

Action = Literal["press", "set_value", "focus", "show_menu"]
_ACTIONS: Final[dict[Any, Action]] = {action: action for action in get_args(Action)}
TEXT_INPUT_ROLES: Final = frozenset({"AXTextField", "AXTextArea", "AXComboBox"})
PICK_ROLES: Final = frozenset({"AXPopUpButton", "AXMenuButton"})
# AppKit tracks a pop-up's menu inside the press, so the press may not answer until the menu closes: give up on the
# answer quickly and look for the opened menu instead.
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
		element_id = text_param(params.get("id"))
		selector = ax_tree.Selector(name=text_param(params.get("name")), role=text_param(params.get("role")))
		if (element_id is None) == (selector == ax_tree.Selector()):
			raise ValueError("Name the element either by id or by name and/or role.")
		return cls(action, value if isinstance(value, str) else None, element_id or selector)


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
			return f"Pressed {shown}."
		case "show_menu":
			api.perform(node.element, "AXShowMenu")
			return f"Opened the menu of {shown}."
		case "focus":
			api.set(node.element, "AXFocused", True)
			return f"Focused {shown}."
		case "set_value":
			value = request.value or ""
			if node.role in PICK_ROLES:
				return _pick(api, node, value, waiting)
			if node.role in ax_tree.TOGGLE_ROLES:
				return _toggle(api, node, value)
			return _enter(api, node, value)
		case unreachable:
			assert_never(unreachable)


def _pick(api: Api, node: ax_tree.Node, value: str, waiting: Waiting) -> str:
	"""Open the element's menu and press the item titled value (exactly, else the one title containing it)."""
	shown = ax_tree.label(node)
	if node.value is not None and node.value.casefold() == value.casefold():
		return f"{shown} already shows {ax_tree.quote(node.value)}."
	try:
		api.perform(node.element, "AXPress", MENU_OPEN_TIMEOUT_S)
	except AxCallError as error:
		if error.code != CANNOT_COMPLETE:
			raise
	menu = _opened_menu(api, node.element, waiting)
	if menu is None:
		raise ElementError(f"Pressing {shown} opened no menu; press it, then press the item from cua_ui_tree.")
	items = _menu_items(api, menu)
	wanted = value.casefold()
	exact = [item for item in items if item[1].casefold() == wanted]
	partial = [item for item in items if wanted in item[1].casefold()]
	chosen = exact or (partial if len(partial) == 1 else [])
	if not chosen:
		api.perform(menu, "AXCancel")
		titles = ", ".join(ax_tree.quote(title) for _, title in items if title)
		raise ElementError(f"{shown} has no single item {ax_tree.quote(value)}; its items are {titles}.")
	item, title = chosen[0]
	api.perform(item, "AXPress")
	return f"Picked {ax_tree.quote(title)} in {shown}."


def _opened_menu(api: Api, element: Any, waiting: Waiting) -> Any | None:
	deadline = waiting.now() + MENU_WAIT_S
	while True:
		for child in api.read(element, ("AXChildren",)).get("AXChildren", []):
			if api.read(child, ("AXRole",)).get("AXRole") == "AXMenu":
				return child
		if waiting.now() >= deadline:
			return None
		waiting.sleep(MENU_POLL_S)


def _menu_items(api: Api, menu: Any) -> list[tuple[Any, str]]:
	items: list[tuple[Any, str]] = []
	for child in api.read(menu, ("AXChildren",)).get("AXChildren", []):
		values = api.read(child, ("AXRole", "AXTitle"))
		if values.get("AXRole") == "AXMenuItem":
			items.append((child, " ".join(str(values.get("AXTitle", "")).split())))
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
	if node.role in TEXT_INPUT_ROLES and current.get("AXFocused") is not True:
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

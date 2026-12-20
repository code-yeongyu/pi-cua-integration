"""The steps of a batch request, all parsed before the first one runs, so a malformed step changes nothing."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import Any, Final

from . import ax_actions, ax_tree, list_reorder
from .ax_api import AxUnavailableError
from .ax_session import text_param
from .batch_dialogs import Rule
from .input_actions import Kind, Point, assert_never

MAX_STEPS: Final = 64
WAIT_DEFAULT_MS: Final = 3000
WAIT_MAX_MS: Final = 15000

Action = Callable[[], Awaitable[None]]


@dataclass(frozen=True, slots=True)
class Input:
	"""A pointer or keyboard step: its kind, the target point it acts at first (None for text and keys), its run."""

	kind: Kind
	point: Point | None
	run: Action


ParseInput = Callable[[str, Mapping[str, Any]], Input]


@dataclass(frozen=True, slots=True)
class AxAct:
	request: ax_actions.ActRequest


@dataclass(frozen=True, slots=True)
class Reorder:
	request: list_reorder.ReorderRequest


@dataclass(frozen=True, slots=True)
class WaitFor:
	selector: ax_tree.Selector
	gone: bool
	timeout_ms: int
	element_id: str | None = None


@dataclass(frozen=True, slots=True)
class WaitScreen:
	timeout_ms: int


@dataclass(frozen=True, slots=True)
class Expect:
	selector: ax_tree.Selector
	gone: bool
	element_id: str | None = None


@dataclass(frozen=True, slots=True)
class Pause:
	"""Wait at most ms for the screen to change after the last action and hold still, never failing; with rest, hold
	still all of ms, as a tooltip needs after a move."""

	ms: int
	rest: bool = False


def named(selector: ax_tree.Selector, element_id: str | None) -> str:
	"""What a wait or check looks for, as its messages name it: the selector, or the id and the value it must show."""
	if element_id is None:
		return selector.describe()
	return element_id if selector.value is None else f"{element_id} ={ax_tree.quote(selector.value)}"


@dataclass(frozen=True, slots=True)
class UseApp:
	"""Act in another app from this step on: its window is read and, in front, it comes to the front."""

	app: str


Step = Input | AxAct | Reorder | WaitFor | WaitScreen | Expect | Pause | UseApp
ACTIONS: Final = (Input, AxAct, Reorder)


def planned(following: tuple[Step, ...]) -> ax_tree.Selector | None:
	"""The elements the next step after any pauses names: a dialog that shows one of them is the one the steps planned
	for."""
	for step in following:
		match step:
			case Pause() | UseApp():
				continue
			case (
				AxAct(request=ax_actions.ActRequest(target=ax_tree.Selector() as selector))
				| Reorder(request=list_reorder.ReorderRequest(target=ax_tree.Selector() as selector))
			):
				return selector
			case (
				WaitFor(selector=selector, gone=False, element_id=None)
				| Expect(selector=selector, gone=False, element_id=None)
			):
				return selector
			case AxAct() | Reorder() | WaitFor() | Expect() | Input() | WaitScreen():
				return None
			case unreachable:
				assert_never(unreachable)
	return None


@dataclass(frozen=True, slots=True)
class Plan:
	"""Parsed steps, how to observe the end (a settled screenshot, the tree's changes, or both), and the on_dialog rule."""

	steps: tuple[Step, ...]
	screenshot: bool
	tree: bool
	rule: Rule | None = None

	def names(self, element_id: str, node: ax_tree.Node) -> bool:
		"""Whether a step names this element: by its id, or by a name that the element's name contains."""
		return any(_names(step, element_id, node) for step in self.steps)


def _names(step: Step, element_id: str, node: ax_tree.Node) -> bool:
	match step:
		case (
			AxAct(request=ax_actions.ActRequest(target=target))
			| Reorder(request=list_reorder.ReorderRequest(target=target))
		):
			return target == element_id if isinstance(target, str) else _named(target, node)
		case WaitFor(selector=selector, element_id=checked) | Expect(selector=selector, element_id=checked):
			return checked == element_id or _named(selector, node)
		case Input() | WaitScreen() | Pause() | UseApp():
			return False
		case unreachable:
			assert_never(unreachable)


def _named(selector: ax_tree.Selector, node: ax_tree.Node) -> bool:
	return selector.name is not None and ax_tree.fold(selector.name) in ax_tree.fold(node.name)


def parse(params: Mapping[str, Any], parse_input: ParseInput, *, on_host: bool, tree_seen: bool) -> Plan:
	"""Parse every step; screenshots default on for pixel-only batches, the tree whenever steps use it or did."""
	raw = params.get("steps")
	if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_STEPS:
		raise ValueError(f"steps must be a list of 1 to {MAX_STEPS} steps.")
	rule = Rule.parse(params.get("on_dialog"))
	if rule is not None and not on_host:
		raise AxUnavailableError("on_dialog reads the accessibility tree, which only the macOS host has in localhost mode.")
	steps = tuple(_parse_step(index, step, parse_input, on_host) for index, step in enumerate(raw))
	uses_tree = any(isinstance(step, (AxAct, Reorder, WaitFor, Expect)) for step in steps)
	screenshot = params.get("screenshot")
	tree = on_host and (uses_tree or tree_seen)
	return Plan(steps, not uses_tree if screenshot is None else screenshot is True, tree, rule)


def _parse_step(index: int, raw: Any, parse_input: ParseInput, on_host: bool) -> Step:
	if not isinstance(raw, Mapping):
		raise ValueError(f"Step {index + 1}: expected an object with a 'do' field.")
	kind = str(raw.get("do", ""))
	reads_tree = kind in ("ax_act", "reorder", "expect") or (kind == "wait_for" and not raw.get("screen_change"))
	if reads_tree and not on_host:
		raise AxUnavailableError(
			f"Step {index + 1} ({kind}) needs the accessibility tree, which only the macOS host has in localhost mode;"
			+ " use pixel steps on this target."
		)
	try:
		match kind:
			case "click" | "move" | "drag" | "type" | "key" | "scroll":
				return parse_input(kind, raw)
			case "ax_act":
				return AxAct(ax_actions.ActRequest.parse(raw))
			case "reorder":
				return Reorder(list_reorder.ReorderRequest.parse(raw))
			case "wait_for" if raw.get("screen_change"):
				if any(raw.get(field) is not None for field in ("id", "name", "role", "value", "gone")):
					raise ValueError("a screen_change wait takes no id, name, role, value or gone.")
				return WaitScreen(_milliseconds(raw, "timeout_ms", WAIT_DEFAULT_MS))
			case "wait_for":
				selector, element_id = _check(raw)
				return WaitFor(selector, raw.get("gone") is True, _milliseconds(raw, "timeout_ms", WAIT_DEFAULT_MS), element_id)
			case "expect":
				selector, element_id = _check(raw)
				return Expect(selector, raw.get("gone") is True, element_id)
			case "pause":
				return Pause(_milliseconds(raw, "ms"), raw.get("rest") is True)
			case "app" if on_host:
				app = text_param(raw.get("app"))
				if app is None:
					raise ValueError("app needs the app's name.")
				return UseApp(app)
			case "app":
				raise AxUnavailableError(f"Step {index + 1} (app) acts in a named app, which only the macOS host has.")
			case _:
				raise ValueError(f"unknown step {kind!r}.")
	except (ValueError, TypeError) as error:
		raise ValueError(f"Step {index + 1}: {error}") from error
	except LookupError as error:
		raise ValueError(f"Step {index + 1}: missing field {error}.") from error


def _check(raw: Mapping[str, Any]) -> tuple[ax_tree.Selector, str | None]:
	"""What a wait or check looks for: an element by its id from a tree, or by name, role and/or value; an id
	may come with the value the element must show."""
	value = raw.get("value")
	selector = ax_tree.Selector(text_param(raw.get("name")), text_param(raw.get("role")), value if isinstance(value, str) else None)
	element_id = text_param(raw.get("id"))
	if element_id is not None and (selector.name is not None or selector.role is not None):
		raise ValueError("an id names one element: give id or name and role, not both.")
	if element_id is None and selector == ax_tree.Selector():
		raise ValueError("id, name, role or value is required.")
	return selector, element_id


def _milliseconds(raw: Mapping[str, Any], field: str, default: int | None = None) -> int:
	value = raw.get(field, default)
	if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= WAIT_MAX_MS:
		raise ValueError(f"{field} must be a whole number from 0 to {WAIT_MAX_MS}.")
	return value

"""Run a list of steps in one daemon request: input, accessibility actions, waits and checks, in order.

Every step is parsed before the first one runs, so a malformed step changes nothing. The batch stops at the first
step that fails or whose check misses, then observes the end once: the accessibility tree's changes since the
latest tree once it holds still, a settled screenshot, or both.
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK - the daemon runs on asyncio and stays dependency-free aside from cua
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import Any, Final

from . import ax_actions, ax_tree, input_actions, list_reorder, screen_settle
from .ax_api import AxUnavailableError
from .ax_session import AxSession, Snapshot, text_param
from .input_actions import assert_never
from .screen_geometry import Geometry

MAX_STEPS: Final = 32
WAIT_DEFAULT_MS: Final = 3000
WAIT_MAX_MS: Final = 15000
POLL_MS: Final = 100

Action = Callable[[], Awaitable[None]]
ParseInput = Callable[[str, Mapping[str, Any]], Action]
Look = screen_settle.Look[Any]
Settled = screen_settle.Settled[Any]


class StepFailed(RuntimeError):
	"""A wait that ran out or a check that missed."""


@dataclass(frozen=True, slots=True)
class Input:
	run: Action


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


@dataclass(frozen=True, slots=True)
class WaitScreen:
	timeout_ms: int


@dataclass(frozen=True, slots=True)
class Expect:
	selector: ax_tree.Selector
	gone: bool


Step = Input | AxAct | Reorder | WaitFor | WaitScreen | Expect
ACTIONS: Final = (Input, AxAct, Reorder)


@dataclass(frozen=True, slots=True)
class Plan:
	"""Parsed steps, and how to observe the end: a settled screenshot, the tree's changes, or both."""

	steps: tuple[Step, ...]
	screenshot: bool
	tree: bool


@dataclass(frozen=True, slots=True)
class Host:
	"""What a batch runs against: the target's screen and input, the host's accessibility, the app to read, and time."""

	look: Callable[[], Awaitable[Look]]
	session: AxSession
	app: str | None
	geometry: Geometry | None
	clock: screen_settle.Clock
	device: input_actions.Device


@dataclass(frozen=True, slots=True)
class Outcome:
	"""One log entry per step that ran, then what the end looked like, and why an observation is missing."""

	log: list[dict[str, Any]]
	screen: Settled | Look | None
	tree: dict[str, Any] | None
	errors: dict[str, str]


def parse(params: Mapping[str, Any], parse_input: ParseInput, *, on_host: bool, tree_seen: bool) -> Plan:
	"""Parse every step; screenshots default on for pixel-only batches, the tree whenever steps use it or did."""
	raw = params.get("steps")
	if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_STEPS:
		raise ValueError(f"steps must be a list of 1 to {MAX_STEPS} steps.")
	steps = tuple(_parse_step(index, step, parse_input, on_host) for index, step in enumerate(raw))
	uses_tree = any(isinstance(step, (AxAct, Reorder, WaitFor, Expect)) for step in steps)
	screenshot = params.get("screenshot")
	return Plan(steps, not uses_tree if screenshot is None else screenshot is True, on_host and (uses_tree or tree_seen))


async def run(plan: Plan, host: Host) -> Outcome:
	"""Run the steps in order until one fails, then observe the end."""
	log: list[dict[str, Any]] = []
	base: Look | None = None
	waited: Settled | None = None
	before, since = host.session.latest, host.session.revision
	for index, step in enumerate(plan.steps):
		started = host.clock.now()
		entry: dict[str, Any] = {"ok": True}
		try:
			match step:
				case Input(run=action):
					base, waited = await _look_before(plan, index, host), None
					await action()
				case AxAct(request=request):
					base, waited = await _look_before(plan, index, host), None
					entry["detail"] = await asyncio.to_thread(_act, host, request)
				case Reorder(request=request):
					base, waited = await _look_before(plan, index, host), None
					entry["detail"] = await list_reorder.reorder(host, request)
				case WaitFor():
					entry["detail"] = await _wait_for(host, step)
				case WaitScreen():
					waited = await _wait_screen(host, step, base)
					entry["detail"] = f"the screen changed ({waited.outcome})"
				case Expect():
					entry["detail"] = await _expect(host, step)
				case unreachable:
					assert_never(unreachable)
		except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - a failed step ends the batch and is reported in its log
			missed = isinstance(error, (StepFailed, list_reorder.OrderMissed))
			entry = {"ok": False, "error": str(error) if missed else f"{type(error).__name__}: {error}"}
		entry["ms"] = round((host.clock.now() - started) * 1000)
		log.append(entry)
		if not entry["ok"]:
			break
	failed = not log[-1]["ok"]
	outcome = Outcome(log, None, None, {})
	if plan.screenshot:
		ended_waiting = not failed and isinstance(plan.steps[len(log) - 1], WaitScreen)
		outcome = await _observe_screen(outcome, host, None if failed else base, waited if ended_waiting else None)
	if plan.tree:
		outcome = await _observe_tree(outcome, host, before, since, settle=not (failed or plan.screenshot))
	return outcome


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
				return Input(parse_input(kind, raw))
			case "ax_act":
				return AxAct(ax_actions.ActRequest.parse(raw))
			case "reorder":
				return Reorder(list_reorder.ReorderRequest.parse(raw))
			case "wait_for" if raw.get("screen_change"):
				if any(raw.get(field) is not None for field in ("name", "role", "value", "gone")):
					raise ValueError("a screen_change wait takes no name, role, value or gone.")
				return WaitScreen(_timeout(raw))
			case "wait_for":
				return WaitFor(_selector(raw), raw.get("gone") is True, _timeout(raw))
			case "expect":
				return Expect(_selector(raw), raw.get("gone") is True)
			case _:
				raise ValueError(f"unknown step {kind!r}.")
	except (ValueError, TypeError) as error:
		raise ValueError(f"Step {index + 1}: {error}") from error
	except LookupError as error:
		raise ValueError(f"Step {index + 1}: missing field {error}.") from error


def _selector(raw: Mapping[str, Any]) -> ax_tree.Selector:
	value = raw.get("value")
	selector = ax_tree.Selector(text_param(raw.get("name")), text_param(raw.get("role")), value if isinstance(value, str) else None)
	if selector == ax_tree.Selector():
		raise ValueError("name, role or value is required.")
	return selector


def _timeout(raw: Mapping[str, Any]) -> int:
	timeout = raw.get("timeout_ms", WAIT_DEFAULT_MS)
	if isinstance(timeout, bool) or not isinstance(timeout, int) or not 0 <= timeout <= WAIT_MAX_MS:
		raise ValueError(f"timeout_ms must be a whole number from 0 to {WAIT_MAX_MS}.")
	return timeout


async def _look_before(plan: Plan, index: int, host: Host) -> Look | None:
	"""Look before an action when a later screen wait compares against it, or the final screenshot settles on it."""
	for later in plan.steps[index + 1 :]:
		if isinstance(later, ACTIONS):
			return None
		if isinstance(later, WaitScreen):
			return await host.look()
	return await host.look() if plan.screenshot else None


def _act(host: Host, request: ax_actions.ActRequest) -> str:
	node = host.session.resolve(request.target, host.app)
	api = host.session.api
	with api.pool():
		return ax_actions.perform(api, node, request)


async def _find(host: Host, selector: ax_tree.Selector) -> list[ax_tree.Node]:
	return await asyncio.to_thread(host.session.find, selector, host.app)


async def _wait_for(host: Host, step: WaitFor) -> str:
	deadline = host.clock.now() + step.timeout_ms / 1000
	while True:
		found = await _find(host, step.selector)
		if bool(found) != step.gone:
			return f"{step.selector.describe()} is gone" if step.gone else f"found {ax_tree.label(found[0])}"
		if host.clock.now() >= deadline:
			state = "is still there" if step.gone else "did not appear"
			raise StepFailed(f"{step.selector.describe()} {state} within {step.timeout_ms} ms.")
		await host.clock.sleep(POLL_MS / 1000)


async def _wait_screen(host: Host, step: WaitScreen, base: Look | None) -> Settled:
	start = base if base is not None else await host.look()
	settled = await screen_settle.settle(host.look, start, host.clock, step.timeout_ms)
	if settled.outcome == "unchanged":
		raise StepFailed(f"The screen did not change within {step.timeout_ms} ms.")
	return settled


async def _expect(host: Host, step: Expect) -> str:
	found = await _find(host, step.selector)
	described = step.selector.describe()
	if step.gone:
		if found:
			raise StepFailed(f"Expected no {described}, but found {ax_tree.label(found[0])}.")
		return f"no {described}"
	if found:
		return f"found {ax_tree.label(found[0])}"
	selector = step.selector
	near = [] if selector.value is None else await _find(host, ax_tree.Selector(selector.name, selector.role))
	shows = "".join(f"; {ax_tree.label(node)} shows {ax_tree.quote(node.value or '')}" for node in near[:3])
	raise StepFailed(f"Expected {described}, but no element matches{shows}.")


async def _observe_screen(outcome: Outcome, host: Host, base: Look | None, waited: Settled | None) -> Outcome:
	"""The screen at the end: the last screen wait's, settled after the last action, or as it is (after a failure)."""
	try:
		if waited is not None:
			screen: Settled | Look = waited
		elif base is not None:
			screen = await screen_settle.settle(host.look, base, host.clock)
		else:
			screen = await host.look()
	except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - the steps already ran, so the batch must still answer
		return Outcome(outcome.log, None, outcome.tree, {**outcome.errors, "screenshot_error": f"{type(error).__name__}: {error}"})
	return Outcome(outcome.log, screen, outcome.tree, outcome.errors)


async def _observe_tree(
	outcome: Outcome, host: Host, before: dict[str, str] | None, since: int | None, *, settle: bool
) -> Outcome:
	"""The tree's changes since the latest tree; without a settled screenshot, read once the tree holds still."""
	try:
		snapshot = await (_settled_tree(host, before) if settle else _read_tree(host))
		tree = host.session.answer(snapshot, since=since)
	except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - the steps already ran, so the batch must still answer
		return Outcome(outcome.log, outcome.screen, None, {**outcome.errors, "tree_error": f"{type(error).__name__}: {error}"})
	return Outcome(outcome.log, outcome.screen, tree, outcome.errors)


async def _read_tree(host: Host) -> Snapshot:
	return await asyncio.to_thread(host.session.read, host.app, host.geometry)


async def _settled_tree(host: Host, before: dict[str, str] | None) -> Snapshot:
	"""Read the tree on the screen-settle schedule until it differs from before and holds still between two reads."""
	clock = host.clock
	interval = screen_settle.LOOK_INTERVAL_MS / 1000
	cap = clock.now() + screen_settle.SETTLE_CAP_MS / 1000
	await clock.sleep(screen_settle.FIRST_LOOK_MS / 1000)
	looked_at = clock.now()
	latest = await _read_tree(host)
	while looked_at + interval <= cap:
		await clock.sleep(max(0.0, looked_at + interval - clock.now()))
		looked_at = clock.now()
		previous, latest = latest, await _read_tree(host)
		if latest.lines == previous.lines and latest.lines != before:
			break
	return latest

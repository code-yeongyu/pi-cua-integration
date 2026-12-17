"""Run a batch's parsed steps in one daemon request: input, accessibility actions, waits and checks, in order.

On the macOS host a step first brings its app to the front (see host_input), and after a step that acts on the app
the batch handles a dialog that came up (see batch_dialogs). The batch stops at the first step that fails, whose
check misses, or before a step when a dialog it did not plan for is left open, then observes the end once: the
accessibility tree's changes since the latest tree once it holds still, a settled screenshot, or both. When the end
is a sheet or dialog, the tree lists all of it instead of its changes.
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK - the daemon runs on asyncio and stays dependency-free aside from cua
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from typing import Any, Final

from . import ax_actions, ax_tree, input_actions, list_reorder, screen_settle
from .ax_session import AxSession, Snapshot
from .batch_dialogs import Watch
from .batch_steps import ACTIONS, AxAct, Expect, Input, Plan, Reorder, Step, WaitFor, WaitScreen, named
from .host_input import HostInput
from .input_actions import Kind, assert_never
from .screen_geometry import Geometry

POLL_MS: Final = 100
# A hover or scroll opens no dialog, so the batch does not wait to see one after them.
QUIET: Final[frozenset[Kind]] = frozenset({"move", "scroll"})

Look = screen_settle.Look[Any]
Settled = screen_settle.Settled[Any]


class StepFailed(RuntimeError):
	"""A wait that ran out, a check that missed, or a dialog that came up during a wait."""


@dataclass(frozen=True, slots=True)
class Host:
	"""What a batch runs against: the target's screen and input, the host's accessibility, the app to read, where
	elements show in the latest screenshot (asked for only when the tree is read), time, and which apps input on the
	macOS host brings to the front (None on a sandbox)."""

	look: Callable[[], Awaitable[Look]]
	session: AxSession
	app: str | None
	geometry: Callable[[], Awaitable[Geometry | None]]
	clock: screen_settle.Clock
	device: input_actions.Device
	desk: HostInput | None = None


@dataclass(frozen=True, slots=True)
class Outcome:
	"""One log entry per step that ran, then what the end looked like, why an observation is missing, and the dialog
	left open at the end, if any."""

	log: list[dict[str, Any]]
	screen: Settled | Look | None
	tree: dict[str, Any] | None
	errors: dict[str, str]
	dialog: str | None = None


async def run(plan: Plan, host: Host) -> Outcome:
	"""Run the steps in order until one fails or a dialog stops them, then observe the end."""
	log: list[dict[str, Any]] = []
	base: Look | None = None
	waited: Settled | None = None
	before, since = host.session.latest, host.session.revision
	watch = None if host.desk is None else Watch(host.session, host.app, plan.rule, host.clock)
	if watch is not None and not await watch.start():
		watch = None
	for index, step in enumerate(plan.steps):
		started = host.clock.now()
		entry: dict[str, Any] = {"ok": True}
		try:
			match step:
				case Input(run=action):
					base, waited = await _ready(plan, index, host, entry), None
					await action()
				case AxAct(request=request):
					base, waited = await _ready(plan, index, host, entry), None
					entry["detail"] = await asyncio.to_thread(_act, host, request)
				case Reorder(request=request):
					base, waited = await _ready(plan, index, host, entry), None
					entry["detail"] = await list_reorder.reorder(host, request)
				case WaitFor():
					entry["detail"] = await _wait_for(host, step, watch)
				case WaitScreen():
					waited = await _wait_screen(host, step, base)
					entry["detail"] = f"the screen changed ({waited.outcome})"
				case Expect():
					entry["detail"] = await _expect(host, step)
				case unreachable:
					assert_never(unreachable)
		except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - a failed step ends the batch and is reported in its log
			entry.pop("detail", None)
			missed = isinstance(error, (StepFailed, list_reorder.OrderMissed))
			entry.update(ok=False, error=str(error) if missed else f"{type(error).__name__}: {error}")
		entry["ms"] = round((host.clock.now() - started) * 1000)
		log.append(entry)
		if entry["ok"] and watch is not None and _acts(step):
			await watch.after_step(_planned(plan.steps[index + 1 : index + 2]))
		if watch is not None and (answered := watch.take()):
			entry["answered"] = answered
		if not entry["ok"]:
			break
		if watch is not None and watch.open is not None:
			if index + 1 < len(plan.steps):
				reason = f"{watch.open.describe()} came up after step {index + 1}"
				log.append({"ok": False, "ms": 0, "error": f"Not run: {reason}; answer it with cua_ax_act, or pass onDialog."})
			break
	failed = not log[-1]["ok"]
	outcome = Outcome(log, None, None, {}, None if watch is None or watch.open is None else watch.open.describe())
	if plan.screenshot:
		ended_waiting = not failed and isinstance(plan.steps[len(log) - 1], WaitScreen)
		outcome = await _observe_screen(outcome, host, None if failed else base, waited if ended_waiting else None)
	if plan.tree or (watch is not None and watch.open is not None):
		outcome = await _observe_tree(outcome, host, before, since, settle=not (failed or plan.screenshot))
	return outcome


async def _ready(plan: Plan, index: int, host: Host, entry: dict[str, Any]) -> Look | None:
	"""Bring the step's app to the front, noting it in the step's entry, then look before the action if needed."""
	front = await _front(host, plan.steps[index])
	if front is not None:
		entry["front"] = front
	return await _look_before(plan, index, host, steady=front is not None)


async def _front(host: Host, step: Step) -> str | None:
	if host.desk is None:
		return None
	match step:
		case Input(kind=kind, point=point):
			return None if point is None else await host.desk.front_at(kind, point)
		case AxAct() | Reorder():
			return await host.desk.front_app(host.app)
		case WaitFor() | WaitScreen() | Expect():
			return None
		case unreachable:
			assert_never(unreachable)


def _acts(step: Step) -> bool:
	"""Whether a step acts on the app and may open a dialog: every input but a hover or scroll, every ax_act and reorder."""
	match step:
		case Input(kind=kind):
			return kind not in QUIET
		case AxAct() | Reorder():
			return True
		case WaitFor() | WaitScreen() | Expect():
			return False
		case unreachable:
			assert_never(unreachable)


def _planned(following: tuple[Step, ...]) -> ax_tree.Selector | None:
	"""The elements the next step names: a dialog that shows one of them is the one the steps planned for."""
	for step in following:
		match step:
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


async def _look_before(plan: Plan, index: int, host: Host, *, steady: bool) -> Look | None:
	"""Look before an action when a later screen wait compares against it, or the final screenshot settles on it.

	Right after an app came to the front the look waits for the screen to hold still, so the switch itself is not
	taken for the action's change.
	"""
	for later in plan.steps[index + 1 :]:
		if isinstance(later, ACTIONS):
			return None
		if isinstance(later, WaitScreen):
			return await _look(host, steady=steady)
	return await _look(host, steady=steady) if plan.screenshot else None


async def _look(host: Host, *, steady: bool) -> Look:
	return await screen_settle.steady(host.look, host.clock) if steady else await host.look()


def _act(host: Host, request: ax_actions.ActRequest) -> str:
	node = host.session.resolve(request.target, host.app)
	api = host.session.api
	with api.pool():
		return ax_actions.perform(api, node, request)


async def _find(
	host: Host, selector: ax_tree.Selector, element_id: str | None = None, *, itself: bool = False
) -> list[ax_tree.Node]:
	return await asyncio.to_thread(host.session.find, selector, host.app, element_id, itself=itself)


async def _wait_for(host: Host, step: WaitFor, watch: Watch | None) -> str:
	deadline = host.clock.now() + step.timeout_ms / 1000
	shown = named(step.selector, step.element_id)
	described = f"{shown}{' to go' if step.gone else ''}"
	# An id names an element a tree listed before, so a dialog that came up since cannot be the one the wait plans for.
	planned = None if step.gone or step.element_id is not None else step.selector
	while True:
		found = await _find(host, step.selector, step.element_id, itself=step.gone)
		if bool(found) != step.gone:
			return f"{shown} is gone" if step.gone else f"found {ax_tree.label(found[0])}"
		if watch is not None and (opened := await watch.look(planned)) is not None:
			raise StepFailed(f"{opened.describe()} came up while waiting for {described}.")
		if host.clock.now() >= deadline:
			state = "is still there" if step.gone else "did not appear"
			raise StepFailed(f"{shown} {state} within {step.timeout_ms} ms.")
		await host.clock.sleep(POLL_MS / 1000)


async def _wait_screen(host: Host, step: WaitScreen, base: Look | None) -> Settled:
	start = base if base is not None else await host.look()
	settled = await screen_settle.settle(host.look, start, host.clock, step.timeout_ms)
	if settled.outcome == "unchanged":
		raise StepFailed(f"The screen did not change within {step.timeout_ms} ms.")
	return settled


async def _expect(host: Host, step: Expect) -> str:
	found = await _find(host, step.selector, step.element_id, itself=step.gone)
	described = named(step.selector, step.element_id)
	if step.gone:
		if found:
			raise StepFailed(f"Expected no {described}, but found {ax_tree.label(found[0])}.")
		return f"no {described}"
	if found:
		return f"found {ax_tree.label(found[0])}"
	selector = step.selector
	near = [] if selector.value is None else await _find(host, ax_tree.Selector(selector.name, selector.role), step.element_id)
	shows = "".join(f"; {ax_tree.label(node)} shows {ax_tree.quote(ax_tree.shown(node) or '')}" for node in near[:3])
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
		return replace(outcome, errors={**outcome.errors, "screenshot_error": f"{type(error).__name__}: {error}"})
	return replace(outcome, screen=screen)


async def _observe_tree(
	outcome: Outcome, host: Host, before: dict[str, str] | None, since: int | None, *, settle: bool
) -> Outcome:
	"""The tree's changes since the latest tree, or all of a sheet or dialog; without a settled screenshot, read once
	the tree holds still."""
	try:
		geometry = await host.geometry()
		snapshot = await (_settled_tree(host, geometry, before) if settle else _read_tree(host, geometry))
		tree = host.session.answer(snapshot, since=since if snapshot.scope.dialog is None else None)
	except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - the steps already ran, so the batch must still answer
		return replace(outcome, errors={**outcome.errors, "tree_error": f"{type(error).__name__}: {error}"})
	return replace(outcome, tree=tree)


async def _read_tree(host: Host, geometry: Geometry | None) -> Snapshot:
	return await asyncio.to_thread(host.session.read, host.app, geometry)


async def _settled_tree(host: Host, geometry: Geometry | None, before: dict[str, str] | None) -> Snapshot:
	"""Read the tree on the screen-settle schedule until it differs from before and holds still between two reads."""
	clock = host.clock
	interval = screen_settle.LOOK_INTERVAL_MS / 1000
	cap = clock.now() + screen_settle.SETTLE_CAP_MS / 1000
	await clock.sleep(screen_settle.FIRST_LOOK_MS / 1000)
	looked_at = clock.now()
	latest = await _read_tree(host, geometry)
	while looked_at + interval <= cap:
		await clock.sleep(max(0.0, looked_at + interval - clock.now()))
		looked_at = clock.now()
		previous, latest = latest, await _read_tree(host, geometry)
		if latest.lines == previous.lines and latest.lines != before:
			break
	return latest

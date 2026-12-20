"""Run a batch's parsed steps in one daemon request: input, accessibility actions, waits and checks, in order.

On the macOS host a step first gets ready (see host_input: in front, its app comes to the front), and after a step that
acts on the app the batch handles a dialog that came up (see batch_dialogs). The batch stops at the first step that fails, whose
check misses, or before a step when a dialog it did not plan for is left open, then observes the end once: the
accessibility tree's changes since the latest tree once it holds still, a settled screenshot, or both. When the end
is a sheet or dialog, the tree lists all of it instead of its changes. For a caller that ends the run on a batch, the
end also says how much of the target window changed after the last action and which buttons came up that no step
names.
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK - the daemon runs on asyncio and stays dependency-free aside from cua
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from typing import Any, Final

from . import ax_actions, ax_tree, input_actions, list_reorder, screen_settle
from .ax_api import AppNotFoundError, AxCallError, AxUnavailableError, NoWindowError
from .ax_session import AxSession, Snapshot
from .batch_dialogs import Dialog, Watch
from .batch_steps import ACTIONS, AxAct, Expect, Input, Pause, Plan, Reorder, Step, UseApp, WaitFor, WaitScreen, named, planned
from .host_input import BackgroundRefusal, HostInput
from .skylight import SkylightUnavailableError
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
	left open at the end, if any; for a batch whose steps all ran, the share of the target window that changed after
	the last action (when it looked before it) and the buttons the end shows that no earlier tree listed and no step
	names."""

	log: list[dict[str, Any]]
	screen: Settled | Look | None
	tree: dict[str, Any] | None
	errors: dict[str, str]
	dialog: Dialog | None = None
	window_change: float | None = None
	new_buttons: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class _Start:
	"""The tree as the batch starts: the latest revision's lines and number, and every id a kept revision lists."""

	lines: dict[str, str] | None
	revision: int | None
	listed: frozenset[str]


async def run(plan: Plan, host: Host) -> Outcome:
	"""Run the steps in order until one fails or a dialog stops them, then observe the end."""
	log: list[dict[str, Any]] = []
	base: Look | None = None
	waited: Settled | None = None
	start = _Start(host.session.latest, host.session.revision, host.session.listed)
	watch = None if host.desk is None else Watch(host.session, host.app, plan.rule, host.clock)
	if watch is not None and not await watch.start(planned(plan.steps)):
		watch = None
	first = [] if watch is None else watch.take()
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
				case Pause(ms=ms, rest=True):
					await host.clock.sleep(ms / 1000)
				case Pause(ms=ms):
					waited = await _pause(host, base, ms)
					entry["detail"] = f"waited {round(waited.elapsed_ms)} ms for the screen ({waited.outcome})"
				case UseApp(app=app):
					# The next request's default app too, so ids the end's tree gives out are acted on where they were read.
					host.session.app = app
					host = replace(host, app=app)
					front = None if host.desk is None else await host.desk.ready_app(app)
					entry["detail"] = f"Acting in {app} from here." + (f" {front}" if front else "")
					if watch is not None:
						watch = Watch(host.session, app, plan.rule, host.clock)
						if not await watch.start(planned(plan.steps[index + 1 :])):
							watch = None
				case unreachable:
					assert_never(unreachable)
		except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - a failed step ends the batch and is reported in its log
			entry.pop("detail", None)
			missed = isinstance(error, (StepFailed, list_reorder.OrderMissed, BackgroundRefusal, SkylightUnavailableError))
			entry.update(ok=False, error=str(error) if missed else f"{type(error).__name__}: {error}")
		entry["ms"] = round((host.clock.now() - started) * 1000)
		log.append(entry)
		if entry["ok"] and watch is not None and _acts(step):
			await watch.after_step(planned(plan.steps[index + 1 :]))
		if watch is not None and (answered := watch.take()):
			entry["answered"] = answered
		if not entry["ok"]:
			break
		if watch is not None and watch.open is not None:
			if index + 1 < len(plan.steps):
				reason = f"{watch.open.describe()} came up after step {index + 1}"
				log.append({"ok": False, "ms": 0, "error": f"Not run: {reason}; answer it first in the next batch."})
			break
	if first:
		log[0]["before"] = first
	failed = not log[-1]["ok"]
	outcome = Outcome(log, None, None, {}, None if watch is None else watch.open)
	if plan.screenshot:
		ended_waiting = not failed and _waits_for_screen(plan.steps[len(log) - 1])
		outcome = await _observe_screen(outcome, host, None if failed else base, waited if ended_waiting else None)
	if plan.tree or (watch is not None and watch.open is not None):
		outcome = await _observe_tree(outcome, host, plan, start, settle=not (failed or plan.screenshot))
	if failed:
		return outcome
	# Without a screenshot, a screen wait after the last action has already looked before and after it.
	end = outcome.screen if outcome.screen is not None else waited
	return replace(outcome, window_change=await _window_change(host, base, end))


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
			return None if point is None else await host.desk.ready_at(kind, point)
		case AxAct() | Reorder():
			return await host.desk.ready_app(host.app)
		case WaitFor() | WaitScreen() | Expect() | Pause() | UseApp():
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
		case WaitFor() | WaitScreen() | Expect() | Pause() | UseApp():
			return False
		case unreachable:
			assert_never(unreachable)


async def _look_before(plan: Plan, index: int, host: Host, *, steady: bool) -> Look | None:
	"""Look before an action when a later screen wait compares against it, or the final screenshot settles on it.

	Right after an app came to the front the look waits for the screen to hold still, so the switch itself is not
	taken for the action's change.
	"""
	for later in plan.steps[index + 1 :]:
		if isinstance(later, ACTIONS):
			return None
		if _waits_for_screen(later):
			return await _look(host, steady=steady)
	return await _look(host, steady=steady) if plan.screenshot else None


def _waits_for_screen(step: Step) -> bool:
	"""Whether a step waits for the screen to settle after the last action: a screen wait, or a pause without rest."""
	return isinstance(step, WaitScreen) or (isinstance(step, Pause) and not step.rest)


async def _look(host: Host, *, steady: bool) -> Look:
	return await screen_settle.steady(host.look, host.clock) if steady else await host.look()


def _act(host: Host, request: ax_actions.ActRequest) -> str:
	node = host.session.resolve(request.target, host.app, request.action)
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


async def _pause(host: Host, base: Look | None, ms: int) -> Settled:
	"""Wait at most ms for the screen to change after the last action and hold still; a screen that stays the same
	takes all of it, and neither fails the step."""
	start = base if base is not None else await host.look()
	return await screen_settle.settle(host.look, start, host.clock, ms)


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


async def _observe_tree(outcome: Outcome, host: Host, plan: Plan, start: _Start, *, settle: bool) -> Outcome:
	"""The tree's changes since the latest tree, or all of a sheet or dialog, and the buttons that came up unplanned;
	without a settled screenshot, read once the tree holds still."""
	try:
		geometry = await host.geometry()
		snapshot = await (_settled_tree(host, geometry, start.lines) if settle else _read_tree(host, geometry))
		tree = host.session.answer(snapshot, since=start.revision if snapshot.scope.dialog is None else None)
	except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - the steps already ran, so the batch must still answer
		return replace(outcome, errors={**outcome.errors, "tree_error": f"{type(error).__name__}: {error}"})
	return replace(outcome, tree=tree, new_buttons=_new_buttons(plan, start, snapshot))


def _new_buttons(plan: Plan, start: _Start, snapshot: Snapshot) -> tuple[str, ...]:
	"""The elements to press that the end shows, that no tree listed before the batch and that no step names: what the
	batch brought up without planning for it. None without an earlier tree to tell new elements by."""
	if start.revision is None:
		return ()
	return tuple(
		node.name or node.role
		for element_id, node in snapshot.nodes.items()
		if element_id not in start.listed and "press" in node.actions and not plan.names(element_id, node)
	)


async def _window_change(host: Host, base: Look | None, screen: Settled | Look | None) -> float | None:
	"""How much of the target window changed from the look before the last action to the settled end: the share of
	its cells that moved, or of the screen's where the window cannot be placed (a sandbox, or no window to read)."""
	if base is None or not isinstance(screen, screen_settle.Settled):
		return None
	return screen_settle.changed_share(base.cells, screen.look.cells, await _window_area(host))


async def _window_area(host: Host) -> screen_settle.Area | None:
	"""Where the focused window of the app the batch reads shows in the host's screenshots; None on a sandbox."""
	if host.desk is None:
		return None
	try:
		frame = await asyncio.to_thread(host.session.window_frame, host.app)
	except (AxUnavailableError, AxCallError, AppNotFoundError, NoWindowError):
		return None
	geometry = await host.geometry()
	box = None if frame is None or geometry is None else geometry.box(frame)
	if box is None or geometry is None:
		return None
	return screen_settle.Area(box, (geometry.image_width, geometry.image_height))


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

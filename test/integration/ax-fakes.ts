/**
 * Python that loads the daemon with a fake accessibility API, a fake host, a fake SkyLight and a fake clock, so nothing
 * reaches the real desktop or reads the real pointer, and no wait takes real time. The latest screenshot covers
 * 2560x1662 points at 1280x831 pixels, so a point (x, y) shows at pixel (x // 2, y // 2). As in AppKit, a sheet
 * attached to the window is the app's focused window while it is open; BenchLab (pid 42) is in front unless a test
 * says otherwise, and its window (number 7001) covers the screen, under the windows of `above`. A SkyLight event names
 * its window and its points inside that window. The user's pointer rests at (900, 700) and reads where it was last put,
 * or for `lag` reads after a move where it was before, as the window server places a posted move a moment later; what
 * the user does to it happens at times on the fake clock it shares with the daemon (`schedule`).
 */
export const AX_FAKES = `
import asyncio
import contextlib
import importlib.util
import json
import os
import re

spec = importlib.util.spec_from_file_location("daemon_under_test", os.environ["PI_CUA_DAEMON_PATH"])
daemon = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(daemon)
daemon._log = lambda level, message: None
capture = daemon.screen_capture
settle = daemon.screen_settle
events = []

class El:
	def __init__(self, role, *children, on_press=None, on_cancel=None, on_set=None, **attributes):
		self.attributes = {"AXRole": role, **attributes}
		self.children = list(children)
		self.on_press = on_press
		self.on_cancel = on_cancel
		self.on_set = on_set
		for child in children:
			child.attributes["AXParent"] = self

	def label(self):
		return self.attributes.get("AXTitle") or self.attributes.get("AXDescription") or self.attributes["AXRole"]

def shown(value):
	return [item.label() for item in value] if isinstance(value, list) else value

class FakeAx:
	def __init__(self, window, focus=None):
		self.window = window
		self.focus = focus
		self.pending = []
		self.front = 42
		self.number = 7001
		self.under = daemon.ax_api.ScreenWindow(42, "BenchLab", 0, (0.0, 0.0, 2560.0, 1662.0), self.number)
		self.above = []
		self.apps_with_windows = {"BenchLab": 42}

	def later(self, reads, change):
		self.pending.append([reads, change])

	def pool(self):
		return contextlib.nullcontext()

	def scope(self, app):
		for item in list(self.pending):
			item[0] -= 1
			if item[0] <= 0:
				self.pending.remove(item)
				item[1]()
		sheets = [child for child in self.window.children if child.attributes["AXRole"] == "AXSheet"]
		focused = sheets[-1] if sheets else self.window
		kind = daemon.ax_api.window_kind(focused.attributes)
		title = focused.attributes.get("AXTitle", "")
		dialog = None if kind == "Window" else focused
		return daemon.ax_api.Scope(app or "BenchLab", 42, title, (focused,), self.focus, kind, dialog)

	def frontmost(self):
		return self.front

	def apps(self):
		return dict(self.apps_with_windows)

	def pid(self, app):
		if app not in self.apps_with_windows:
			raise daemon.ax_api.AppNotFoundError(app, sorted(self.apps_with_windows))
		return self.apps_with_windows[app]

	def application(self, pid):
		return El("AXApplication", AXFocusedWindow=self.window, AXFocusedUIElement=self.focus, AXWindows=[self.window])

	def window_number(self, element):
		return self.number if element is self.window else getattr(element, "number", None)

	def windows_at(self, x, y):
		return [shown for shown in (*self.above, self.under) if shown.holds(x, y)]

	def activate(self, pid, frame):
		events.append(["activate", pid, frame])
		self.front = pid

	def read(self, element, attributes=daemon.ax_api.ATTRIBUTES):
		values = {**element.attributes, "AXChildren": list(element.children)}
		return {name: values[name] for name in attributes if name in values}

	def perform(self, element, action, timeout_s=None):
		events.append(["perform", element.label(), action])
		handler = {"AXPress": element.on_press, "AXCancel": element.on_cancel}.get(action)
		if handler is not None:
			handler()

	def set(self, element, attribute, value):
		events.append(["set", element.label(), attribute, shown(value)])
		element.attributes[attribute] = value
		if element.on_set is not None:
			element.on_set(attribute, value)

class FakeHost:
	def __init__(self):
		self.mouse = self
		self.keyboard = self

	async def click(self, x, y, button="left"):
		events.append(["click", x, y])

	async def type(self, text):
		events.append(["type", text])

	async def keypress(self, keys):
		events.append(["key", keys])

def inside(window, at):
	return [at[0] - window.frame[0], at[1] - window.frame[1]]

class FakeSky:
	def click(self, window, at, button, count, flags):
		events.append(["sky click", window.number, inside(window, at), button, count, flags])

	def drag(self, window, path, flags):
		events.append(["sky drag", window.number, inside(window, path[0]), inside(window, path[1])])

	def scroll(self, window, at, delta):
		events.append(["sky scroll", window.number, inside(window, at), list(delta)])

	def key(self, pid, code, down, flags):
		events.append(["sky key", pid, code, down, flags])

	def text(self, pid, text, gap_s):
		events.append(["sky text", pid, text])

	def prime(self, pid, number, full):
		events.append(["sky prime", pid, number, full])
		return True

class FakePointer:
	def __init__(self, ax, clock):
		self.ax = ax
		self.clock = clock
		self.at = (900.0, 700.0)
		self.down = False
		self.shown = {}
		self.schedule = []
		self.lag = 0
		self.lagging = 0
		self.was = self.at

	def where(self):
		self.happen()
		if self.lagging:
			self.lagging -= 1
			return self.was
		return self.at

	def move(self, at):
		events.append(["pointer", [round(at[0]), round(at[1])]])
		self.was, self.at, self.lagging = self.at, at, self.lag

	def held(self):
		return self.down

	def front(self):
		self.happen()
		return self.ax.front

	def windows(self, pid):
		self.happen()
		return frozenset(self.shown.get(pid, ()))

	def now(self):
		return self.clock.t

	def sleep(self, seconds):
		self.clock.t += seconds

	def happen(self):
		for item in [item for item in self.schedule if item[0] <= self.clock.t]:
			self.schedule.remove(item)
			item[1]()

class FakeClock:
	def __init__(self):
		self.t = 0.0

	def now(self):
		return self.t

	async def sleep(self, seconds):
		self.t += max(0.0, seconds)

GEOMETRY = capture.Geometry(0, 0, 2560, 1662, 1280, 831)

def frame(name):
	return capture.Frame(name.encode(), "image/jpeg", GEOMETRY, "fake", 1.0, 1.0)

def screen(changed=()):
	cells = bytearray([100]) * 64
	for cell in changed:
		cells[cell] = 200
	return bytes(cells)

def host_daemon(ax, screens=(), host=None, sky=None):
	class TestDaemon(daemon.Daemon):
		def __init__(self):
			super().__init__()
			self._ax = daemon.ax_session.AxSession(lambda: ax)
			self._clock = FakeClock()
			self.pointer = FakePointer(ax, self._clock)
			loan = daemon.host_background.pointer_loan.PointerLoan(self.pointer, watch=False)
			self._background = daemon.host_background.BackgroundDesk(
				self._ax, lambda: sky or FakeSky(), lambda seconds: None, loan
			)
			self._screens.remember("localhost:", frame("seen"))
			self.host = host or FakeHost()
			self._where = getattr(self.host, "where", lambda: None)
			self.looks = 0

		async def _resolve_target(self, params):
			return self.host

		def _looker(self, key, target, kind):
			async def look():
				self.looks += 1
				cells = screens[min(self.looks, len(screens)) - 1] if screens else screen()
				return settle.Look(frame(f"look {self.looks}"), cells)

			return look

	return TestDaemon()

def run(coroutine):
	try:
		return asyncio.run(coroutine)
	except Exception as error:
		return {"raised": type(error).__name__, "message": str(error)}

def elements(result):
	return [line for line in result["text"].split("\\n") if re.match(r"^([+~-] )?\\[e\\d+\\]", line)]
`;

/** A settings form: a labelled text field (focused), a checkbox, a pop-up, an icon with a tooltip and a disabled button. */
export const FORM = `${AX_FAKES}
label = El("AXStaticText", AXValue="Name", AXPosition=(100.0, 200.0), AXSize=(60.0, 20.0))
field = El("AXTextField", AXValue="Ada", AXTitleUIElement=label, AXPosition=(180.0, 200.0), AXSize=(200.0, 22.0))
remember = El("AXCheckBox", AXTitle="Remember me", AXValue=1, AXPosition=(100.0, 240.0), AXSize=(120.0, 20.0))
priority = El("AXPopUpButton", AXTitle="Priority", AXValue="Low", AXPosition=(100.0, 280.0), AXSize=(140.0, 24.0))
info = El("AXImage", AXDescription="Info", AXHelp="Code: 4F7K", AXPosition=(400.0, 240.0), AXSize=(16.0, 16.0))
saved = El("AXStaticText", AXValue="Saved", AXPosition=(300.0, 360.0), AXSize=(60.0, 20.0))
apply = El("AXButton", AXTitle="Apply", AXEnabled=False, AXPosition=(300.0, 320.0), AXSize=(80.0, 24.0))
group = El("AXGroup", label, field, remember, priority, info, apply, AXPosition=(0.0, 0.0), AXSize=(800.0, 600.0))
apply.on_press = lambda: group.children.append(saved)
window = El("AXWindow", group, AXTitle="Settings", AXPosition=(0.0, 0.0), AXSize=(800.0, 600.0))
ax = FakeAx(window, focus=field)
test_daemon = host_daemon(ax)
localhost = {"target_kind": "localhost", "background": False}
`;

/**
 * A BenchLab-style task list: a one-column table of five 36-point rows in a scroll area, a Done button and a Status
 * text. Drops reorder it the way NSTableView does: a drop in a row's top quarter or middle goes above that row, one
 * in its bottom quarter below it. The host's pointer reads where it was last sent, and its drags drop on the list.
 * Rows start at y=200, so row n (from 0) has its centre at pixel (130, 109 + 18n).
 */
export const TASKS = `${AX_FAKES}
class FakeList:
	def __init__(self, names, shown=None):
		self.names = list(names)
		self.takes_drops = True
		self.rows = [
			El("AXRow", El("AXCell", El("AXStaticText", AXValue=name)), AXIndex=index,
				AXPosition=(60.0, 200.0 + 36.0 * index), AXSize=(400.0, 36.0))
			for index, name in enumerate(self.names)
		]
		visible = self.rows if shown is None else self.rows[:shown]
		self.table = El("AXTable", *self.rows, AXDescription="Task list", AXRows=list(self.rows),
			AXVisibleRows=list(visible), AXPosition=(60.0, 200.0), AXSize=(400.0, 180.0), on_set=self.selected)

	def row_at(self, y):
		return next(index for index in range(len(self.rows)) if 200.0 + 36.0 * index <= y < 236.0 + 36.0 * index)

	def gap_at(self, y):
		for index in range(len(self.rows)):
			top = 200.0 + 36.0 * index
			if top <= y < top + 36.0:
				return index + 1 if y >= top + 27.0 else index
		return len(self.rows)

	def drop(self, start, end):
		if not self.takes_drops:
			return
		source, gap = self.row_at(start[1]), self.gap_at(end[1])
		self.names.insert(gap - 1 if gap > source else gap, self.names.pop(source))
		for row, name in zip(self.rows, self.names):
			row.children[0].children[0].attributes["AXValue"] = name

	def selected(self, attribute, value):
		if attribute == "AXSelectedRows":
			for row in self.rows:
				row.attributes["AXSelected"] = row in value

class ListHost(FakeHost):
	def __init__(self, tasks):
		super().__init__()
		self.tasks = tasks
		self.at = (0, 0)
		self.pressed = None

	def where(self):
		return self.at

	async def move(self, x, y):
		self.at = (x, y)

	async def mouse_down(self, x, y, button="left"):
		self.at = self.pressed = (x, y)
		events.append(["down", x, y])

	async def mouse_up(self, x, y, button="left"):
		self.at = (x, y)
		events.append(["up", x, y])
		self.tasks.drop(self.pressed, (x, y))

class ListSky(FakeSky):
	def __init__(self, tasks):
		self.tasks = tasks

	def drag(self, window, path, flags):
		super().drag(window, path, flags)
		self.tasks.drop(*path)

tasks = FakeList(["Send invites", "Print slides", "Update roster", "Order lunch", "Test projector"])
status = El("AXStaticText", AXDescription="Status", AXValue="", AXPosition=(180.0, 405.0), AXSize=(200.0, 20.0))
done = El("AXButton", AXTitle="Done", AXPosition=(60.0, 400.0), AXSize=(100.0, 30.0),
	on_press=lambda: status.attributes.update(AXValue="Done"))
scroll = El("AXScrollArea", tasks.table, AXPosition=(60.0, 200.0), AXSize=(420.0, 250.0))
window = El("AXWindow", scroll, done, status, AXTitle="BenchLab", AXPosition=(0.0, 0.0), AXSize=(800.0, 600.0))
ax = FakeAx(window, focus=tasks.table)
test_daemon = host_daemon(ax, host=ListHost(tasks), sky=ListSky(tasks))
localhost = {"target_kind": "localhost", "background": False}
`;

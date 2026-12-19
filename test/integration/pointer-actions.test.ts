import { describe, expect, it } from "vitest";

import { runPythonSnippet } from "./python-snippet.js";

const LOAD_DAEMON = `
import asyncio
import importlib.util
import json
import os

spec = importlib.util.spec_from_file_location("daemon_under_test", os.environ["PI_CUA_DAEMON_PATH"])
daemon = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(daemon)
capture = daemon.screen_capture
events = []

def no_accessibility():
	raise daemon.ax_api.AxUnavailableError("these tests never reach the host's accessibility")

daemon.ax_api.load = no_accessibility

class FakeImage:
	def __init__(self, size):
		self.size = size

	def save(self, buffer, **options):
		buffer.write(b"jpeg")

class LeftDisplay:
	name = "left-display"

	def grab(self, fit):
		span = (1800, 1169)
		return FakeImage(fit(*span)), (-1800, -200), span

def daemon_for(target, where=lambda: None):
	class TestDaemon(daemon.Daemon):
		def __init__(self):
			super().__init__()
			self._screens = capture.ScreenCapture(lambda level, message: None, lambda: ([LeftDisplay()], []))
			self._where = where

		async def _resolve_target(self, params):
			return target

	return TestDaemon()

class LaggingHost:
	"""cua on the host: a move takes effect a few reads later, and a press lands where the pointer reads then."""

	def __init__(self):
		self.mouse = self
		self.at = (0, 0)
		self.sent = (0, 0)
		self.reads = 0

	def where(self):
		self.reads += 1
		if self.reads >= 3:
			self.at = self.sent
		return self.at

	def send(self, x, y):
		self.sent, self.reads = (x, y), 0

	async def move(self, x, y):
		self.send(x, y)
		events.append(["move", x, y])

	async def click(self, x, y, button="left"):
		self.send(x, y)
		events.append(["click", *self.at])

	async def mouse_down(self, x, y, button="left"):
		self.send(x, y)
		events.append(["down", *self.at])

	async def mouse_up(self, x, y, button="left"):
		self.send(x, y)
		events.append(["up", *self.at])

localhost = {"target_kind": "localhost", "background": False}
`;

describe("python daemon pointer actions", () => {
	it("#given a host pointer that reads a move only a moment later and a display at a negative origin #when the model drags between two of its pixels #then the button goes down at the start and comes up at the end, each once the pointer reads there", async () => {
		// given
		const source = `${LOAD_DAEMON}
async def main():
	host = LaggingHost()
	test_daemon = daemon_for(host, host.where)
	await test_daemon.handle_screenshot(localhost)
	await test_daemon.handle_drag({**localhost, "from_x": 0, "from_y": 0, "to_x": 1279, "to_y": 830})
	print(json.dumps(events))

asyncio.run(main())
`;
		// when
		const events = (await runPythonSnippet(source)) as Array<[string, number, number]>;
		// then
		const steps = events.slice(2, -1);
		expect(events.slice(0, 2)).toEqual([
			["move", -1800, -200],
			["down", -1800, -200],
		]);
		expect(events.at(-1)).toEqual(["up", -1, 968]);
		expect(steps.length).toBeGreaterThan(1);
		expect(steps.every(([kind]) => kind === "move")).toBe(true);
		expect(steps.at(-1)).toEqual(["move", -1, 968]);
	});

	it("#given a host pointer that reads a move only a moment later #when the model clicks away from the pointer #then the pointer goes there first and the click lands there", async () => {
		// given
		const source = `${LOAD_DAEMON}
async def main():
	host = LaggingHost()
	test_daemon = daemon_for(host, host.where)
	await test_daemon.handle_screenshot(localhost)
	await test_daemon.handle_click({**localhost, "x": 640, "y": 400})
	print(json.dumps(events))

asyncio.run(main())
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual([
			["move", -900, 363],
			["click", -900, 363],
		]);
	});

	it("#given a target mouse that can only drag in one call #when dragging #then it drags once from the start to the end", async () => {
		// given
		const source = `${LOAD_DAEMON}
class OneCallMouse:
	async def drag(self, start_x, start_y, end_x, end_y, button="left"):
		events.append([start_x, start_y, end_x, end_y])

class FakeHost:
	mouse = OneCallMouse()

async def main():
	await daemon_for(FakeHost()).handle_drag({**localhost, "from_x": 10, "from_y": 20, "to_x": 30, "to_y": 40})
	print(json.dumps(events))

asyncio.run(main())
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual([[10, 20, 30, 40]]);
	});

	it("#given a screenshot of a display at a negative origin #when the model moves the pointer to its last pixel #then the pointer goes to that display's corner point", async () => {
		// given
		const source = `${LOAD_DAEMON}
class FakeMouse:
	async def move(self, x, y):
		events.append([x, y])

class FakeHost:
	mouse = FakeMouse()

async def main():
	test_daemon = daemon_for(FakeHost())
	await test_daemon.handle_screenshot(localhost)
	await test_daemon.handle_move({**localhost, "x": 1279, "y": 830})
	print(json.dumps(events))

asyncio.run(main())
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual([[-1, 968]]);
	});

	it("#given a click holding cmd and shift #when it runs #then both keys go down before the click and come up after it in reverse order", async () => {
		// given
		const source = `${LOAD_DAEMON}
class FakeHost:
	def __init__(self):
		self.mouse = self
		self.keyboard = self

	async def key_down(self, key):
		events.append(f"down {key}")

	async def key_up(self, key):
		events.append(f"up {key}")

	async def click(self, x, y, button="left"):
		events.append(f"click {x},{y}")

async def main():
	await daemon_for(FakeHost()).handle_click({**localhost, "x": 3, "y": 4, "modifiers": ["cmd", "shift"]})
	print(json.dumps(events))

asyncio.run(main())
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual(["down cmd", "down shift", "click 3,4", "up shift", "up cmd"]);
	});

	it("#given a held modifier and a click that fails #when it runs #then the modifier is released and the failure is raised", async () => {
		// given
		const source = `${LOAD_DAEMON}
class FakeHost:
	def __init__(self):
		self.mouse = self
		self.keyboard = self

	async def key_down(self, key):
		events.append(f"down {key}")

	async def key_up(self, key):
		events.append(f"up {key}")

	async def click(self, x, y, button="left"):
		raise ConnectionError("click lost")

async def main():
	try:
		await daemon_for(FakeHost()).handle_click({**localhost, "x": 3, "y": 4, "modifiers": ["alt"]})
	except ConnectionError as error:
		events.append(str(error))
	print(json.dumps(events))

asyncio.run(main())
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual(["down alt", "up alt", "click lost"]);
	});
});

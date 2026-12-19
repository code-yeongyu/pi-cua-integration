import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { pythonExecutable, runPythonSnippet } from "./python-snippet.js";

const hasPillow = spawnSync(pythonExecutable, ["-c", "import PIL"]).status === 0;

const LOAD_DAEMON = `
import asyncio
import base64
import importlib.util
import json
import os

spec = importlib.util.spec_from_file_location("daemon_under_test", os.environ["PI_CUA_DAEMON_PATH"])
daemon = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(daemon)
daemon._log = lambda level, message: None
capture = daemon.screen_capture
settle = daemon.screen_settle

def no_accessibility():
	raise daemon.ax_api.AxUnavailableError("these tests never reach the host's accessibility")

daemon.ax_api.load = no_accessibility
`;

const SCRIPTED_SETTLE = `${LOAD_DAEMON}
class FakeClock:
	def __init__(self):
		self.t = 0.0

	def now(self):
		return self.t

	async def sleep(self, seconds):
		self.t += max(0.0, seconds)

def screen(changes=None):
	thumbnail = bytearray([100]) * 64
	for cell, value in (changes or {}).items():
		thumbnail[cell] = value
	return bytes(thumbnail)

def run(before, looks, capture_ms=40):
	clock = FakeClock()
	starts = []

	async def look():
		starts.append(round(clock.now() * 1000))
		cells = looks[min(len(starts), len(looks)) - 1]
		clock.t += capture_ms / 1000
		return settle.Look(len(starts), cells)

	result = asyncio.run(settle.settle(look, settle.Look(0, before), clock))
	return {"outcome": result.outcome, "look": result.look.frame, "elapsed_ms": round(result.elapsed_ms), "starts": starts}
`;

describe("settling after an action", () => {
	it.each([
		{ captureMs: 40, starts: [40, 100, 160, 220, 280, 340, 400, 460, 520, 580] },
		{ captureMs: 150, starts: [40, 190, 340, 490] },
	])(
		"#given looks that never hold still and $captureMs ms captures #when settling #then no look starts after 600 ms and the screen is still changing",
		async ({ captureMs, starts }) => {
			// given
			const source = `${SCRIPTED_SETTLE}
left = screen({cell: 200 for cell in range(0, 32)})
right = screen({cell: 200 for cell in range(32, 64)})
looks = [left, right] * 8
`;
			// when
			const result = await runPythonSnippet(`${source}print(json.dumps(run(screen(), looks, ${captureMs})))`);
			// then
			expect(result).toEqual(expect.objectContaining({ outcome: "changing", starts }));
		},
	);

	it("#given a change that holds still #when settling #then it settles on the second look 140 ms after the action", async () => {
		// given
		const source = `${SCRIPTED_SETTLE}
changed = screen({1: 30, 2: 30, 3: 30})
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps(run(screen(), [changed, changed])))`);
		// then
		expect(result).toEqual({ outcome: "settled", look: 2, elapsed_ms: 140, starts: [40, 100] });
	});

	it("#given a screen that never changes #when settling #then it waits for the cap and reports no change", async () => {
		// given
		const source = SCRIPTED_SETTLE;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps(run(screen(), [screen()])))`);
		// then
		expect(result).toEqual({
			outcome: "unchanged",
			look: 10,
			elapsed_ms: 620,
			starts: [40, 100, 160, 220, 280, 340, 400, 460, 520, 580],
		});
	});

	it("#given an app that reacts 160 ms after the action #when settling #then the unchanged looks before it do not count as settled", async () => {
		// given
		const source = `${SCRIPTED_SETTLE}
changed = screen({5: 30})
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps(run(screen(), [screen(), screen(), changed, changed])))`,
		);
		// then
		expect(result).toEqual({ outcome: "settled", look: 4, elapsed_ms: 260, starts: [40, 100, 160, 220] });
	});

	it("#given a slow app that shows its change only 460 ms after the action #when settling #then the looks go on every 60 ms and settle on it before the cap", async () => {
		// given
		const source = `${SCRIPTED_SETTLE}
changed = screen({5: 30, 6: 30})
looks = [screen()] * 7 + [changed] * 3
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps(run(screen(), looks)))`);
		// then
		expect(result).toEqual({
			outcome: "settled",
			look: 9,
			elapsed_ms: 560,
			starts: [40, 100, 160, 220, 280, 340, 400, 460, 520],
		});
	});

	it("#given only a spinner animating in place #when settling #then the screen never counts as settled", async () => {
		// given
		const source = `${SCRIPTED_SETTLE}
looks = [screen({0: 150}), screen({0: 250})] * 5
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps(run(screen({0: 200}), looks)))`);
		// then
		expect(result).toEqual(expect.objectContaining({ outcome: "changing", elapsed_ms: 620 }));
	});

	it("#given a spinner animating in place and a change that holds still #when settling #then the change settles", async () => {
		// given
		const source = `${SCRIPTED_SETTLE}
looks = [screen({0: 150, 5: 30}), screen({0: 250, 5: 30})]
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps(run(screen({0: 200}), looks)))`);
		// then
		expect(result).toEqual({ outcome: "settled", look: 2, elapsed_ms: 140, starts: [40, 100] });
	});

	it("#given a change that holds while more than 16 other cells keep moving #when settling #then the screen is still changing", async () => {
		// given
		const source = `${SCRIPTED_SETTLE}
dim = screen({5: 30, **{cell: 150 for cell in range(10, 27)}})
bright = screen({5: 30, **{cell: 250 for cell in range(10, 27)}})
looks = [dim, bright] * 5
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps(run(screen(), looks)))`);
		// then
		expect(result).toEqual(expect.objectContaining({ outcome: "changing", elapsed_ms: 620 }));
	});
});

describe("how much of the screen changed", () => {
	it("#given an area of a screenshot #when the change between two looks is measured #then it is the share of the area's cells that moved, else of the screen's, also when the looks are of another size", async () => {
		// given
		const source = `${LOAD_DAEMON}
area = settle.Area((0, 0, 16, 16), (32, 32))
before = bytes([100]) * 16
after = bytes([100, 200, 100, 100, 100, 100, 100, 100] + [200] * 8)
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps([
	settle.changed_share(before, after, area),
	settle.changed_share(before, after),
	settle.changed_share(before[:8], after[:8], area),
]))
`);
		// then
		expect(result).toEqual([0.25, 0.5625, 0.125]);
	});
});

describe("python daemon screenshots after actions", () => {
	it("#given screenshot false #when a localhost click runs #then the daemon clicks without looking at the screen", async () => {
		// given
		const source = `${LOAD_DAEMON}
events = []

class Display:
	name = "display"

	def grab(self, fit):
		events.append("grab")
		raise RuntimeError("no screenshot was asked for")

class FakeMouse:
	async def click(self, x, y, button="left"):
		events.append("click")

class FakeHost:
	mouse = FakeMouse()

class TestDaemon(daemon.Daemon):
	def __init__(self):
		super().__init__()
		self._screens = capture.ScreenCapture(lambda level, message: None, lambda: ([Display()], []))

	async def _resolve_target(self, params):
		return FakeHost()

async def main():
	reply = await TestDaemon().handle_click({"target_kind": "localhost", "background": False, "x": 1, "y": 2, "screenshot": False})
	print(json.dumps({"reply": reply, "events": events}))

asyncio.run(main())
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual({ reply: { ok: true }, events: ["click"] });
	});

	it.skipIf(!hasPillow)(
		"#given a localhost click that changes the screen #when it asks for a screenshot #then the daemon looks before the click and answers with the settled screen after it",
		async () => {
			// given
			const source = `${LOAD_DAEMON}
from PIL import Image

events = []

class Display:
	name = "display"
	color = (250, 250, 250)

	def grab(self, fit):
		events.append("grab")
		span = (1280, 800)
		return Image.new("RGB", fit(*span), self.color), (0, 0), span

display = Display()

class FakeMouse:
	async def click(self, x, y, button="left"):
		events.append("click")
		display.color = (20, 20, 20)

class FakeHost:
	mouse = FakeMouse()

class TestDaemon(daemon.Daemon):
	def __init__(self):
		super().__init__()
		self._screens = capture.ScreenCapture(lambda level, message: None, lambda: ([display], []))

	async def _resolve_target(self, params):
		return FakeHost()

async def main():
	reply = await TestDaemon().handle_click({"target_kind": "localhost", "background": False, "x": 1, "y": 2, "screenshot": True})
	shot = reply["screenshot"]
	print(json.dumps({"settle": shot["settle"], "image": [shot["mime"], shot["width"], shot["height"]], "events": events}))

asyncio.run(main())
`;
			// when
			const result = await runPythonSnippet(source);
			// then
			expect(result).toEqual({
				settle: "settled",
				image: ["image/jpeg", 1280, 800],
				events: ["grab", "click", "grab", "grab"],
			});
		},
	);

	it.skipIf(!hasPillow)(
		"#given a sandbox whose screenshot fails after the click #when the click asked for one #then the click is reported done with the screenshot error",
		async () => {
			// given
			const source = `${LOAD_DAEMON}
import io
from PIL import Image

buffer = io.BytesIO()
Image.new("RGB", (4, 3), (10, 20, 30)).save(buffer, format="PNG")

class FlakySandbox:
	def __init__(self):
		self.mouse = self
		self.clicked = False

	async def click(self, x, y, button="left"):
		self.clicked = True

	async def screenshot(self):
		if self.clicked:
			raise ConnectionError("sandbox went away")
		return buffer.getvalue()

sandbox = FlakySandbox()

class TestDaemon(daemon.Daemon):
	async def _resolve_target(self, params):
		return sandbox

async def main():
	reply = await TestDaemon().handle_click({"target_kind": "sandbox", "target_name": "vm", "x": 0, "y": 0, "screenshot": True})
	print(json.dumps({"reply": reply, "clicked": sandbox.clicked}))

asyncio.run(main())
`;
			// when
			const result = await runPythonSnippet(source);
			// then
			expect(result).toEqual({
				reply: { ok: true, screenshot_error: "ConnectionError: sandbox went away" },
				clicked: true,
			});
		},
	);
});

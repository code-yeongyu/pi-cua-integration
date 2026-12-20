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
capture = daemon.screen_capture

def no_accessibility():
	raise daemon.ax_api.AxUnavailableError("these tests never reach the host's accessibility")

daemon.ax_api.load = no_accessibility
png_1x2 = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAACCAYAAACddGYaAAAADElEQVR42mP8z8AARAAA//8C/AL+XkD6fgAAAABJRU5ErkJggg==")
jpeg_2x1 = base64.b64decode(
	"/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYn"
	"KSopGR8tMC0oMCUoKSj/wAALCAABAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAI"
	"AQEAAD8AGP/Z"
)

class FakeImage:
	def __init__(self, size):
		self.size = size

	def save(self, buffer, **options):
		buffer.write(b"jpeg")
`;

const LEFT_DISPLAY_DAEMON = `${LOAD_DAEMON}
calls = []

class FakeMouse:
	async def click(self, x, y, button="left"):
		calls.append(["click", x, y])

	async def scroll(self, x, y, scroll_x, scroll_y):
		calls.append(["scroll", x, y, scroll_x, scroll_y])

class FakeHost:
	mouse = FakeMouse()

class LeftDisplay:
	name = "left-display"

	def grab(self, fit):
		span = (1800, 1169)
		return FakeImage(fit(*span)), (-1800, -200), span

class TestDaemon(daemon.Daemon):
	def __init__(self):
		super().__init__()
		self._screens = capture.ScreenCapture(lambda level, message: None, lambda: ([LeftDisplay()], []))

	async def _resolve_target(self, params):
		return FakeHost()

localhost = {"target_kind": "localhost", "background": False}
`;

const DISPLAYS: Record<string, readonly [number, number, number, number]> = {
	"retina 1440x900@2x": [0, 0, 1440, 900],
	"1x 1920x1080": [0, 0, 1920, 1080],
	"scaled 1800x1169@2x": [0, 0, 1800, 1169],
	"left monitor at a negative origin": [-1920, -180, 1920, 1080],
	"portrait monitor above": [0, -1920, 1080, 1920],
	"small 1024x768": [0, 0, 1024, 768],
};

describe("screenshot sizing and coordinate mapping", () => {
	it("#given common display sizes #when fit to the model limits #then the long edge stays within 1280 px and the area within 1.15 MP without upscaling", async () => {
		// given
		const sizes = [
			[1800, 1169],
			[1440, 900],
			[1024, 768],
			[3840, 2160],
			[1280, 960],
			[1169, 1800],
			[2000, 2000],
			[5120, 1440],
		];
		// when
		const fitted = await runPythonSnippet(`${LOAD_DAEMON}
print(json.dumps([list(capture.model_size(w, h)) for w, h in ${JSON.stringify(sizes)}]))
`);
		// then
		expect(fitted).toEqual([
			[1280, 831],
			[1280, 800],
			[1024, 768],
			[1280, 720],
			[1238, 928],
			[831, 1280],
			[1072, 1072],
			[1280, 360],
		]);
	});

	it("#given Retina, 1x, scaled, negative-origin and portrait displays #when every screenshot pixel is mapped #then each lands on the display under one point from its centre", async () => {
		// given
		const displays = DISPLAYS;
		// when
		const report = await runPythonSnippet(`${LOAD_DAEMON}
report = {}
for name, (ox, oy, w, h) in ${JSON.stringify(displays)}.items():
	iw, ih = capture.model_size(w, h)
	geometry = capture.Geometry(ox, oy, w, h, iw, ih)
	xs = [geometry.to_target(x, 0)[0] for x in range(iw)]
	ys = [geometry.to_target(0, y)[1] for y in range(ih)]
	drift = max(
		max(abs(p - (ox + (x + 0.5) * w / iw)) for x, p in enumerate(xs)),
		max(abs(p - (oy + (y + 0.5) * h / ih)) for y, p in enumerate(ys)),
	)
	report[name] = {
		"corners": [xs[0], ys[0], xs[-1], ys[-1]],
		"strictly_increasing": all(b > a for a, b in zip(xs, xs[1:])) and all(b > a for a, b in zip(ys, ys[1:])),
		"drift_under_one_point": drift < 1,
	}
print(json.dumps(report))
`);
		// then
		const expected = Object.fromEntries(
			Object.entries(displays).map(([name, [x, y, width, height]]) => [
				name,
				{
					corners: [x, y, x + width - 1, y + height - 1],
					strictly_increasing: true,
					drift_under_one_point: true,
				},
			]),
		);
		expect(report).toEqual(expected);
	});

	it("#given the same displays #when display points map to screenshot pixels and back #then each returns within one pixel's span and points off the display have no pixel", async () => {
		// given
		const displays = DISPLAYS;
		// when
		const report = await runPythonSnippet(`${LOAD_DAEMON}
report = {}
for name, (ox, oy, w, h) in ${JSON.stringify(displays)}.items():
	geometry = capture.Geometry(ox, oy, w, h, *capture.model_size(w, h))
	points = [(ox + w * fx, oy + h * fy) for fx in (0.0, 0.13, 0.5, 0.77, 0.999) for fy in (0.0, 0.31, 0.5, 0.999)]
	back = [geometry.to_target(*geometry.to_image(x, y)) for x, y in points]
	report[name] = {
		"within_a_pixel": all(
			abs(bx - x) <= geometry.scale_x and abs(by - y) <= geometry.scale_y for (x, y), (bx, by) in zip(points, back)
		),
		"off_display": [geometry.to_image(ox - 1, oy), geometry.to_image(ox + w, oy + h - 1)],
	}
print(json.dumps(report))
`);
		// then
		const expected = Object.fromEntries(
			Object.keys(displays).map((name) => [name, { within_a_pixel: true, off_display: [null, null] }]),
		);
		expect(report).toEqual(expected);
	});
});

describe("python daemon screenshots", () => {
	it("#given a localhost screenshot of a scaled display at a negative origin #when the model clicks its last pixel and scrolls at its first #then the events land on that display's corner points", async () => {
		// given
		const source = `${LEFT_DISPLAY_DAEMON}
async def main():
	test_daemon = TestDaemon()
	shot = await test_daemon.handle_screenshot(localhost)
	await test_daemon.handle_click({**localhost, "x": 1279, "y": 830})
	await test_daemon.handle_scroll({**localhost, "x": 0, "y": 0, "dy": -3})
	print(json.dumps({"reported": [shot[key] for key in ("mime", "width", "height", "origin_x", "origin_y")], "calls": calls}))

asyncio.run(main())
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual({
			reported: ["image/jpeg", 1280, 831, -1800, -200],
			calls: [
				["click", -1, 968],
				["scroll", -1800, -200, 0, -3],
			],
		});
	});

	it("#given a localhost screenshot #when the model clicks just outside it #then the click is rejected as invalid params and nothing is clicked", async () => {
		// given
		const source = `${LEFT_DISPLAY_DAEMON}
async def main():
	test_daemon = TestDaemon()
	await test_daemon.handle_screenshot(localhost)
	try:
		await test_daemon.handle_click({**localhost, "x": 1280, "y": 0})
	except ValueError as error:
		print(json.dumps({"rejected": type(error).__name__, "calls": calls}))
	else:
		print(json.dumps({"rejected": None, "calls": calls}))

asyncio.run(main())
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual({ rejected: "CoordinateOutOfRangeError", calls: [] });
	});

	it("#given in-process sources that fail #when a localhost screenshot is taken #then the next source serves it and cua's own screenshot is the last resort", async () => {
		// given
		const source = `${LOAD_DAEMON}
class Broken:
	name = "broken"

	def grab(self, fit):
		raise RuntimeError("display went away")

class Working:
	name = "working"

	def grab(self, fit):
		return FakeImage((4, 3)), (0, 0), (4, 3)

class FakeHost:
	async def screenshot(self):
		return png_1x2

async def shoot(sources):
	screens = capture.ScreenCapture(lambda level, message: None, lambda: (sources, []))
	frame = await screens.capture("localhost:", FakeHost(), localhost=True)
	return [frame.source, frame.mime]

async def main():
	print(json.dumps([await shoot([Broken(), Working()]), await shoot([Broken()])]))

asyncio.run(main())
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual([
			["working", "image/jpeg"],
			["cua", "image/png"],
		]);
	});

	it("#given an in-process source that stops answering #when screenshots are taken over a minute #then it is waited for only up to its budget, passed over until its stall period ends, and tried again after it", async () => {
		// given
		const source = `${LOAD_DAEMON}
import threading

capture.SOURCE_BUDGET_S = 0.05
release = threading.Event()
attempts = []

class Stalled:
	name = "stalled"

	def grab(self, fit):
		attempts.append("stalled")
		release.wait(10)
		raise RuntimeError("answered too late")

class Working:
	name = "working"

	def grab(self, fit):
		attempts.append("working")
		return FakeImage((4, 3)), (0, 0), (4, 3)

clock = [0.0]
shots = []

async def main():
	screens = capture.ScreenCapture(lambda level, message: None, lambda: ([Stalled(), Working()], []), lambda: clock[0])
	for at in (0.0, capture.STALL_S - 1, capture.STALL_S + 1):
		clock[0] = at
		shots.append((await screens.capture("localhost:", None, localhost=True)).source)
	release.set()

asyncio.run(main())
for thread in threading.enumerate():
	if thread.name == "screen-source":
		thread.join(5)
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps({"shots": shots, "stalled": attempts.count("stalled"), "working": attempts.count("working")}))\n`,
		);
		// then
		expect(result).toEqual({ shots: ["working", "working", "working"], stalled: 2, working: 3 });
	});

	it("#given sandboxes that can and cannot encode JPEG #when screenshots are taken #then each gets JPEG when it can and a refusal falls back to its default format without asking again", async () => {
		// given
		const source = `${LOAD_DAEMON}
requests = []

class JpegSandbox:
	async def screenshot(self, text=None, format="png", quality=95):
		requests.append(["jpeg-sandbox", format, quality])
		return jpeg_2x1 if format == "jpeg" else png_1x2

class PngOnlySandbox:
	async def screenshot(self, text=None, format="png", quality=95):
		requests.append(["png-only", format, quality])
		if format != "png":
			raise ValueError(f"requested {format!r} but got 'png'")
		return png_1x2

async def main():
	screens = capture.ScreenCapture(lambda level, message: None, lambda: ([], []))
	frames = [
		await screens.capture("sandbox:jpeg", JpegSandbox(), localhost=False),
		await screens.capture("sandbox:png", PngOnlySandbox(), localhost=False),
		await screens.capture("sandbox:png", PngOnlySandbox(), localhost=False),
	]
	print(json.dumps({"frames": [[f.mime, f.geometry.image_width, f.geometry.image_height] for f in frames], "requests": requests}))

asyncio.run(main())
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual({
			frames: [
				["image/jpeg", 2, 1],
				["image/png", 1, 2],
				["image/png", 1, 2],
			],
			requests: [
				["jpeg-sandbox", "jpeg", 80],
				["png-only", "jpeg", 80],
				["png-only", "png", 95],
				["png-only", "png", 95],
			],
		});
	});

	it.skipIf(!hasPillow)(
		"#given a sandbox screenshot larger than the model limits #when handled #then it becomes a model-size JPEG and clicks map back to sandbox pixels",
		async () => {
			// given
			const source = `${LOAD_DAEMON}
import io
from PIL import Image

calls = []

class FakeMouse:
	async def click(self, x, y, button="left"):
		calls.append([x, y])

buffer = io.BytesIO()
Image.new("RGB", (2560, 1600), (10, 20, 30)).save(buffer, format="PNG")

class BigSandbox:
	mouse = FakeMouse()

	async def screenshot(self):
		return buffer.getvalue()

class TestDaemon(daemon.Daemon):
	async def _resolve_target(self, params):
		return BigSandbox()

async def main():
	test_daemon = TestDaemon()
	sandbox = {"target_kind": "sandbox", "target_name": "vm"}
	shot = await test_daemon.handle_screenshot(sandbox)
	await test_daemon.handle_click({**sandbox, "x": 639, "y": 399})
	decoded = Image.open(io.BytesIO(base64.b64decode(shot["data_b64"])))
	print(json.dumps({"image": [shot["mime"], decoded.format, *decoded.size], "calls": calls}))

asyncio.run(main())
`;
			// when
			const result = await runPythonSnippet(source);
			// then
			expect(result).toEqual({ image: ["image/jpeg", "JPEG", 1280, 800], calls: [[1279, 799]] });
		},
	);
});

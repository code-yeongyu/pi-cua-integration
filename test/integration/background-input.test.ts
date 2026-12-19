import { describe, expect, it } from "vitest";

import { FORM } from "./ax-fakes.js";
import { runPythonSnippet } from "./python-snippet.js";

/**
 * FORM in BenchLab behind another app (pid 7), its window (7001) at (100, 50) on screen, the Name field focused in it,
 * and BenchLab's tree read; requests leave background unsaid, so they take the default. Pixel (60, 40) is the point
 * (121, 81), (21, 31) inside the window.
 */
const BEHIND = `${FORM}
background = {"target_kind": "localhost"}

def behind(sky=None):
	ax.front = 7
	ax.under = daemon.ax_api.ScreenWindow(42, "BenchLab", 0, (100.0, 50.0, 1200.0, 900.0), 7001)
	field.attributes["AXWindow"] = window
	made = host_daemon(ax, sky=sky)
	run(made.handle_ui_tree({**background, "app": "BenchLab"}))
	return made

other = El("AXWindow", AXTitle="Other")
other.number = 7002
test_daemon = behind()
`;

const COMMAND = 0x100000;
const CMD_S = [
	["sky key", 42, 55, true, COMMAND],
	["sky key", 42, 1, true, COMMAND],
	["sky key", 42, 1, false, COMMAND],
	["sky key", 42, 55, false, 0],
];

describe("input on the macOS host in the background", () => {
	it("#given BenchLab behind another app #when a click, a drag and a scroll go to its window #then each goes through SkyLight to that window at its points inside it, and nothing activates BenchLab or moves the real pointer", async () => {
		// given
		const source = `${BEHIND}
clicked = run(test_daemon.handle_click({**background, "x": 60, "y": 40, "screenshot": False}))
run(test_daemon.handle_drag({**background, "from_x": 60, "from_y": 40, "to_x": 70, "to_y": 50, "screenshot": False}))
run(test_daemon.handle_scroll({**background, "x": 60, "y": 40, "dy": -3, "screenshot": False}))
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps({"events": events, "clicked": clicked}))\n`);
		// then
		expect(result).toEqual({
			events: [
				["sky click", 7001, [21, 31], "left", 1, 0],
				["sky drag", 7001, [21, 31], [41, 51]],
				["sky scroll", 7001, [21, 31], [0, -3]],
			],
			clicked: { ok: true },
		});
	});

	it("#given BenchLab's window on another Space while the user works in a full-screen app #when a click from BenchLab's tree goes to it #then it goes to that window through SkyLight, found as BenchLab's main window since its window list is empty there", async () => {
		// given
		const source = `${BEHIND}
ax.front = 99
ax.under = daemon.ax_api.ScreenWindow(99, "Doriterm", 0, (0.0, 0.0, 2560.0, 1662.0), 9001)
ax.application = lambda pid: El("AXApplication", AXFocusedWindow=None, AXMainWindow=window, AXWindows=[])
result = run(test_daemon.handle_click({**background, "x": 60, "y": 40, "screenshot": False}))
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps({"events": events, "result": result}))\n`);
		// then
		expect(result).toEqual({ events: [["sky click", 7001, [121, 81], "left", 1, 0]], result: { ok: true } });
	});

	it("#given another app's window over the point a drag would drop at #when BenchLab's list item is dragged there #then the drag is refused before anything is sent, since the drop would land in that window", async () => {
		// given
		const source = `${BEHIND}
ax.above = [daemon.ax_api.ScreenWindow(99, "Discord", 0, (130.0, 90.0, 400.0, 400.0), 9001)]
result = run(test_daemon.handle_drag({**background, "from_x": 60, "from_y": 40, "to_x": 70, "to_y": 50, "screenshot": False}))
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps([result.get("raised"), result.get("message"), events]))\n`,
		);
		// then
		expect(result).toEqual([
			"BackgroundRefusal",
			expect.stringContaining("The drop point is under Discord's window"),
			[],
		]);
	});

	it.each([
		{ case: "BenchLab is the app in front", setup: "ax.front = 42", says: "BenchLab is the app in front" },
		{
			case: "the point is on the Dock",
			setup: 'ax.under = daemon.ax_api.ScreenWindow(9, "Dock", 20, (0.0, 0.0, 2560.0, 1662.0), 8001)',
			says: "That point is on Dock, not on an app's window",
		},
		{
			case: "no window is at the point",
			setup: 'ax.under = daemon.ax_api.ScreenWindow(42, "BenchLab", 0, (2000.0, 1500.0, 100.0, 100.0), 7001)',
			says: "No window is at that point",
		},
	])(
		"#given no tree read and $case #when a click goes to that point #then it is refused, saying so, and nothing is sent",
		async ({ setup, says }) => {
			// given
			const source = `${BEHIND}
test_daemon = host_daemon(ax)
${setup}
result = run(test_daemon.handle_click({**background, "x": 60, "y": 40, "screenshot": False}))
`;
			// when
			const result = await runPythonSnippet(
				`${source}print(json.dumps([result.get("raised"), result.get("message"), events]))\n`,
			);
			// then
			expect(result).toEqual(["BackgroundRefusal", expect.stringContaining(says), []]);
		},
	);

	it("#given BenchLab in front #when a click for its window comes as a request #then the daemon answers error -32005 with the reason", async () => {
		// given
		const source = `${BEHIND}
ax.front = 42
emitted = []
daemon._emit = emitted.append

async def main():
	test_daemon._ensure_async_primitives()
	await test_daemon._handle_request(7, {"method": "click", "params": {**background, "x": 60, "y": 40}})

asyncio.run(main())
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps(emitted))\n`);
		// then
		expect(result).toEqual([
			{ id: 7, error: { code: -32005, message: expect.stringContaining("BenchLab is the app in front") } },
		]);
	});

	it("#given a hover asked for by cua_move or a batch move step #when it runs #then it is refused, saying a hover needs the user's own pointer, and nothing is sent", async () => {
		// given
		const source = `${BEHIND}
moved = run(test_daemon.handle_move({**background, "x": 60, "y": 40}))
batch = run(test_daemon.handle_batch({**background, "steps": [{"do": "move", "x": 60, "y": 40}]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({"moved": [moved.get("raised"), moved.get("message")], "step": batch["steps"][0], "events": events}))
`);
		// then
		const refused = expect.stringContaining("a hover needs the user's own pointer");
		expect(result).toEqual({
			moved: ["BackgroundRefusal", refused],
			step: expect.objectContaining({ ok: false, error: refused }),
			events: [],
		});
	});

	it.each([
		{
			case: "the Name field",
			setup: "",
			events: [["set", "AXTextField", "AXSelectedText", "Grace"]],
		},
		{
			case: "a checkbox, which takes no text through accessibility",
			setup: 'remember.attributes["AXWindow"] = window\nax.focus = remember',
			events: [["sky text", 42, "Grace"]],
		},
	])(
		"#given BenchLab behind another app with focus on $case #when text is typed #then it goes in at that focus without BenchLab coming to the front",
		async ({ setup, events }) => {
			// given
			const source = `${BEHIND}
${setup}
result = run(test_daemon.handle_type({**background, "text": "Grace", "screenshot": False}))
`;
			// when
			const result = await runPythonSnippet(`${source}print(json.dumps({"result": result, "events": events}))\n`);
			// then
			expect(result).toEqual({ result: { ok: true }, events });
		},
	);

	it.each([
		{ case: "BenchLab's window holds the focus already", sky: "None", focus: "window", events: CMD_S, refused: null },
		{
			case: "the focus is in another window until the short records go out",
			sky: "Focusing()",
			focus: "other",
			events: [["sky prime", 42, 7001, false], ...CMD_S],
			refused: null,
		},
		{
			case: "the focus stays in another window",
			sky: "None",
			focus: "other",
			events: [
				["sky prime", 42, 7001, false],
				["sky prime", 42, 7001, true],
				["sky prime", 42, 7001, true],
				["set", "Settings", "AXMain", true],
				["set", "Settings", "AXFocused", true],
			],
			refused: "key_route_unproven",
		},
	])(
		"#given $case #when cmd+s is pressed #then the keys go out only once BenchLab's window is proven key",
		async ({ sky, focus, events, refused }) => {
			// given
			const source = `${BEHIND}
class Focusing(FakeSky):
	def prime(self, pid, number, full):
		field.attributes["AXWindow"] = window
		return super().prime(pid, number, full)

test_daemon = behind(${sky})
field.attributes["AXWindow"] = ${focus}
result = run(test_daemon.handle_key({**background, "keys": "cmd+s", "screenshot": False}))
`;
			// when
			const result = await runPythonSnippet(
				`${source}print(json.dumps({"message": result.get("message"), "events": events}))\n`,
			);
			// then
			expect(result).toEqual({ message: refused === null ? null : expect.stringContaining(refused), events });
		},
	);

	it("#given no tree read and no input sent yet #when text is typed #then it is refused, saying where keys go, and nothing is sent", async () => {
		// given
		const source = `${FORM}
ax.front = 7
result = run(host_daemon(ax).handle_type({"target_kind": "localhost", "text": "a", "screenshot": False}))
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps([result.get("raised"), result.get("message"), events]))\n`,
		);
		// then
		expect(result).toEqual([
			"BackgroundRefusal",
			expect.stringContaining("Keys in the background go to the app input last went to"),
			[],
		]);
	});
});

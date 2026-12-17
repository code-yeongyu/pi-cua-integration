import { describe, expect, it } from "vitest";

import { AX_FAKES, FORM, TASKS } from "./ax-fakes.js";
import { runPythonSnippet } from "./python-snippet.js";

describe("batches of steps", () => {
	it("#given a click, typing, a check that misses and a key #when the batch runs #then the steps run in order up to the check and the key is never pressed", async () => {
		// given
		const source = `${FORM}
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "click", "x": 10, "y": 20},
	{"do": "type", "text": "Ada"},
	{"do": "expect", "name": "Saved"},
	{"do": "key", "keys": "Return"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({
	"events": events,
	"ok": [step["ok"] for step in result["steps"]],
	"observed": sorted(key for key in ("tree", "screenshot") if key in result),
}))
`);
		// then
		expect(result).toEqual({
			events: [
				["click", 21, 41],
				["type", "Ada"],
			],
			ok: [true, true, false],
			observed: ["tree"],
		});
	});

	it("#given a button that opens a sheet a few reads later #when a batch presses it, waits for the sheet's button, presses that by name and waits for the sheet to go #then every step passes in that order", async () => {
		// given
		const source = `${FORM}
close = El("AXButton", AXTitle="Close", AXPosition=(500.0, 320.0), AXSize=(80.0, 24.0))
group.children.append(close)
discard = El("AXButton", AXTitle="Discard", AXPosition=(420.0, 380.0), AXSize=(90.0, 24.0))
sheet = El("AXSheet", discard, AXPosition=(300.0, 300.0), AXSize=(400.0, 200.0))
close.on_press = lambda: ax.later(3, lambda: window.children.append(sheet))
discard.on_press = lambda: window.children.remove(sheet)
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "ax_act", "name": "Close", "role": "button", "action": "press"},
	{"do": "wait_for", "name": "Discard", "timeout_ms": 2000},
	{"do": "ax_act", "name": "discard", "action": "press"},
	{"do": "wait_for", "role": "AXSheet", "gone": True},
]}))
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps({"events": events, "ok": [step["ok"] for step in result["steps"]]}))\n`,
		);
		// then
		expect(result).toEqual({
			events: [
				["perform", "Close", "AXPress"],
				["perform", "Discard", "AXPress"],
			],
			ok: [true, true, true, true],
		});
	});

	it.each([
		{
			case: "a click outside the latest screenshot in step 3",
			target: '{"target_kind": "localhost"}',
			steps: '[{"do": "type", "text": "a"}, {"do": "key", "keys": "Tab"}, {"do": "click", "x": 1280, "y": 0}]',
			raised: "ValueError",
		},
		{
			case: "33 steps",
			target: '{"target_kind": "localhost"}',
			steps: '[{"do": "type", "text": "a"}] * 33',
			raised: "ValueError",
		},
		{
			case: "an accessibility check on a sandbox",
			target: '{"target_kind": "sandbox", "target_name": "vm"}',
			steps: '[{"do": "click", "x": 1, "y": 1}, {"do": "expect", "name": "Saved"}]',
			raised: "AxUnavailableError",
		},
	])(
		"#given $case #when the batch is sent #then it is refused before any step runs",
		async ({ target, steps, raised }) => {
			// given
			const source = `${FORM}
result = run(test_daemon.handle_batch({**${target}, "steps": ${steps}}))
`;
			// when
			const result = await runPythonSnippet(`${source}print(json.dumps([result.get("raised"), events]))\n`);
			// then
			expect(result).toEqual([raised, []]);
		},
	);

	it("#given only pixel steps and no tree read yet #when the batch runs #then it answers with the screenshot settled after the last step and no tree", async () => {
		// given
		const source = `${AX_FAKES}
import base64
test_daemon = host_daemon(FakeAx(El("AXWindow")), screens=[screen(), screen((1, 2, 3)), screen((1, 2, 3))])
result = run(test_daemon.handle_batch({"target_kind": "localhost", "steps": [
	{"do": "click", "x": 10, "y": 20},
	{"do": "type", "text": "Ada"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
shot = result["screenshot"]
print(json.dumps([base64.b64decode(shot["data_b64"]).decode(), shot["settle"], "tree" in result]))
`);
		// then
		expect(result).toEqual(["look 3", "settled", false]);
	});

	it("#given a list out of order in an app that is not in front #when a batch reorders it by its rows' names, presses Done and checks the status #then the app comes to the front, two drags put the rows in order, and the tree shows the new order and the status", async () => {
		// given
		const source = `${TASKS}
ax.app.attributes["AXFrontmost"] = False
run(test_daemon.handle_ui_tree(localhost))
wanted = ["Print slides", "Test projector", "Update roster", "Send invites", "Order lunch"]
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "reorder", "id": "e1", "order": wanted},
	{"do": "ax_act", "name": "Done", "role": "button", "action": "press"},
	{"do": "expect", "name": "Status", "value": "Done"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({
	"events": events,
	"steps": [[step["ok"], step.get("detail")] for step in result["steps"]],
	"order": tasks.names,
	"tree": elements(result["tree"]),
}))
`);
		// then
		const wanted = ["Print slides", "Test projector", "Update roster", "Send invites", "Order lunch"];
		expect(result).toEqual({
			events: [
				["set", "BenchLab", "AXFrontmost", true],
				["down", 260, 362],
				["up", 260, 276],
				["down", 260, 218],
				["up", 260, 348],
				["perform", "Done", "AXPress"],
			],
			steps: [
				[true, `Reordered AXTable "Task list" in 2 drags; it reads ${wanted.join(", ")}.`],
				[true, 'Pressed AXButton "Done".'],
				[true, 'found AXStaticText "Status"'],
			],
			order: wanted,
			tree: [
				'~ [e2] AXRow #1 "Print slides" @130,109 200x18 [select]',
				'~ [e3] AXRow #2 "Test projector" @130,127 200x18 [select]',
				'~ [e5] AXRow #4 "Send invites" @130,163 200x18 [select]',
				'~ [e6] AXRow #5 "Order lunch" @130,181 200x18 [select]',
				'~ [e8] AXStaticText "Status" ="Done" @140,207 100x10',
			],
		});
	});

	it("#given a list that takes no drops #when a batch reorders it #then the drag is tried once more, slower, and the step fails saying nothing changed before the next step runs", async () => {
		// given
		const source = `${TASKS}
tasks.takes_drops = False
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "reorder", "id": "e1", "order": ["Print slides"]},
	{"do": "ax_act", "name": "Done", "role": "button", "action": "press"},
]}))
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps({"events": events, "steps": [[s["ok"], s.get("error")] for s in result["steps"]]}))\n`,
		);
		// then
		expect(result).toEqual({
			events: [
				["down", 260, 254],
				["up", 260, 204],
				["down", 260, 254],
				["up", 260, 204],
			],
			steps: [
				[
					false,
					'Dragging "Print slides" changed nothing in AXTable "Task list", twice; it reads Send invites, Print slides, Update roster, Order lunch, Test projector.',
				],
			],
		});
	});

	it("#given an order naming a row the list does not have #when a batch reorders #then nothing is dragged and the step names the rows the list has", async () => {
		// given
		const source = `${TASKS}
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "reorder", "id": "e1", "order": ["Print slides", "Draft agenda"]},
]}))
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps({"events": events, "error": result["steps"][0].get("error")}))\n`,
		);
		// then
		expect(result).toEqual({
			events: [],
			error: 'ElementError: No single row of AXTable "Task list" is named "Draft agenda"; its rows are "Send invites", "Print slides", "Update roster", "Order lunch", "Test projector".',
		});
	});

	it("#given a click whose effect shows a moment later #when the batch waits for a screen change #then the wait passes and its settled look is the final screenshot", async () => {
		// given
		const source = `${AX_FAKES}
import base64
changed = screen((5, 6))
test_daemon = host_daemon(FakeAx(El("AXWindow")), screens=[screen(), screen(), changed, changed])
result = run(test_daemon.handle_batch({"target_kind": "localhost", "steps": [
	{"do": "click", "x": 10, "y": 20},
	{"do": "wait_for", "screen_change": True, "timeout_ms": 2000},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
shot = result["screenshot"]
print(json.dumps([[step["ok"] for step in result["steps"]], base64.b64decode(shot["data_b64"]).decode(), shot["settle"]]))
`);
		// then
		expect(result).toEqual([[true, true], "look 4", "settled"]);
	});
});

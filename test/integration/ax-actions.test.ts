import { describe, expect, it } from "vitest";

import { AX_FAKES, FORM, TASKS } from "./ax-fakes.js";
import { runPythonSnippet } from "./python-snippet.js";

const ACT = `${FORM}
def act(step):
	return run(test_daemon.handle_batch({**localhost, "steps": [{"do": "ax_act", **step}]}))

def outcome(result):
	return {"events": events, "ok": [step["ok"] for step in result["steps"]], "tree": elements(result["tree"])}
`;

describe("accessibility actions", () => {
	it("#given the latest tree #when a listed button is pressed by id #then it is pressed through accessibility and the result lists what the press added", async () => {
		// given
		const source = `${ACT}
run(test_daemon.handle_ui_tree(localhost))
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps(outcome(act({"id": "e6", "action": "press"}))))\n`,
		);
		// then
		expect(result).toEqual({
			events: [["perform", "Apply", "AXPress"]],
			ok: [true],
			tree: ['+ [e7] AXStaticText "Saved" @165,185 30x10'],
		});
	});

	it.each([
		{ takes: true, detail: 'Pressed AXRadioButton "Summary".' },
		{
			takes: false,
			detail:
				'Pressed AXRadioButton "Summary", but it did not become selected; the app ignores the press, so click it instead.',
		},
	])(
		"#given a tab listed as a radio button that takes a press: $takes #when it is pressed #then the step says whether it became selected",
		async ({ takes, detail }) => {
			// given
			const source = `${ACT}
tab = El("AXRadioButton", AXTitle="Summary", AXValue=0, AXPosition=(100.0, 400.0), AXSize=(80.0, 20.0))
if ${takes ? "True" : "False"}:
	tab.on_press = lambda: tab.attributes.__setitem__("AXValue", 1)
group.children.append(tab)
run(test_daemon.handle_ui_tree(localhost))
result = act({"name": "Summary", "role": "AXRadioButton", "action": "press"})
`;
			// when
			const result = await runPythonSnippet(
				`${source}print(json.dumps([[step["ok"], step.get("detail")] for step in result["steps"]]))\n`,
			);
			// then
			expect(result).toEqual([[true, detail]]);
		},
	);

	it("#given a label and a field with the same name #when a step sets a value by that name #then the field takes it", async () => {
		// given
		const source = `${ACT}
label = El("AXStaticText", AXValue="Conflict ID", AXPosition=(100.0, 400.0), AXSize=(80.0, 20.0))
field = El("AXTextField", AXTitle="Conflict ID", AXValue="", AXPosition=(200.0, 400.0), AXSize=(120.0, 20.0))
group.children.extend([label, field])
run(test_daemon.handle_ui_tree(localhost))
result = act({"name": "Conflict ID", "action": "set_value", "value": "LHP-C17"})
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps({"steps": [[step["ok"], step.get("detail")] for step in result["steps"]], "value": field.attributes["AXValue"]}))\n`,
		);
		// then
		expect(result).toEqual({
			steps: [[true, expect.stringContaining('AXTextField "Conflict ID"')]],
			value: "LHP-C17",
		});
	});

	it("#given only a window's close button whose name contains Close #when a step presses button Close #then nothing is pressed and the step fails, so the window stays open", async () => {
		// given
		const source = `${ACT}
chrome = El("AXButton", AXSubrole="AXCloseButton", AXDescription="close button", AXPosition=(10.0, 10.0), AXSize=(14.0, 14.0))
group.children.append(chrome)
run(test_daemon.handle_ui_tree(localhost))
result = act({"name": "Close", "role": "button", "action": "press"})
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps({"events": events, "ok": [step["ok"] for step in result["steps"]], "error": result["steps"][0].get("error")}))\n`,
		);
		// then
		expect(result).toEqual({ events: [], ok: [false], error: expect.stringContaining("No element matches") });
	});

	it("#given a row listed as a checkbox #when a step presses it as a button by name #then the one pressable element with that name is pressed", async () => {
		// given
		const source = `${ACT}
row = El("AXCheckBox", AXTitle="Freight invoice SVL-119", AXPosition=(100.0, 400.0), AXSize=(200.0, 40.0))
group.children.append(row)
run(test_daemon.handle_ui_tree(localhost))
result = act({"name": "Freight invoice", "role": "button", "action": "press"})
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps({"events": events, "steps": [[step["ok"], step.get("detail")] for step in result["steps"]]}))\n`,
		);
		// then
		expect(result).toEqual({
			events: [["perform", "Freight invoice SVL-119", "AXPress"]],
			steps: [[true, 'Pressed AXCheckBox "Freight invoice SVL-119".']],
		});
	});

	it("#given an id whose element was renamed since the tree #when it is pressed #then nothing is pressed and the step fails naming the id", async () => {
		// given
		const source = `${ACT}
run(test_daemon.handle_ui_tree(localhost))
apply.attributes["AXTitle"] = "Delete"
result = act({"id": "e6", "action": "press"})
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps({"events": events, "step": result["steps"][0]}))\n`,
		);
		// then
		expect(result).toEqual({
			events: [],
			step: { ok: false, ms: 0, error: expect.stringContaining("e6") },
		});
	});

	it.each([
		{ focused: true, events: [["set", "AXTextField", "AXValue", "Bob"]] },
		{
			focused: false,
			events: [
				["set", "AXTextField", "AXFocused", true],
				["set", "AXTextField", "AXValue", "Bob"],
			],
		},
	])(
		"#given a text field that has the focus: $focused #when set_value runs #then an unfocused field is focused first and the value is set in one call",
		async ({ focused, events }) => {
			// given
			const source = `${ACT}
ax.focus = field if ${focused ? "True" : "False"} else None
field.attributes["AXFocused"] = ${focused ? "True" : "False"}
run(test_daemon.handle_ui_tree(localhost))
`;
			// when
			const result = await runPythonSnippet(
				`${source}print(json.dumps(outcome(act({"id": "e2", "action": "set_value", "value": "Bob"}))["events"]))\n`,
			);
			// then
			expect(result).toEqual(events);
		},
	);

	it.each([
		{
			value: "high",
			events: [
				["perform", "Priority", "AXPress"],
				["perform", "High", "AXPress"],
			],
			ok: [true],
			tree: ['~ [e4] AXPopUpButton "Priority" ="High" @85,146 70x12 [press,show_menu]'],
		},
		{
			value: "Urgent",
			events: [
				["perform", "Priority", "AXPress"],
				["perform", "AXMenu", "AXCancel"],
			],
			ok: [false],
			tree: [],
		},
	])(
		"#given a pop-up whose menu opens on press #when set_value picks $value #then the matching item is pressed, or the menu is cancelled when none matches",
		async ({ value, events, ok, tree }) => {
			// given
			const source = `${ACT}
def close():
	priority.attributes["AXValue"] = "High"
	priority.children.clear()

priority.on_press = lambda: priority.children.append(
	El("AXMenu", El("AXMenuItem", AXTitle="Low"), El("AXMenuItem", AXTitle="High", on_press=close), on_cancel=priority.children.clear)
)
run(test_daemon.handle_ui_tree(localhost))
`;
			// when
			const result = await runPythonSnippet(
				`${source}print(json.dumps(outcome(act({"id": "e4", "action": "set_value", "value": "${value}"}))))\n`,
			);
			// then
			expect(result).toEqual({ events, ok, tree });
		},
	);

	it("#given a web pop-up whose menu items get their names only after the menu has been read once #when set_value picks an item #then the pick waits for the names and presses the matching item", async () => {
		// given
		const source = `${ACT}
def close():
	priority.attributes["AXValue"] = "High"
	priority.children.clear()

low, high = El("AXMenuItem"), El("AXMenuItem", on_press=close)
menu = El("AXMenu", low, high, on_cancel=priority.children.clear)
reads = []
plain_read = ax.read

def read(element, attributes=daemon.ax_api.ATTRIBUTES):
	if element is menu:
		reads.append(1)
		if len(reads) == 2:
			low.attributes["AXDescription"], high.attributes["AXDescription"] = "Low", "High"
	return plain_read(element, attributes)

ax.read = read
priority.on_press = lambda: priority.children.append(menu)
run(test_daemon.handle_ui_tree(localhost))
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps(outcome(act({"id": "e4", "action": "set_value", "value": "high"}))))\n`,
		);
		// then
		expect(result).toEqual({
			events: [
				["perform", "Priority", "AXPress"],
				["perform", "High", "AXPress"],
			],
			ok: [true],
			tree: ['~ [e4] AXPopUpButton "Priority" ="High" @85,146 70x12 [press,show_menu]'],
		});
	});

	it("#given a table row that is not selected #when it is selected by id #then the table's selected rows become that row and the tree shows it selected", async () => {
		// given
		const source = `${TASKS}
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "steps": [{"do": "ax_act", "id": "e3", "action": "select"}]}))
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps({"events": events, "step": result["steps"][0], "tree": elements(result["tree"])}))\n`,
		);
		// then
		expect(result).toEqual({
			events: [["set", "Task list", "AXSelectedRows", ["AXRow"]]],
			step: { ok: true, ms: 0, detail: 'Selected AXRow #2 "Print slides".' },
			tree: ['~ [e3] AXRow #2 "Print slides" @130,127 200x18 [select] selected'],
		});
	});

	it.each([
		{
			cell: 'El("AXTextField", AXValue="Draft")',
			ok: [true],
			events: [
				["set", "AXTextField", "AXFocused", true],
				["set", "AXTextField", "AXValue", "Final"],
			],
		},
		{ cell: 'El("AXStaticText", AXValue="Draft")', ok: [false], events: [] },
	])(
		"#given a row whose cell holds $cell #when set_value runs on the row #then the row's editable cell takes the value, and a row without one is refused",
		async ({ cell, ok, events }) => {
			// given
			const source = `${AX_FAKES}
row = El("AXRow", El("AXCell", ${cell}), AXIndex=0, AXPosition=(0.0, 0.0), AXSize=(200.0, 20.0))
table = El("AXTable", row, AXDescription="Notes", AXRows=[row], AXVisibleRows=[row], AXPosition=(0.0, 0.0), AXSize=(200.0, 100.0))
test_daemon = host_daemon(FakeAx(El("AXWindow", table, AXTitle="Notes")))
run(test_daemon.handle_ui_tree({"target_kind": "localhost"}))
step = {"do": "ax_act", "id": "e2", "action": "set_value", "value": "Final"}
result = run(test_daemon.handle_batch({"target_kind": "localhost", "steps": [step]}))
`;
			// when
			const result = await runPythonSnippet(
				`${source}print(json.dumps({"ok": [step["ok"] for step in result["steps"]], "events": events}))\n`,
			);
			// then
			expect(result).toEqual({ ok, events });
		},
	);

	it("#given a pop-up that takes the pressed item only a few reads later, as AppKit does after the menu's closing flash #when set_value picks it and a check follows #then the pick waits for the menu to close and the check sees the item", async () => {
		// given
		const source = `${ACT}
menu = El("AXMenu", El("AXMenuItem", AXTitle="Low"), El("AXMenuItem", AXTitle="High"))
priority.on_press = lambda: priority.children.append(menu)
reads = []
plain_read = ax.read

def read(element, attributes=daemon.ax_api.ATTRIBUTES):
	if element is priority and "AXChildren" in attributes and events[-1:] == [["perform", "High", "AXPress"]]:
		reads.append(1)
		if len(reads) == 3:
			priority.attributes["AXValue"] = "High"
			priority.children.clear()
	return plain_read(element, attributes)

ax.read = read
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "ax_act", "id": "e4", "action": "set_value", "value": "high"},
	{"do": "expect", "role": "AXPopUpButton", "value": "High"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps([step["ok"] for step in result["steps"]]))\n`);
		// then
		expect(result).toEqual([true, true]);
	});

	it("#given a pop-up whose menu stays open after its item is pressed #when set_value picks it #then the menu is cancelled and the step fails saying so", async () => {
		// given
		const source = `${ACT}
daemon.action_batch.ax_actions.MENU_WAIT_S = 0.05
menu = El("AXMenu", El("AXMenuItem", AXTitle="High"), on_cancel=lambda: priority.children.clear())
priority.on_press = lambda: priority.children.append(menu)
run(test_daemon.handle_ui_tree(localhost))
result = act({"id": "e4", "action": "set_value", "value": "High"})
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps({"events": events, "step": result["steps"][0]}))\n`,
		);
		// then
		expect(result).toEqual({
			events: [
				["perform", "Priority", "AXPress"],
				["perform", "High", "AXPress"],
				["perform", "High", "AXPress"],
				["perform", "AXMenu", "AXCancel"],
			],
			step: { ok: false, ms: expect.any(Number), error: expect.stringContaining("kept its menu open") },
		});
	});

	it("#given a web pop-up whose menu lets the first press on its item go by #when set_value picks the item #then it is pressed again and the pop-up shows it", async () => {
		// given
		const source = `${ACT}
daemon.action_batch.ax_actions.MENU_WAIT_S = 0.05
presses = []

def take():
	presses.append(1)
	if len(presses) == 2:
		priority.children.clear()
		priority.attributes["AXValue"] = "High"

menu = El("AXMenu", El("AXMenuItem", AXTitle="High", on_press=take))
priority.on_press = lambda: priority.children.append(menu)
run(test_daemon.handle_ui_tree(localhost))
result = act({"id": "e4", "action": "set_value", "value": "High"})
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps([[step["ok"], step.get("detail")] for step in result["steps"]]))\n`,
		);
		// then
		expect(result).toEqual([[true, 'Picked "High" in AXPopUpButton "Priority".']]);
	});

	it.each([
		{ value: "off", events: [["perform", "Remember me", "AXPress"]] },
		{ value: "on", events: [] },
	])(
		"#given a checkbox that is on #when set_value asks for $value #then it is pressed only when its state differs",
		async ({ value, events }) => {
			// given
			const source = `${ACT}
run(test_daemon.handle_ui_tree(localhost))
`;
			// when
			const result = await runPythonSnippet(
				`${source}print(json.dumps(outcome(act({"id": "e3", "action": "set_value", "value": "${value}"}))["events"]))\n`,
			);
			// then
			expect(result).toEqual(events);
		},
	);
});

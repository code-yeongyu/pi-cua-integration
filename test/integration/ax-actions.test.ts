import { describe, expect, it } from "vitest";

import { FORM } from "./ax-fakes.js";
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

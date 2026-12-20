import { describe, expect, it } from "vitest";

import { AX_FAKES, FORM } from "./ax-fakes.js";
import { runPythonSnippet } from "./python-snippet.js";

/** The form with a Close button that brings up a sheet; its Save button closes it. */
const SHEET = `${FORM}
close = El("AXButton", AXTitle="Close", AXPosition=(400.0, 320.0), AXSize=(80.0, 24.0))
group.children.append(close)
save = El("AXButton", AXTitle="Save", AXPosition=(420.0, 380.0), AXSize=(90.0, 24.0))
sheet = El("AXSheet", save, AXDescription="alert", AXPosition=(300.0, 300.0), AXSize=(400.0, 200.0))
close.on_press = lambda: window.children.append(sheet)
save.on_press = lambda: window.children.remove(sheet)
run(test_daemon.handle_ui_tree(localhost))
asked = run(test_daemon.handle_batch({**localhost, "steps": [{"do": "ax_act", "id": "e7", "action": "press"}]}))

def marks(tree):
	return [line[: line.index("]") + 1] for line in elements(tree)]
`;

/**
 * BenchLab's notes the way AppKit saves them: Save renames the selected note and rebuilds the window's views, so every
 * element is new and the old ones can no longer be read (AXError -25202).
 */
const NOTES = `${AX_FAKES}
names = ["Supplier audit", "Office move", "Team offsite"]

class Rebuilt(FakeAx):
	def read(self, element, attributes=daemon.ax_api.ATTRIBUTES):
		if getattr(element, "gone", False):
			raise daemon.ax_api.AxCallError("Reading the element", -25202)
		return super().read(element, attributes)

def retire(element):
	element.gone = True
	for child in element.children:
		retire(child)

def show():
	rows = [
		El("AXRow", El("AXCell", El("AXStaticText", AXValue=name)), AXIndex=index,
			AXPosition=(60.0, 200.0 + 36.0 * index), AXSize=(400.0, 36.0))
		for index, name in enumerate(names)
	]

	def selected(attribute, value):
		for row in rows:
			row.attributes["AXSelected"] = row in value

	table = El("AXTable", *rows, AXDescription="Notes", AXRows=list(rows), AXVisibleRows=list(rows),
		AXPosition=(60.0, 200.0), AXSize=(400.0, 108.0), on_set=selected)
	label = El("AXStaticText", AXValue="Title", AXPosition=(500.0, 200.0), AXSize=(60.0, 20.0))
	field = El("AXTextField", AXValue=names[0], AXTitleUIElement=label, AXPosition=(580.0, 200.0), AXSize=(200.0, 22.0))
	save = El("AXButton", AXTitle="Save", AXPosition=(500.0, 400.0), AXSize=(80.0, 24.0))
	save.on_press = lambda: saved(field)
	for old in window.children:
		retire(old)
	window.children[:] = [El("AXGroup", table, label, field, save, AXPosition=(0.0, 0.0), AXSize=(800.0, 600.0))]
	window.children[0].attributes["AXParent"] = window
	return rows

def saved(field):
	names[0] = field.attributes["AXValue"]
	shown_rows[:] = show()

window = El("AXWindow", AXTitle="BenchLab", AXPosition=(0.0, 0.0), AXSize=(800.0, 600.0))
shown_rows = show()
test_daemon = host_daemon(Rebuilt(window))
localhost = {"target_kind": "localhost"}
run(test_daemon.handle_ui_tree(localhost))
`;

describe("element ids across reads", () => {
	it("#given a sheet that came up over the form #when a batch acts on a form id while the sheet is open, and another answers the sheet first #then the first is refused and the second acts on it, and the form keeps its ids", async () => {
		// given
		const source = `${SHEET}
covered = run(test_daemon.handle_batch({**localhost, "steps": [{"do": "ax_act", "id": "e2", "action": "set_value", "value": "Grace"}]}))
answered = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "ax_act", "id": "e9", "action": "press"},
	{"do": "wait_for", "id": "e8", "gone": True},
	{"do": "ax_act", "id": "e2", "action": "set_value", "value": "Grace"},
	{"do": "expect", "id": "e2", "value": "Grace"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({
	"sheet": marks(asked["tree"]),
	"covered": covered["steps"][0].get("error"),
	"steps": [step["ok"] for step in answered["steps"]],
	"tree": marks(answered["tree"]),
}))
`);
		// then
		expect(result).toEqual({
			sheet: ["[e8]", "[e9]"],
			covered: "ElementError: e2 is not in the latest accessibility tree; read the tree again.",
			steps: [true, true, true, true],
			tree: ["+ [e1]", "+ [e2]", "+ [e3]", "+ [e4]", "+ [e5]", "+ [e6]", "+ [e7]", "- [e8]", "- [e9]"],
		});
	});

	it("#given notes whose Save rebuilds every view #when a batch edits the title, saves, checks the first row, selects the second and edits the title again by the ids read before #then each step acts on the element rebuilt in its place and the tree keeps every id", async () => {
		// given
		const source = `${NOTES}
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "ax_act", "id": "e6", "action": "set_value", "value": "Raven plan"},
	{"do": "ax_act", "id": "e7", "action": "press"},
	{"do": "expect", "id": "e2", "value": "Raven plan"},
	{"do": "ax_act", "id": "e3", "action": "select"},
	{"do": "ax_act", "id": "e6", "action": "set_value", "value": "Office plan"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({
	"steps": [step.get("detail", step.get("error")) for step in result["steps"]],
	"selected": [row.attributes.get("AXSelected") is True for row in shown_rows],
	"tree": elements(result["tree"]),
}))
`);
		// then
		expect(result).toEqual({
			steps: [
				'Set AXTextField "Title" to "Raven plan".',
				'Pressed AXButton "Save".',
				'found AXRow #1 "Raven plan"',
				'Selected AXRow #2 "Office move".',
				'Set AXTextField "Title" to "Office plan".',
			],
			selected: [false, true, false],
			tree: [
				'~ [e2] AXRow #1 "Raven plan" @130,109 200x18 [select]',
				'~ [e3] AXRow #2 "Office move" @130,127 200x18 [select] selected',
				'~ [e6] AXTextField "Title" ="Office plan" @340,105 100x11 [set_value]',
			],
		});
	});

	it.each([
		{ step: '{"do": "wait_for", "id": "e2", "gone": True}', outcome: [true, "e2 is gone"] },
		{ step: '{"do": "expect", "id": "e2", "value": "Saved"}', outcome: [true, 'found AXStaticText "Saved"'] },
	])(
		"#given a text the app replaces with a new one in its place #when a batch then runs $step #then gone looks for the text itself and a check reads the one in its place",
		async ({ step, outcome }) => {
			// given
			const source = `${AX_FAKES}
status = El("AXStaticText", AXValue="Saving", AXPosition=(100.0, 100.0), AXSize=(60.0, 20.0))
finish = El("AXButton", AXTitle="Finish", AXPosition=(100.0, 200.0), AXSize=(80.0, 24.0))
window = El("AXWindow", finish, status, AXTitle="BenchLab", AXPosition=(0.0, 0.0), AXSize=(800.0, 600.0))

def replace_status():
	window.children[1] = El("AXStaticText", AXValue="Saved", AXPosition=(100.0, 100.0), AXSize=(60.0, 20.0))
	window.children[1].attributes["AXParent"] = window

finish.on_press = replace_status
test_daemon = host_daemon(FakeAx(window))
run(test_daemon.handle_ui_tree({"target_kind": "localhost"}))
result = run(test_daemon.handle_batch({"target_kind": "localhost", "steps": [
	{"do": "ax_act", "id": "e1", "action": "press"},
	${step},
]}))
`;
			// when
			const result = await runPythonSnippet(`${source}
last = result["steps"][-1]
print(json.dumps([last["ok"], last.get("detail", last.get("error"))]))
`);
			// then
			expect(result).toEqual(outcome);
		},
	);

	it("#given a checkbox removed from the form and the form read again #when a batch presses the checkbox's id #then the id names nothing, not the pop-up that moved into its place", async () => {
		// given
		const source = `${FORM}
run(test_daemon.handle_ui_tree(localhost))
group.children.remove(remember)
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "steps": [{"do": "ax_act", "id": "e3", "action": "press"}]}))
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps({"events": events, "error": result["steps"][0].get("error")}))\n`,
		);
		// then
		expect(result).toEqual({
			events: [],
			error: "ElementError: e3 is not in the latest accessibility tree; read the tree again.",
		});
	});
});

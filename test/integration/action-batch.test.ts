import { describe, expect, it } from "vitest";

import { AX_FAKES, FORM, TASKS } from "./ax-fakes.js";
import { runPythonSnippet } from "./python-snippet.js";

/** The form with a Next button that raises a permission sheet; either answer closes it and shows step 2. */
const PERMISSION = `${FORM}
next_button = El("AXButton", AXTitle="Next", AXPosition=(400.0, 320.0), AXSize=(80.0, 24.0))
group.children.append(next_button)
asks = El("AXStaticText", AXValue="\\u201cBenchLab\\u201d would like to access your Photos.", AXPosition=(320.0, 340.0), AXSize=(200.0, 20.0))
deny = El("AXButton", AXTitle="Don\\u2019t Allow", AXPosition=(320.0, 400.0), AXSize=(90.0, 24.0))
allow = El("AXButton", AXTitle="Allow", AXPosition=(420.0, 400.0), AXSize=(90.0, 24.0))
prompt = El("AXSheet", asks, deny, allow, AXDescription="alert", AXPosition=(300.0, 300.0), AXSize=(400.0, 200.0))
step_two = El("AXStaticText", AXValue="Step 2", AXPosition=(100.0, 100.0), AXSize=(60.0, 20.0))
next_button.on_press = lambda: window.children.append(prompt)

def answered():
	window.children.remove(prompt)
	group.children.append(step_two)

deny.on_press = answered
allow.on_press = answered
run(test_daemon.handle_ui_tree(localhost))
`;
const ASKS = "\u201cBenchLab\u201d would like to access your Photos.";
/**
 * A BenchLab sign-up page in an 800x600-point window, 400x300 pixels of the 1280x831 screenshot: 50x38 of its 160x104
 * grey cells. `window_screen(left, top, right, bottom)` is a look whose cells in that box changed.
 */
const SIGN_UP = `${AX_FAKES}
email = El("AXTextField", AXDescription="Email address", AXValue="", AXPosition=(100.0, 150.0), AXSize=(300.0, 24.0))
sign_up = El("AXButton", AXTitle="Sign up", AXPosition=(100.0, 250.0), AXSize=(120.0, 30.0))
status = El("AXStaticText", AXDescription="Status", AXValue="", AXPosition=(100.0, 500.0), AXSize=(400.0, 20.0))
page = El("AXGroup", email, sign_up, status, AXDescription="Northwind Weekly page", AXPosition=(0.0, 0.0), AXSize=(800.0, 600.0))
window = El("AXWindow", page, AXTitle="BenchLab", AXPosition=(0.0, 0.0), AXSize=(800.0, 600.0))
ax = FakeAx(window)
localhost = {"target_kind": "localhost"}

def window_screen(left=0, top=0, right=0, bottom=0):
	cells = bytearray([100]) * (160 * 104)
	for row in range(top, bottom):
		for column in range(left, right):
			cells[row * 160 + column] = 200
	return bytes(cells)
`;
/** The form with a Close button that asks whether to save the changes first. */
const SAVE_SHEET = `${FORM}
close = El("AXButton", AXTitle="Close", AXPosition=(400.0, 320.0), AXSize=(80.0, 24.0))
group.children.append(close)
asks = El("AXStaticText", AXValue="Do you want to save the changes?", AXPosition=(320.0, 340.0), AXSize=(200.0, 20.0))
titles = ["Save", "Don\\u2019t Save", "Cancel"]
buttons = [El("AXButton", AXTitle=title, AXPosition=(320.0 + 90.0 * n, 400.0), AXSize=(80.0, 24.0)) for n, title in enumerate(titles)]
sheet = El("AXSheet", asks, *buttons, AXDescription="alert", AXPosition=(300.0, 300.0), AXSize=(400.0, 200.0))
close.on_press = lambda: window.children.append(sheet)
run(test_daemon.handle_ui_tree(localhost))
`;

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

	it("#given keys spelled out by name #when a batch presses them #then each is pressed as the character it names", async () => {
		// given
		const source = `${FORM}
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "key", "keys": ["asterisk", "cmd+plus", "Shift+Comma"]},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({"events": events, "ok": [step["ok"] for step in result["steps"]]}))
`);
		// then
		expect(result).toEqual({
			events: [
				["key", ["*"]],
				["key", ["cmd", "+"]],
				["key", ["Shift", ","]],
			],
			ok: [true],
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

	it("#given a press that raises a permission sheet #when the next step names nothing in it #then the batch stops before that step, says what the sheet asks and offers, and lists the sheet with ids", async () => {
		// given
		const source = `${PERMISSION}
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "ax_act", "name": "Next", "action": "press"},
	{"do": "ax_act", "id": "e2", "action": "set_value", "value": "Bob"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({"events": events, "steps": result["steps"], "answers": result["dialog_answers"], "tree": elements(result["tree"])}))
`);
		// then
		expect(result).toEqual({
			events: [["perform", "Next", "AXPress"]],
			steps: [
				{ ok: true, ms: 0, detail: 'Pressed AXButton "Next".' },
				{
					ok: false,
					ms: 0,
					error: `Not run: a sheet "${ASKS}" with the buttons "Don\u2019t Allow", "Allow" came up after step 1; answer it first in the next batch.`,
				},
			],
			answers: ["Don\u2019t Allow"],
			tree: [
				'[e8] AXSheet "alert" @250,200 200x100',
				`[e9] AXStaticText "${ASKS}" @210,175 100x10`,
				'[e10] AXButton "Don\u2019t Allow" @182,206 45x12 [press]',
				'[e11] AXButton "Allow" @232,206 45x12 [press]',
			],
		});
	});

	it("#given on_dialog names Don't Allow with a straight quote #when a press raises the permission sheet #then the batch presses Don\u2019t Allow, notes it on that step and goes on", async () => {
		// given
		const source = `${PERMISSION}
result = run(test_daemon.handle_batch({**localhost, "on_dialog": {"press": "Don't Allow"}, "steps": [
	{"do": "ax_act", "name": "Next", "action": "press"},
	{"do": "wait_for", "name": "Step 2"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({"events": events, "ok": [step["ok"] for step in result["steps"]], "answered": result["steps"][0].get("answered")}))
`);
		// then
		expect(result).toEqual({
			events: [
				["perform", "Next", "AXPress"],
				["perform", "Don\u2019t Allow", "AXPress"],
			],
			ok: [true, true],
			answered: [`answered a sheet "${ASKS}" with "Don\u2019t Allow"`],
		});
	});

	it("#given every switch raises a save sheet #when on_dialog presses Save #then each sheet is answered in turn and every step runs", async () => {
		// given
		const source = `${FORM}
def save_sheet():
	save = El("AXButton", AXTitle="Save", AXPosition=(420.0, 380.0), AXSize=(90.0, 24.0))
	discard = El("AXButton", AXTitle="Don\\u2019t Save", AXPosition=(420.0, 410.0), AXSize=(90.0, 24.0))
	sheet = El("AXSheet", save, discard, AXDescription="alert", AXPosition=(300.0, 300.0), AXSize=(400.0, 200.0))
	save.on_press = lambda: window.children.remove(sheet)
	window.children.append(sheet)

for title, left in (("Row 2", 100.0), ("Row 3", 200.0), ("Done", 300.0)):
	group.children.append(El("AXButton", AXTitle=title, AXPosition=(left, 500.0), AXSize=(80.0, 24.0), on_press=save_sheet))
result = run(test_daemon.handle_batch({**localhost, "on_dialog": {"press": "Save"}, "steps": [
	{"do": "ax_act", "name": "Row 2", "action": "press"},
	{"do": "ax_act", "name": "Row 3", "action": "press"},
	{"do": "ax_act", "name": "Done", "action": "press"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({"pressed": [event[1] for event in events], "answers": [len(step.get("answered", [])) for step in result["steps"]]}))
`);
		// then
		expect(result).toEqual({
			pressed: ["Row 2", "Save", "Row 3", "Save", "Done", "Save"],
			answers: [1, 1, 1],
		});
	});

	it.each([
		{
			background: false,
			events: [
				["activate", 42, [0, 0, 2560, 1662]],
				["click", 21, 41],
				["perform", "Remember me", "AXPress"],
			],
			front: ["Brought BenchLab to the front first.", null],
		},
		{
			background: true,
			events: [
				["sky click", 7001, [21, 41], "left", 1, 0],
				["perform", "Remember me", "AXPress"],
			],
			front: [null, null],
		},
	])(
		"#given another app in front and background $background #when a batch clicks in BenchLab's window and presses one of its controls #then BenchLab comes to the front once, before the click, only when not in the background, where the click goes to its window through SkyLight",
		async ({ background, events, front }) => {
			// given
			const source = `${FORM}
benchlab = {**localhost, "app": "BenchLab", "background": ${background ? "True" : "False"}}
run(test_daemon.handle_ui_tree(benchlab))
ax.front = 7
result = run(test_daemon.handle_batch({**benchlab, "steps": [
	{"do": "click", "x": 10, "y": 20},
	{"do": "ax_act", "id": "e3", "action": "press"},
]}))
`;
			// when
			const result = await runPythonSnippet(`${source}
print(json.dumps({"events": events, "front": [step.get("front") for step in result["steps"]]}))
`);
			// then
			expect(result).toEqual({ events, front });
		},
	);

	it.each([
		{
			call: "a batch",
			request: 'handle_batch({**benchlab, "steps": [{"do": "click", "x": 10, "y": 20}]})',
			front: 'result["steps"][0]["front"]',
		},
		{ call: "cua_click", request: 'handle_click({**benchlab, "x": 10, "y": 20})', front: 'result["front"]' },
	])(
		"#given another app in front and a host pointer that reads a move only a moment later #when $call clicks in BenchLab's window #then BenchLab comes to the front first and the press goes down once the pointer reads the click's point",
		async ({ request, front }) => {
			// given
			const source = `${FORM}
class LaggingHost(FakeHost):
	"""cua on the host: a move reads a few looks later, and a press lands where the pointer reads then."""

	def __init__(self):
		super().__init__()
		self.at, self.sent, self.reads = (0, 0), (0, 0), 0

	def where(self):
		self.reads += 1
		if self.reads >= 3:
			self.at = self.sent
		return self.at

	async def move(self, x, y):
		self.sent, self.reads = (x, y), 0
		events.append(["move", x, y])

	async def click(self, x, y, button="left"):
		events.append(["click", *self.at])

ax.front = 7
test_daemon = host_daemon(ax, host=LaggingHost())
benchlab = {**localhost, "app": "BenchLab"}
result = run(test_daemon.${request})
`;
			// when
			const result = await runPythonSnippet(`${source}print(json.dumps({"events": events, "front": ${front}}))\n`);
			// then
			expect(result).toEqual({
				events: [
					["activate", 42, [0, 0, 2560, 1662]],
					["move", 21, 41],
					["click", 21, 41],
				],
				front: "Brought BenchLab to the front first.",
			});
		},
	);

	it.each([
		{
			case: "a click outside the latest screenshot in step 3",
			target: '{"target_kind": "localhost"}',
			steps: '[{"do": "type", "text": "a"}, {"do": "key", "keys": "Tab"}, {"do": "click", "x": 1280, "y": 0}]',
			raised: "ValueError",
		},
		{
			case: "65 steps",
			target: '{"target_kind": "localhost"}',
			steps: '[{"do": "type", "text": "a"}] * 65',
			raised: "ValueError",
		},
		{
			case: "a check that names an element both by id and by name",
			target: '{"target_kind": "localhost"}',
			steps: '[{"do": "type", "text": "a"}, {"do": "expect", "id": "e2", "name": "Name"}]',
			raised: "ValueError",
		},
		{
			case: "a pause over 15 s",
			target: '{"target_kind": "localhost"}',
			steps: '[{"do": "type", "text": "a"}, {"do": "pause", "ms": 15001}]',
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
result = run(test_daemon.handle_batch({"target_kind": "localhost", "background": False, "steps": [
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

	it("#given a batch that presses in one app and then names another #when it runs in front #then the steps after the app step read and act in that app, the step says so, and the next request acts there too", async () => {
		// given
		const source = `${TASKS}
read_apps = []
plain_scope = ax.scope

def scope(app):
	read_apps.append(app)
	return plain_scope(app)

ax.scope = scope
ax.apps_with_windows["Mail"] = 7
benchlab = {**localhost, "app": "BenchLab", "background": False}
run(test_daemon.handle_ui_tree(benchlab))
read_apps.clear()
result = run(test_daemon.handle_batch({**benchlab, "steps": [
	{"do": "ax_act", "name": "Done", "role": "button", "action": "press"},
	{"do": "app", "app": "Mail"},
	{"do": "expect", "name": "Status"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({
	"steps": [[step["ok"], step.get("detail")] for step in result["steps"]],
	"after_switch": read_apps[read_apps.index("Mail"):] if "Mail" in read_apps else [],
	"before_switch": read_apps[: read_apps.index("Mail")] if "Mail" in read_apps else read_apps,
	"next_default": test_daemon._ax.app,
}))
`);
		// then
		expect(result).toEqual({
			steps: [
				[true, 'Pressed AXButton "Done".'],
				[true, "Acting in Mail from here."],
				[true, 'found AXStaticText "Status"'],
			],
			after_switch: expect.arrayContaining(["Mail"]),
			before_switch: expect.not.arrayContaining(["Mail"]),
			next_default: "Mail",
		});
		expect((result as { after_switch: string[] }).after_switch.every((app) => app === "Mail")).toBe(true);
	});

	it.each([
		{
			background: false,
			activated: [["activate", 42, null]],
			drags: [
				["down", 260, 362],
				["up", 260, 276],
				["down", 260, 218],
				["up", 260, 348],
			],
			front: "Brought BenchLab to the front first.",
		},
		{
			background: true,
			activated: [],
			drags: [
				["sky drag", 7001, [260, 362], [260, 276]],
				["sky drag", 7001, [260, 218], [260, 348]],
			],
			front: null,
		},
	])(
		"#given a list out of order in an app that is not in front and background $background #when a batch reorders it by its rows' names, presses Done and checks the status #then the app comes to the front first only when not in the background, two drags (through SkyLight in the background) put the rows in order, and the tree shows the new order and the status",
		async ({ background, activated, drags, front }) => {
			// given
			const source = `${TASKS}
benchlab = {**localhost, "app": "BenchLab", "background": ${background ? "True" : "False"}}
run(test_daemon.handle_ui_tree(benchlab))
ax.front = 7
wanted = ["Print slides", "Test projector", "Update roster", "Send invites", "Order lunch"]
result = run(test_daemon.handle_batch({**benchlab, "steps": [
	{"do": "reorder", "id": "e1", "order": wanted},
	{"do": "ax_act", "name": "Done", "role": "button", "action": "press"},
	{"do": "expect", "name": "Status", "value": "Done"},
]}))
`;
			// when
			const result = await runPythonSnippet(`${source}
print(json.dumps({
	"events": events,
	"steps": [[step["ok"], step.get("detail"), step.get("front")] for step in result["steps"]],
	"order": tasks.names,
	"tree": elements(result["tree"]),
}))
`);
			// then
			const wanted = ["Print slides", "Test projector", "Update roster", "Send invites", "Order lunch"];
			expect(result).toEqual({
				events: [...activated, ...drags, ["perform", "Done", "AXPress"]],
				steps: [
					[true, `Reordered AXTable "Task list" in 2 drags; it reads ${wanted.join(", ")}.`, front],
					[true, 'Pressed AXButton "Done".', null],
					[true, 'found AXStaticText "Status"', null],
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
		},
	);

	it("#given a list that raises a save sheet when a row is dropped #when a batch reorders it with onDialog pressing Save, then presses Done #then the sheet is answered after the reorder, which notes it, and Done is pressed", async () => {
		// given
		const source = `${TASKS}
save = El("AXButton", AXTitle="Save", AXPosition=(420.0, 380.0), AXSize=(90.0, 24.0))
discard = El("AXButton", AXTitle="Don\\u2019t Save", AXPosition=(420.0, 410.0), AXSize=(90.0, 24.0))
sheet = El("AXSheet", save, discard, AXDescription="alert", AXPosition=(300.0, 300.0), AXSize=(400.0, 200.0))
save.on_press = lambda: window.children.remove(sheet)
plain_drop = tasks.drop

def drop(start, end):
	plain_drop(start, end)
	window.children.append(sheet)

tasks.drop = drop
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "on_dialog": {"press": "Save"}, "steps": [
	{"do": "reorder", "id": "e1", "order": ["Print slides"]},
	{"do": "ax_act", "name": "Done", "role": "button", "action": "press"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({"events": events, "steps": [[step["ok"], step.get("answered")] for step in result["steps"]]}))
`);
		// then
		expect(result).toEqual({
			events: [
				["down", 260, 254],
				["up", 260, 204],
				["perform", "Save", "AXPress"],
				["perform", "Done", "AXPress"],
			],
			steps: [
				[true, ['answered a sheet with "Save"']],
				[true, null],
			],
		});
	});

	it("#given a row whose name has a curly apostrophe #when a batch reorders it naming it with a straight one #then that row moves to the top", async () => {
		// given
		const source = `${TASKS}
tasks.names[1] = "Print Bob\\u2019s slides"
tasks.rows[1].children[0].children[0].attributes["AXValue"] = tasks.names[1]
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "steps": [{"do": "reorder", "id": "e1", "order": ["Print Bob's slides"]}]}))
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps([result["steps"][0]["ok"], tasks.names[0]]))\n`);
		// then
		expect(result).toEqual([true, "Print Bob\u2019s slides"]);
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
result = run(test_daemon.handle_batch({"target_kind": "localhost", "background": False, "steps": [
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

	it("#given a hover followed by a 1.5 s rest #when the batch runs #then the screenshot settles only after the rest, against the look taken before the hover", async () => {
		// given
		const source = `${AX_FAKES}
class HoverHost(FakeHost):
	async def move(self, x, y):
		events.append(["move", x, y])

tooltip = screen((5, 6))
test_daemon = host_daemon(FakeAx(El("AXWindow")), screens=[screen(), tooltip, tooltip], host=HoverHost())
looked = []
plain_looker = test_daemon._looker

def timed_looker(key, target, kind):
	look = plain_looker(key, target, kind)

	async def timed():
		looked.append(round(test_daemon._clock.now() * 1000))
		return await look()

	return timed

test_daemon._looker = timed_looker
result = run(test_daemon.handle_batch({"target_kind": "localhost", "background": False, "steps": [
	{"do": "move", "x": 10, "y": 20},
	{"do": "pause", "ms": 1500, "rest": True},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps([events, [step["ok"] for step in result["steps"]], looked, result["screenshot"]["settle"]]))
`);
		// then
		expect(result).toEqual([[["move", 21, 41]], [true, true], [0, 1540, 1600], "settled"]);
	});

	it.each([
		{
			case: "a click whose change settles at once",
			screens: "[screen(), changed, changed]",
			waited: [100, 100],
			settle: "settled",
		},
		{ case: "a click that changes nothing", screens: "[screen()]", waited: [900, 1000], settle: "unchanged" },
	])(
		"#given $case and then a bare 1 s wait #when the batch runs #then the wait ends once the screen settles, takes all of its second only when nothing changes, and never fails",
		async ({ screens, waited, settle }) => {
			// given
			const source = `${AX_FAKES}
import base64
changed = screen((5, 6))
test_daemon = host_daemon(FakeAx(El("AXWindow")), screens=${screens})
result = run(test_daemon.handle_batch({"target_kind": "localhost", "background": False, "steps": [
	{"do": "click", "x": 10, "y": 20},
	{"do": "pause", "ms": 1000},
]}))
`;
			// when
			const result = await runPythonSnippet(`${source}
pause = result["steps"][1]
print(json.dumps([pause["ok"], pause["ms"], result["screenshot"]["settle"]]))
`);
			// then
			const [ok, ms, end] = result as [boolean, number, string];
			expect([ok, end]).toEqual([true, settle]);
			expect(ms).toBeGreaterThanOrEqual(waited[0] ?? 0);
			expect(ms).toBeLessThanOrEqual(waited[1] ?? 0);
		},
	);

	it("#given a press that raises a permission sheet and a pause after it #when the step after the pause presses a button of the sheet #then the sheet counts as planned for and the press goes to it", async () => {
		// given
		const source = `${PERMISSION}
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "ax_act", "name": "Next", "action": "press"},
	{"do": "pause", "ms": 300},
	{"do": "ax_act", "name": "Allow", "role": "button", "action": "press"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps({"events": events, "ok": [step["ok"] for step in result["steps"]], "dialog": result.get("dialog")}))
`);
		// then
		expect(result).toEqual({
			events: [
				["perform", "Next", "AXPress"],
				["perform", "Allow", "AXPress"],
			],
			ok: [true, true, true],
			dialog: null,
		});
	});

	it.each([
		{
			case: "puts a cookie banner over the form",
			press: `page.children.append(El("AXGroup", *[El("AXButton", AXTitle=title, AXPosition=(60.0 + 240.0 * n, 400.0), AXSize=(200.0, 30.0)) for n, title in enumerate(["Accept all", "Reject non-essential", "Manage choices"])], AXDescription="We value your privacy", AXPosition=(20.0, 20.0), AXSize=(760.0, 560.0)))`,
			after: "window_screen(2, 2, 48, 36)",
			end: { window_change: 0.823, new_buttons: ["Accept all", "Reject non-essential", "Manage choices"] },
		},
		{
			case: "signs up",
			press: `page.children.append(El("AXStaticText", AXValue="Thanks, you are signed up.", AXPosition=(100.0, 460.0), AXSize=(240.0, 16.0))); status.attributes["AXValue"] = "Signed up"`,
			after: "window_screen(5, 30, 20, 32)",
			end: { window_change: 0.016, new_buttons: null },
		},
	])(
		"#given a Sign up button that $case #when a batch presses it and waits for the screen #then the result says how much of the window changed, from the wait's own looks, and which buttons came up that no step names",
		async ({ press, after, end }) => {
			// given
			const source = `${SIGN_UP}
def pressed():
	${press}

sign_up.on_press = pressed
test_daemon = host_daemon(ax, screens=[window_screen(), ${after}])
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "ax_act", "name": "Sign up", "action": "press"},
	{"do": "wait_for", "screen_change": True, "timeout_ms": 2000},
]}))
`;
			// when
			const result = await runPythonSnippet(`${source}
print(json.dumps({
	"ok": [step["ok"] for step in result["steps"]],
	"window_change": result.get("window_change"),
	"new_buttons": result.get("new_buttons"),
}))
`);
			// then
			expect(result).toEqual({ ok: [true, true], ...end });
		},
	);

	it("#given a Sign up button that brings up a Confirm sign-up button #when the batch's next step waits for that button by name #then it does not count as a button that came up unplanned", async () => {
		// given
		const source = `${SIGN_UP}
confirm = El("AXButton", AXTitle="Confirm sign-up", AXPosition=(100.0, 300.0), AXSize=(160.0, 30.0))
sign_up.on_press = lambda: page.children.append(confirm)
test_daemon = host_daemon(ax, screens=[window_screen(), window_screen(5, 30, 20, 32)])
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "ax_act", "name": "Sign up", "action": "press"},
	{"do": "wait_for", "name": "Confirm sign-up", "timeout_ms": 500},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps([[step["ok"] for step in result["steps"]], result.get("new_buttons")]))
`);
		// then
		expect(result).toEqual([[true, true], null]);
	});

	it("#given a form read into the tree #when a batch checks its field by id, sets it, waits for the new value and checks the old one #then checks by id read the field as it is now and a miss says what it shows", async () => {
		// given
		const source = `${FORM}
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "expect", "id": "e2", "value": "Ada"},
	{"do": "ax_act", "id": "e2", "action": "set_value", "value": "Grace"},
	{"do": "wait_for", "id": "e2", "value": "Grace", "timeout_ms": 500},
	{"do": "expect", "id": "e2", "value": "Ada"},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps([[step["ok"], step.get("detail", step.get("error"))] for step in result["steps"]]))
`);
		// then
		expect(result).toEqual([
			[true, 'found AXTextField "Name"'],
			[true, 'Set AXTextField "Name" to "Grace".'],
			[true, 'found AXTextField "Name"'],
			[false, 'Expected e2 ="Ada", but no element matches; AXTextField "Name" shows "Grace".'],
		]);
	});

	it("#given a sheet read into the tree #when a batch presses its button by id, waits for that button to go, then waits for an id the tree never listed #then the first wait passes once the sheet closes and the second fails", async () => {
		// given
		const source = `${FORM}
discard = El("AXButton", AXTitle="Discard", AXPosition=(420.0, 380.0), AXSize=(90.0, 24.0))
sheet = El("AXSheet", discard, AXPosition=(300.0, 300.0), AXSize=(400.0, 200.0))
discard.on_press = lambda: ax.later(2, lambda: window.children.remove(sheet))
window.children.append(sheet)
tree = run(test_daemon.handle_ui_tree(localhost))
button = next(line[1 : line.index("]")] for line in elements(tree) if "Discard" in line)
result = run(test_daemon.handle_batch({**localhost, "steps": [
	{"do": "ax_act", "id": button, "action": "press"},
	{"do": "wait_for", "id": button, "gone": True, "timeout_ms": 2000},
	{"do": "wait_for", "id": "e99", "timeout_ms": 500},
]}))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps([button, [[step["ok"], step.get("detail", step.get("error"))] for step in result["steps"]]]))
`);
		// then
		expect(result).toEqual([
			"e2",
			[
				[true, 'Pressed AXButton "Discard".'],
				[true, "e2 is gone"],
				[false, "ElementError: e99 is not in the latest accessibility tree; read the tree again."],
			],
		]);
	});

	it.each([
		{
			sheet: "a permission sheet",
			fixture: PERMISSION,
			button: "Next",
			dialog: `a sheet "${ASKS}" with the buttons "Don\u2019t Allow", "Allow"`,
			answers: ["Don\u2019t Allow"],
		},
		{
			sheet: "a save sheet",
			fixture: SAVE_SHEET,
			button: "Close",
			dialog: 'a sheet "Do you want to save the changes?" with the buttons "Save", "Don\u2019t Save", "Cancel"',
			answers: ["Save", "Don\u2019t Save", "Cancel"],
		},
	])(
		"#given a press that raises $sheet as the last step #when the batch runs #then every step passes and the result names the dialog left open and the buttons onDialog could answer it with, only the denying one of a permission request",
		async ({ fixture, button, dialog, answers }) => {
			// given
			const source = `${fixture}
result = run(test_daemon.handle_batch({**localhost, "steps": [{"do": "ax_act", "name": "${button}", "action": "press"}]}))
`;
			// when
			const result = await runPythonSnippet(`${source}
print(json.dumps([[step["ok"] for step in result["steps"]], result.get("dialog"), result.get("dialog_answers")]))
`);
			// then
			expect(result).toEqual([[true], dialog, answers]);
		},
	);

	it.each([
		{
			case: "onDialog Don't Allow and a first step that names nothing in it",
			rule: '"on_dialog": {"press": "Don\'t Allow"}, ',
			first: '{"do": "wait_for", "name": "Step 2", "timeout_ms": 500}',
			pressed: ["Don\u2019t Allow"],
			before: [`answered a sheet "${ASKS}" with "Don\u2019t Allow"`],
			ok: true,
		},
		{
			case: "no onDialog",
			rule: "",
			first: '{"do": "wait_for", "name": "Step 2", "timeout_ms": 500}',
			pressed: [],
			before: null,
			ok: false,
		},
		{
			case: "onDialog Don't Allow and a first step that presses Allow in it",
			rule: '"on_dialog": {"press": "Don\'t Allow"}, ',
			first: '{"do": "ax_act", "name": "Allow", "role": "button", "action": "press"}',
			pressed: ["Allow"],
			before: null,
			ok: true,
		},
	])(
		"#given a permission sheet already open when a batch starts with $case #when the batch runs #then onDialog answers it before the first step only when that step names nothing in it",
		async ({ rule, first, pressed, before, ok }) => {
			// given
			const source = `${PERMISSION}
next_button.on_press()
run(test_daemon.handle_ui_tree(localhost))
result = run(test_daemon.handle_batch({**localhost, ${rule}"steps": [${first}]}))
`;
			// when
			const result = await runPythonSnippet(`${source}
entry = result["steps"][0]
print(json.dumps({"pressed": [event[1] for event in events if event[0] == "perform"], "before": entry.get("before"), "ok": entry["ok"]}))
`);
			// then
			expect(result).toEqual({ pressed, before, ok });
		},
	);
});

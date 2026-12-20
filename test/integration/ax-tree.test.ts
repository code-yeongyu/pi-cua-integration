import { spawn } from "node:child_process";
import { once } from "node:events";

import { describe, expect, it } from "vitest";

import { AX_FAKES, FORM, TASKS } from "./ax-fakes.js";
import { daemonPath, pythonExecutable, runPythonSnippet } from "./python-snippet.js";

/**
 * BenchLab with a web page that WebKit fills in only once its window is active: until the second read after BenchLab
 * comes to the front, the page is an empty group.
 */
const NORTHWIND = `${AX_FAKES}
page = El("AXGroup", AXDescription="Northwind Weekly page", AXPosition=(100.0, 100.0), AXSize=(600.0, 400.0))
status = El("AXStaticText", AXValue="Status", AXPosition=(100.0, 520.0), AXSize=(60.0, 20.0))
window = El("AXWindow", page, status, AXTitle="BenchLab", AXPosition=(0.0, 0.0), AXSize=(800.0, 600.0))
email = El("AXTextField", AXDescription="Email address", AXValue="", AXPosition=(200.0, 200.0), AXSize=(200.0, 22.0))
ax = FakeAx(window)
activate = ax.activate

def fill_in():
	email.attributes["AXParent"] = page
	page.children.append(email)

def activate_and_fill(pid, frame):
	activate(pid, frame)
	ax.later(2, fill_in)

ax.activate = activate_and_fill
test_daemon = host_daemon(ax)
`;
const EMPTY_PAGE = [
	'[e1] AXGroup "Northwind Weekly page" @200,150 300x200',
	'[e2] AXStaticText "Status" @65,265 30x10',
];

describe("accessibility tree snapshots", () => {
	it("#given a window of few elements, one with an empty named group and one of many elements #when their trees are read #then only the first two answer as sparse", async () => {
		// given
		const source = `${AX_FAKES}
def texts(count):
	return [El("AXStaticText", AXValue=f"Row {n}", AXPosition=(10.0, 20.0 + 20.0 * n), AXSize=(100.0, 16.0)) for n in range(count)]

def window(*children):
	return El("AXWindow", *children, AXTitle="BenchLab", AXPosition=(0.0, 0.0), AXSize=(800.0, 600.0))

def sparse(read):
	return run(host_daemon(FakeAx(read)).handle_ui_tree({"target_kind": "localhost"}))["sparse"]

icons = El("AXGroup", AXDescription="Shipping icons", AXPosition=(20.0, 300.0), AXSize=(400.0, 100.0))
`;
		// when
		const result = await runPythonSnippet(`${source}
print(json.dumps([sparse(window(*texts(3))), sparse(window(*texts(10), icons)), sparse(window(*texts(12)))]))
`);
		// then
		expect(result).toEqual([true, true, false]);
	});

	it.each([
		{
			condition: "another app in front",
			front: 7,
			background: false,
			activated: [["activate", 42, null]],
			note: "Brought BenchLab to the front first.",
			lines: [
				'[e1] AXGroup "Northwind Weekly page" @200,150 300x200',
				'[e3] AXTextField "Email address" ="" @150,105 100x11 [set_value]',
				'[e2] AXStaticText "Status" @65,265 30x10',
			],
			waited: 0.25,
		},
		{
			condition: "another app in front and background",
			front: 7,
			background: true,
			activated: [],
			note: null,
			lines: EMPTY_PAGE,
			waited: 0,
		},
		{
			condition: "BenchLab already in front",
			front: 42,
			background: false,
			activated: [],
			note: null,
			lines: EMPTY_PAGE,
			waited: 0,
		},
	])(
		"#given $condition and a page that fills in once BenchLab is active #when BenchLab's tree is read #then BenchLab comes to the front first only when needed, and only then a sparse first read is read again",
		async ({ front, background, activated, note, lines, waited }) => {
			// given
			const source = `${NORTHWIND}
ax.front = ${front}
result = run(test_daemon.handle_ui_tree({"target_kind": "localhost", "app": "BenchLab", "background": ${background ? "True" : "False"}}))
`;
			// when
			const result = await runPythonSnippet(`${source}
print(json.dumps({"events": events, "note": result.get("front"), "lines": elements(result), "waited": test_daemon._clock.t}))
`);
			// then
			expect(result).toEqual({ events: activated, note, lines, waited });
		},
	);

	it("#given a form whose field has the focus #when the tree is read #then each control is one line with its id, name, value, pixel centre and size, actions and state", async () => {
		// given
		const source = `${FORM}
print(json.dumps(elements(run(test_daemon.handle_ui_tree(localhost)))))
`;
		// when
		const lines = await runPythonSnippet(source);
		// then
		expect(lines).toEqual([
			'[e1] AXStaticText "Name" @65,105 30x10',
			'[e2] AXTextField "Name" ="Ada" @140,105 100x11 [set_value] focused',
			'[e3] AXCheckBox "Remember me" =on @80,125 60x10 [press]',
			'[e4] AXPopUpButton "Priority" ="Low" @85,146 70x12 [press,show_menu]',
			'[e5] AXImage "Info" @204,124 8x8 help="Code: 4F7K"',
			'[e6] AXButton "Apply" @170,166 40x12 [press] disabled',
		]);
	});

	it("#given a tree already read #when it is read again since that revision, unchanged and then changed #then the revision holds until something changes and only the changed lines come back, with ids kept", async () => {
		// given
		const source = `${FORM}
first = run(test_daemon.handle_ui_tree(localhost))
again = run(test_daemon.handle_ui_tree({**localhost, "since": first["revision"]}))
field.attributes["AXValue"] = "Bob"
group.children.remove(remember)
group.children.append(El("AXButton", AXTitle="OK", AXPosition=(400.0, 320.0), AXSize=(80.0, 24.0)))
`;
		// when
		const result = await runPythonSnippet(`${source}
changed = run(test_daemon.handle_ui_tree({**localhost, "since": first["revision"]}))
print(json.dumps({
	"revisions": [first["revision"], again["revision"], changed["revision"]],
	"again": elements(again),
	"changed": elements(changed),
}))
`);
		// then
		expect(result).toEqual({
			revisions: [1, 1, 2],
			again: [],
			changed: [
				'~ [e2] AXTextField "Name" ="Bob" @140,105 100x11 [set_value] focused',
				'+ [e7] AXButton "OK" @220,166 40x12 [press]',
				'- [e3] AXCheckBox "Remember me" =on @80,125 60x10 [press]',
			],
		});
	});

	it("#given a query #when the tree is read #then only the elements whose role, name, value or tooltip contain it are listed", async () => {
		// given
		const source = `${FORM}
by_name = elements(run(test_daemon.handle_ui_tree({**localhost, "query": "apply"})))
by_tooltip = elements(run(test_daemon.handle_ui_tree({**localhost, "query": "4f7k"})))
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps([by_name, by_tooltip]))\n`);
		// then
		expect(result).toEqual([
			['[e6] AXButton "Apply" @170,166 40x12 [press] disabled'],
			['[e5] AXImage "Info" @204,124 8x8 help="Code: 4F7K"'],
		]);
	});

	it("#given a message longer than a tree line shows #when the tree is read whole and then by a query on one word of it #then the whole tree clips it and says how to read it, and the query shows it whole", async () => {
		// given
		const source = `${AX_FAKES}
body = "Revision 4 replaces revision 3. " + "Move the Harbor session to Thursday at 14:00 and keep the rest. " * 3 + "Signed, Ops."
note = El("AXStaticText", AXValue=body, AXPosition=(100.0, 100.0), AXSize=(400.0, 80.0))
test_daemon = host_daemon(FakeAx(El("AXWindow", note, AXTitle="Notes")))
plain = run(test_daemon.handle_ui_tree({"target_kind": "localhost"}))["text"]
queried = run(test_daemon.handle_ui_tree({"target_kind": "localhost", "query": "harbor"}))["text"]
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps({"plain_whole": body in plain, "plain_clipped": '..."' in plain, "plain_hint": "pass query with a word from it" in plain, "queried_whole": json.dumps(body) in queried, "queried_hint": "pass query with a word from it" in queried}))\n`,
		);
		// then
		expect(result).toEqual({
			plain_whole: false,
			plain_clipped: true,
			plain_hint: true,
			queried_whole: true,
			queried_hint: false,
		});
	});

	it("#given icons in nested groups and unlabelled window buttons #when the tree is read #then icons with a description or tooltip are listed, a bare icon is not, and the buttons are named by their subrole", async () => {
		// given
		const source = `${AX_FAKES}
truck = El("AXImage", AXDescription="Truck", AXPosition=(100.0, 100.0), AXSize=(32.0, 32.0))
cube = El("AXImage", AXHelp="Reference code HG-8941", AXPosition=(140.0, 100.0), AXSize=(32.0, 32.0))
bare = El("AXImage", AXRoleDescription="image", AXPosition=(180.0, 100.0), AXSize=(32.0, 32.0))
icons = El("AXGroup", El("AXGroup", truck, cube, bare), AXDescription="Shipping icons", AXPosition=(90.0, 90.0), AXSize=(140.0, 52.0))
close = El("AXButton", AXSubrole="AXCloseButton", AXRoleDescription="close button", AXPosition=(20.0, 20.0), AXSize=(16.0, 16.0))
test_daemon = host_daemon(FakeAx(El("AXWindow", close, icons, AXTitle="BenchLab")))
`;
		// when
		const lines = await runPythonSnippet(
			`${source}print(json.dumps(elements(run(test_daemon.handle_ui_tree({"target_kind": "localhost"})))))\n`,
		);
		// then
		expect(lines).toEqual([
			'[e1] AXButton "close button" @14,14 8x8 [press]',
			'[e2] AXGroup "Shipping icons" @80,58 70x26',
			'[e3] AXImage "Truck" @58,58 16x16',
			'[e4] AXImage @78,58 16x16 help="Reference code HG-8941"',
		]);
	});

	it("#given a sheet attached to the window #when the tree is read #then the sheet is listed under a Sheet header instead of the window behind it", async () => {
		// given
		const source = `${FORM}
save = El("AXButton", AXTitle="Save", AXPosition=(420.0, 380.0), AXSize=(90.0, 24.0))
window.children.append(El("AXSheet", save, AXDescription="alert", AXPosition=(300.0, 300.0), AXSize=(400.0, 200.0)))
`;
		// when
		const result = await runPythonSnippet(`${source}
tree = run(test_daemon.handle_ui_tree(localhost))
print(json.dumps([tree["text"].split(" (pid")[0], elements(tree)]))
`);
		// then
		expect(result).toEqual([
			"Sheet of BenchLab",
			['[e1] AXSheet "alert" @250,200 200x100', '[e2] AXButton "Save" @232,196 45x12 [press]'],
		]);
	});

	it("#given a window larger than the element limit #when the tree is read with maxNodes 3 #then the walk stops after three elements", async () => {
		// given
		const source = `${AX_FAKES}
texts = [El("AXStaticText", AXValue=f"Row {row}", AXPosition=(0.0, 20.0 * row), AXSize=(80.0, 20.0)) for row in range(5)]
test_daemon = host_daemon(FakeAx(El("AXWindow", *texts, AXTitle="List")))
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps(elements(run(test_daemon.handle_ui_tree({"target_kind": "localhost", "max_nodes": 3})))))\n`,
		);
		// then
		expect(result).toEqual(['[e1] AXStaticText "Row 0" @20,5 40x10', '[e2] AXStaticText "Row 1" @20,15 40x10']);
	});

	it("#given a focused table of five rows #when the tree is read #then each row is one line with its place, its cell's text, its centre and a select action, and the cell texts are not repeated", async () => {
		// given
		const source = `${TASKS}
print(json.dumps(elements(run(test_daemon.handle_ui_tree(localhost)))))
`;
		// when
		const lines = await runPythonSnippet(source);
		// then
		expect(lines).toEqual([
			'[e1] AXTable "Task list" @130,145 200x90 focused',
			'[e2] AXRow #1 "Send invites" @130,109 200x18 [select]',
			'[e3] AXRow #2 "Print slides" @130,127 200x18 [select]',
			'[e4] AXRow #3 "Update roster" @130,145 200x18 [select]',
			'[e5] AXRow #4 "Order lunch" @130,163 200x18 [select]',
			'[e6] AXRow #5 "Test projector" @130,181 200x18 [select]',
			'[e7] AXButton "Done" @55,207 50x15 [press]',
			'[e8] AXStaticText "Status" @140,207 100x10',
		]);
	});

	it("#given a crowded window whose focused table shows three of its five rows #when the tree is read within 6 elements #then the table and its rows on screen are read before the rest and the rows scrolled away are not", async () => {
		// given
		const source = `${TASKS}
crowd = El("AXGroup", *[El("AXButton", AXTitle=f"Tool {n}", AXPosition=(600.0, 20.0 * n), AXSize=(40.0, 16.0)) for n in range(40)])
tasks = FakeList(["Send invites", "Print slides", "Update roster", "Order lunch", "Test projector"], shown=3)
scroll = El("AXScrollArea", tasks.table, AXPosition=(60.0, 200.0), AXSize=(420.0, 108.0))
test_daemon = host_daemon(FakeAx(El("AXWindow", crowd, scroll, AXTitle="BenchLab"), focus=tasks.table))
result = run(test_daemon.handle_ui_tree({**localhost, "max_nodes": 6}))
`;
		// when
		const result = await runPythonSnippet(
			`${source}print(json.dumps([elements(result), "6-element limit" in result["text"]]))\n`,
		);
		// then
		expect(result).toEqual([
			[
				'[e1] AXTable "Task list" @130,145 200x90 focused',
				'[e2] AXRow #1 "Send invites" @130,109 200x18 [select]',
				'[e3] AXRow #2 "Print slides" @130,127 200x18 [select]',
				'[e4] AXRow #3 "Update roster" @130,145 200x18 [select]',
			],
			true,
		]);
	});

	it.each([
		{
			case: "names one app with a window",
			prompt: "BenchLab is already open on your Mac.",
			app: "BenchLab",
			front: true,
		},
		{ case: "names no app", prompt: "Reorder the list, then press Done.", app: null, front: false },
		{ case: "names two apps", prompt: "Copy the list from Finder into BenchLab.", app: null, front: false },
		{ case: "names an app in lower case only", prompt: "Fill in the benchlab form.", app: null, front: false },
		{ case: "names an app inside a longer word", prompt: "Open BenchLabs.", app: null, front: false },
	])(
		"#given another app in front and a prompt that $case #when the tree is read for that prompt #then only an app it names once as a word is read, brought to the front and acted in next",
		async ({ prompt, app, front }) => {
			// given
			const source = `${FORM}
ax.front = 7
ax.apps_with_windows = {"Finder": 7, "BenchLab": 42, "BenchSentinel": 9}
result = run(test_daemon.handle_ui_tree({**localhost, "named_in": ${JSON.stringify(prompt)}}))
`;
			// when
			const result = await runPythonSnippet(
				`${source}print(json.dumps({"app": test_daemon._ax.app, "front": "front" in result, "activated": events}))\n`,
			);
			// then
			expect(result).toEqual({ app, front, activated: front ? [["activate", 42, null]] : [] });
		},
	);

	it.each([
		{ target: "the host", params: "localhost", loads: ["load"] },
		{ target: "a sandbox", params: '{"target_kind": "sandbox", "target_name": "vm"}', loads: [] },
	])(
		"#given $target #when the daemon warms it #then only the host's accessibility is loaded, and no tree is read",
		async ({ params, loads }) => {
			// given
			const source = `${FORM}
loads = []
def load():
	loads.append("load")
	return ax
test_daemon._ax = daemon.ax_session.AxSession(load)
warmed = run(test_daemon.handle_warm(${params}))
`;
			// when
			const result = await runPythonSnippet(
				`${source}print(json.dumps({"warmed": warmed, "loads": loads, "revision": test_daemon._ax.revision}))\n`,
			);
			// then
			expect(result).toEqual({ warmed: { ok: true }, loads, revision: null });
		},
	);

	it("#given a sandbox target or a host other than macOS #when the tree is asked for #then accessibility is reported unavailable", async () => {
		// given
		const source = `${FORM}
import sys
sandbox = run(test_daemon.handle_ui_tree({"target_kind": "sandbox", "target_name": "vm"}))
sys.platform = "linux"
try:
	daemon.ax_api.load()
	elsewhere = "loaded"
except daemon.ax_api.AxUnavailableError as error:
	elsewhere = type(error).__name__
`;
		// when
		const result = await runPythonSnippet(`${source}print(json.dumps([sandbox["raised"], elsewhere]))\n`);
		// then
		expect(result).toEqual(["AxUnavailableError", "AxUnavailableError"]);
	});

	it("#given the daemon process #when a tree is asked for on a sandbox #then the JSON-RPC error carries the not-supported code", async () => {
		// given
		const child = spawn(pythonExecutable, [daemonPath], { stdio: ["pipe", "pipe", "pipe"] });
		let stdout = "";
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			stdout += chunk;
		});
		const closed = once(child, "close");
		// when
		child.stdin.end('{"id":1,"method":"ui_tree","params":{"target_kind":"sandbox","target_name":"vm"}}\n');
		await closed;
		// then
		const responses = stdout
			.split("\n")
			.filter((line) => line.includes('"id":1'))
			.map((line): unknown => JSON.parse(line));
		expect(responses).toEqual([{ id: 1, error: { code: -32004, message: expect.any(String) } }]);
	});
});

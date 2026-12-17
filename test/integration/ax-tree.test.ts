import { spawn } from "node:child_process";
import { once } from "node:events";

import { describe, expect, it } from "vitest";

import { AX_FAKES, FORM } from "./ax-fakes.js";
import { daemonPath, pythonExecutable, runPythonSnippet } from "./python-snippet.js";

describe("accessibility tree snapshots", () => {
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

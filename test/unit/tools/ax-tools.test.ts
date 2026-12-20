import { describe, expect, it } from "vitest";

import { CuaActionSkippedError, CuaScriptError } from "../../../src/cua/errors.js";
import { ActionGuard } from "../../../src/tools/action-guard.js";
import { parseScript } from "../../../src/tools/batch-script.js";
import { fakeDaemon, localhostTools, run } from "./localhost-tools.js";

const TREE = {
	text: 'Window "Settings" of BenchLab (pid 42), revision 2: 7 elements; 1 changed',
	revision: 2,
	sparse: false,
};

function textOf(result: { readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }> }) {
	return result.content
		.flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
		.join("\n");
}

describe("cua_ui_tree", () => {
	it("#given every option #when the tree is asked for #then the daemon gets them in its wire shape and the tree text is the result", async () => {
		// given
		const { daemon, calls } = fakeDaemon(() => TREE);
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		const result = await run(tools, "cua_ui_tree", { app: "BenchLab", query: "ok", since: 3, maxNodes: 500 });
		// then
		expect(calls).toEqual([
			{
				method: "ui_tree",
				params: {
					target_kind: "localhost",
					background: true,
					app: "BenchLab",
					query: "ok",
					since: 3,
					max_nodes: 500,
				},
			},
		]);
		expect(result.content).toEqual([{ type: "text", text: TREE.text }]);
	});

	it("#given the daemon brought the app to the front before reading #when the tree is asked for #then the result says so above the tree", async () => {
		// given
		const front = "Brought BenchLab to the front first.";
		const { daemon } = fakeDaemon(() => ({ ...TREE, front }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		const result = await run(tools, "cua_ui_tree", { app: "BenchLab" });
		// then
		expect(result.content).toEqual([{ type: "text", text: `${front}\n${TREE.text}` }]);
	});
});

describe("cua_batch", () => {
	it("#given a script with option lines #when the batch runs #then its steps and options reach the daemon in the wire shape of JSON steps", async () => {
		// given
		const { daemon, calls } = fakeDaemon(() => ({ steps: [] }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		await run(tools, "cua_batch", {
			script: "app BenchLab; set e6 9; pick e8 Medium; press e2; expect e3 = Ada; ondialog Save; shot",
		});
		// then
		expect(calls).toEqual([
			{
				method: "batch",
				params: {
					target_kind: "localhost",
					background: true,
					app: "BenchLab",
					screenshot: true,
					on_dialog: { press: ["Save"] },
					steps: [
						{ do: "ax_act", id: "e6", action: "set_value", value: "9" },
						{ do: "ax_act", id: "e8", action: "set_value", value: "Medium" },
						{ do: "ax_act", id: "e2", action: "press" },
						{ do: "expect", id: "e3", value: "Ada" },
					],
				},
				timeoutMs: 60_000,
			},
		]);
	});

	it.each([
		{ case: "a script that does not parse", params: { script: "press e1; press Done" } },
		{ case: "both script and steps", params: { script: "press e1", steps: [{ do: "ax_act", id: "e1" }] } },
		{ case: "neither script nor steps", params: {} },
		{ case: "app both as a parameter and in the script", params: { script: "app A; press e1", app: "B" } },
	])(
		"#given $case #when the batch is sent #then nothing reaches the daemon and the message's next action is skipped",
		async ({ params }) => {
			// given
			const { daemon, calls } = fakeDaemon(() => ({ ok: true }));
			const tools = localhostTools(daemon, new ActionGuard());
			// when
			const batch = run(tools, "cua_batch", params);
			await expect(batch).rejects.toThrow(CuaScriptError);
			const typing = run(tools, "cua_type", { text: "secret" });
			// then
			await expect(typing).rejects.toThrow(CuaActionSkippedError);
			expect(calls).toEqual([]);
		},
	);

	it("#given the same app as a parameter and in the script #when the batch is sent #then it runs in that app", async () => {
		// given
		const { daemon, calls } = fakeDaemon(() => ({ steps: [] }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		await run(tools, "cua_batch", { script: "app Mail; press e1", app: "Mail" });
		// then
		expect(calls[0]?.params["app"]).toBe("Mail");
	});

	it("#given an id and the app whose tree listed it #when one accessibility action is sent #then the daemon acts in that app", async () => {
		// given
		const { daemon, calls } = fakeDaemon(() => ({ steps: [{ ok: true, detail: "Pressed." }] }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		await run(tools, "cua_ax_act", { id: "e86", app: "Calendar" });
		// then
		expect(calls[0]?.params["app"]).toBe("Calendar");
	});

	it("#given a shot line in the script and the screenshot parameter left false #when the batch is sent #then it runs and asks for the screenshot", async () => {
		// given
		const { daemon, calls } = fakeDaemon(() => ({ steps: [] }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		await run(tools, "cua_batch", { script: "press e1; shot", screenshot: false });
		// then
		expect(calls[0]?.params["screenshot"]).toBe(true);
	});

	it("#given JSON ax_act steps with short or no action names #when the batch runs #then the daemon gets each action by its full name", async () => {
		// given
		const { daemon, calls } = fakeDaemon(() => ({ steps: [] }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		await run(tools, "cua_batch", {
			steps: [
				{ do: "ax_act", id: "e1", action: "pick", value: "High" },
				{ do: "ax_act", id: "e2", action: "menu" },
				{ do: "ax_act", id: "e3", value: "Ada" },
				{ do: "ax_act", id: "e4" },
			],
		});
		// then
		expect(calls[0]?.params["steps"]).toEqual([
			{ do: "ax_act", id: "e1", action: "set_value", value: "High" },
			{ do: "ax_act", id: "e2", action: "show_menu" },
			{ do: "ax_act", id: "e3", action: "set_value", value: "Ada" },
			{ do: "ax_act", id: "e4", action: "press" },
		]);
	});

	it.each([
		{
			case: "every step passes",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: true, ms: 3 },
			],
			end: {},
			ends: true,
		},
		{
			case: "a sign-up that changed 2% of the window",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: true, ms: 3 },
			],
			end: { window_change: 0.021 },
			ends: true,
		},
		{
			case: "a cookie banner that came up with buttons no step names",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: true, ms: 3 },
			],
			end: { window_change: 0.658, new_buttons: ["Accept all", "Reject non-essential", "Manage choices"] },
			ends: false,
		},
		{
			case: "a button no step names and a small change",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: true, ms: 3 },
			],
			end: { window_change: 0.05, new_buttons: ["Undo"] },
			ends: false,
		},
		{
			case: "35% of the window changed",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: true, ms: 3 },
			],
			end: { window_change: 0.35 },
			ends: false,
		},
		{
			case: "its check misses",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: false, ms: 3, error: 'Expected "Status" ="Done", but no element matches.' },
			],
			end: {},
			ends: false,
		},
		{
			case: "a dialog is left open",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: true, ms: 3 },
			],
			end: { dialog: 'a sheet "Save changes?" with the buttons "Save", "Cancel"' },
			ends: false,
		},
	])(
		"#given a script ending in done and $case #when the batch runs #then the run ends with its answer only when everything passed and the end does not look like another step",
		async ({ steps, end, ends }) => {
			// given
			const { daemon } = fakeDaemon(() => ({ steps, tree: TREE, ...end }));
			const tools = localhostTools(daemon, new ActionGuard());
			// when
			const result = await run(tools, "cua_batch", {
				script: 'press e2; expect "Status" = Done; done Saved the plan',
			});
			// then
			expect(result.terminate === true).toBe(ends);
			expect(textOf(result).startsWith("Saved the plan\n")).toBe(ends);
		},
	);

	it("#given one step of every kind #when the batch runs #then each reaches the daemon in its wire shape and the call may last as long as its waits and reorders", async () => {
		// given
		const { daemon, calls } = fakeDaemon(() => ({ steps: [] }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		await run(tools, "cua_batch", {
			steps: [
				{ do: "click", x: 1, y: 2, modifiers: ["cmd"] },
				{ do: "move", x: 3, y: 4 },
				{ do: "drag", from: { x: 5, y: 6 }, to: { x: 7, y: 8 } },
				{ do: "type", text: "Ada" },
				{ do: "key", keys: ["Tab", "Return"] },
				{ do: "scroll", x: 9, y: 10, dy: -3 },
				{ do: "ax_act", name: "OK", role: "AXButton", action: "press" },
				{ do: "ax_act", id: "e9", action: "select" },
				{ do: "reorder", id: "e1", order: ["Print slides", "Send invites"] },
				{ do: "wait_for", name: "Saved", timeoutMs: 2000 },
				{ do: "wait_for", screenChange: true },
				{ do: "expect", name: "Error", gone: true },
			],
			app: "BenchLab",
		});
		// then
		expect(calls).toEqual([
			{
				method: "batch",
				params: {
					target_kind: "localhost",
					background: true,
					app: "BenchLab",
					steps: [
						{ do: "click", x: 1, y: 2, button: "left", clicks: 1, modifiers: ["cmd"] },
						{ do: "move", x: 3, y: 4 },
						{ do: "drag", from_x: 5, from_y: 6, to_x: 7, to_y: 8 },
						{ do: "type", text: "Ada" },
						{ do: "key", keys: ["Tab", "Return"] },
						{ do: "scroll", x: 9, y: 10, scroll_x: 0, scroll_y: -3 },
						{ do: "ax_act", name: "OK", role: "AXButton", action: "press" },
						{ do: "ax_act", id: "e9", action: "select" },
						{ do: "reorder", id: "e1", order: ["Print slides", "Send invites"] },
						{ do: "wait_for", name: "Saved", timeout_ms: 2000 },
						{ do: "wait_for", screen_change: true },
						{ do: "expect", name: "Error", gone: true },
					],
				},
				timeoutMs: 73_000,
			},
		]);
	});

	it("#given a batch whose second step fails #when it runs #then the result keeps the reason and the tree, and the next action in the message is skipped", async () => {
		// given
		const { daemon, calls } = fakeDaemon((call) =>
			call.method === "batch"
				? {
						steps: [
							{ ok: true, ms: 12 },
							{ ok: false, ms: 3000, error: "AXSheet did not appear within 3000 ms." },
						],
						tree: TREE,
					}
				: { ok: true },
		);
		const tools = localhostTools(daemon, new ActionGuard());
		const steps = [
			{ do: "ax_act", id: "e3", action: "press" },
			{ do: "wait_for", role: "AXSheet" },
			{ do: "ax_act", name: "Discard", action: "press" },
		];
		// when
		const result = await run(tools, "cua_batch", { steps });
		const typing = run(tools, "cua_type", { text: "secret" });
		// then
		expect(result.content).toEqual([
			{
				type: "text",
				text: expect.stringContaining("AXSheet did not appear within 3000 ms."),
			},
		]);
		expect(result.content).toEqual([{ type: "text", text: expect.stringContaining(TREE.text) }]);
		await expect(typing).rejects.toThrow(/cua_batch failed earlier in this message/);
		expect(calls.map((call) => call.method)).toEqual(["batch"]);
	});

	it("#given onDialog and a first step before which a dialog was answered, which brought its app to the front and answered another #when the batch runs #then the rule reaches the daemon as a list and the step's line says all three in order", async () => {
		// given
		const step = {
			ok: true,
			ms: 70,
			detail: 'Pressed AXButton "Next".',
			front: "Brought BenchLab to the front first.",
			before: ['answered a sheet "Allow Contacts?" with "Don\'t Allow"'],
			answered: ['answered a sheet "Allow Photos?" with "Don\'t Allow"'],
		};
		const { daemon, calls } = fakeDaemon(() => ({ steps: [step], tree: TREE }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		const result = await run(tools, "cua_batch", {
			steps: [{ do: "ax_act", name: "Next", action: "press" }],
			onDialog: { press: "Don't Allow" },
		});
		// then
		expect(calls[0]?.params["on_dialog"]).toEqual({ press: ["Don't Allow"] });
		expect(result.content).toEqual([
			{
				type: "text",
				text: expect.stringContaining(
					'1. First answered a sheet "Allow Contacts?" with "Don\'t Allow". Pressed AXButton "Next". Brought BenchLab to the front first. Then answered a sheet "Allow Photos?" with "Don\'t Allow".',
				),
			},
		]);
	});

	it.each([
		{ dialog: "a permission request", answers: ["Don\u2019t Allow"], lines: [["Don't Allow"]] },
		{
			dialog: "a question with three buttons",
			answers: ["Save", "Don\u2019t Save", "Cancel"],
			lines: [["Save"], ["Don't Save"], ["Cancel"]],
		},
		{ dialog: "a button whose name has a comma", answers: ["Yes, delete"], lines: [["Yes, delete"]] },
	])(
		"#given a batch stopped by $dialog #when its result is read #then its first line names each ondialog line that answers it, as a script reads that line",
		async ({ answers, lines }) => {
			// given
			const steps = [
				{ ok: true, ms: 4, detail: 'Pressed AXButton "Next".' },
				{ ok: false, ms: 0, error: "Not run: a sheet came up after step 1; answer it first in the next batch." },
			];
			const { daemon } = fakeDaemon(() => ({ steps, tree: TREE, dialog: "a sheet", dialog_answers: answers }));
			const tools = localhostTools(daemon, new ActionGuard());
			// when
			const result = await run(tools, "cua_batch", { script: "press e1; wait e2" });
			// then
			const first = textOf(result).split("\n")[0] ?? "";
			const named = [...first.matchAll(/`([^`]+)`/g)].map(
				(line) => parseScript(`${line[1]}; press e1`).onDialog?.press,
			);
			expect(named).toEqual(lines);
		},
	);

	it("#given a batch that answers with a settled screenshot #when it runs #then the image leads the result", async () => {
		// given
		const screenshot = { data_b64: "/9j/END", mime: "image/jpeg", width: 1280, height: 831, settle: "settled" };
		const { daemon } = fakeDaemon(() => ({
			steps: [{ ok: true, ms: 4 }],
			screenshot: { ...screenshot, settle_ms: 160 },
		}));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		const result = await run(tools, "cua_batch", { steps: [{ do: "key", keys: "Return" }] });
		// then
		expect(result.content[0]).toEqual({ type: "image", data: "/9j/END", mimeType: "image/jpeg" });
	});

	it("#given a batch that ends the run with done DONE and a screenshot #when it runs #then its text leads the result and starts with the final word", async () => {
		// given
		const screenshot = { data_b64: "/9j/END", mime: "image/jpeg", width: 1280, height: 831, settle: "settled" };
		const { daemon } = fakeDaemon(() => ({
			steps: [{ ok: true, ms: 4 }],
			screenshot: { ...screenshot, settle_ms: 160 },
		}));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		const result = await run(tools, "cua_batch", { script: "key Return; shot; done DONE" });
		// then
		expect(result.terminate).toBe(true);
		expect(result.content.map((part) => part.type)).toEqual(["text", "image"]);
		expect(textOf(result).split("\n")[0]).toBe("DONE");
	});
});

describe("cua_ax_act", () => {
	it.each([
		{ params: { id: "e4", value: "High" }, step: { do: "ax_act", id: "e4", action: "set_value", value: "High" } },
		{ params: { id: "e5", action: "menu" }, step: { do: "ax_act", id: "e5", action: "show_menu" } },
		{ params: { id: "e2" }, step: { do: "ax_act", id: "e2", action: "press" } },
	])("#given $params #when the action runs #then the daemon gets it by its full name", async ({ params, step }) => {
		// given
		const { daemon, calls } = fakeDaemon(() => ({ steps: [{ ok: true, ms: 4 }], tree: TREE }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		await run(tools, "cua_ax_act", params);
		// then
		expect(calls[0]?.params["steps"]).toEqual([step]);
	});

	it("#given done #when the action passes #then the run ends with its answer", async () => {
		// given
		const detail = 'Pressed AXButton "Submit".';
		const { daemon } = fakeDaemon(() => ({ steps: [{ ok: true, ms: 4, detail }], tree: TREE }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		const result = await run(tools, "cua_ax_act", { id: "e9", done: "Submitted" });
		// then
		expect(result.terminate).toBe(true);
		expect(textOf(result).startsWith("Submitted\n")).toBe(true);
	});

	it("#given an action on a listed element #when it runs #then it is a one-step batch without a screenshot and the result is the action's detail and the tree's changes", async () => {
		// given
		const detail = 'Picked "High" in AXPopUpButton "Priority".';
		const { daemon, calls } = fakeDaemon(() => ({ steps: [{ ok: true, ms: 40, detail }], tree: TREE }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		const result = await run(tools, "cua_ax_act", { id: "e4", action: "set_value", value: "High" });
		// then
		expect(calls).toEqual([
			{
				method: "batch",
				params: {
					target_kind: "localhost",
					background: true,
					steps: [{ do: "ax_act", id: "e4", action: "set_value", value: "High" }],
					screenshot: false,
				},
				timeoutMs: 60_000,
			},
		]);
		expect(result.content).toEqual([{ type: "text", text: `${detail}\n${TREE.text}` }]);
	});

	it("#given an element that changed since the tree #when the action runs #then the tool fails with the reason and the next action in the message is skipped", async () => {
		// given
		const reason = 'ElementError: e6 was AXButton "Apply" but is now AXButton "Delete"; read the tree again.';
		const { daemon, calls } = fakeDaemon((call) =>
			call.method === "batch" ? { steps: [{ ok: false, ms: 3, error: reason }], tree: TREE } : { ok: true },
		);
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		const acting = run(tools, "cua_ax_act", { id: "e6", action: "press" });
		await expect(acting).rejects.toThrow(reason);
		const clicking = run(tools, "cua_click", { x: 1, y: 2 });
		// then
		await expect(clicking).rejects.toThrow(/cua_ax_act failed earlier in this message/);
		expect(calls.map((call) => call.method)).toEqual(["batch"]);
	});
});

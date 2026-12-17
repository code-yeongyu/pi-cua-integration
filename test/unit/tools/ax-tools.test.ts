import { describe, expect, it } from "vitest";

import { ActionGuard } from "../../../src/tools/action-guard.js";
import { fakeDaemon, localhostTools, run } from "./localhost-tools.js";

const TREE = { text: 'Window "Settings" of BenchLab (pid 42), revision 2: 7 elements; 1 changed', revision: 2 };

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
				params: { target_kind: "localhost", app: "BenchLab", query: "ok", since: 3, max_nodes: 500 },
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

	it("#given onDialog and a step that brought its app to the front and answered a dialog #when the batch runs #then the rule reaches the daemon as a list and the step's line says both", async () => {
		// given
		const step = {
			ok: true,
			ms: 70,
			detail: 'Pressed AXButton "Next".',
			front: "Brought BenchLab to the front first.",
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
					'1. press element "Next": ok (70 ms) - Pressed AXButton "Next". Brought BenchLab to the front first. Then answered a sheet "Allow Photos?" with "Don\'t Allow".',
				),
			},
		]);
	});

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
});

describe("cua_ax_act", () => {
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
		const reason = 'ElementError: e6 was AXButton "Apply" but is now AXButton "Delete"; call cua_ui_tree again.';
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

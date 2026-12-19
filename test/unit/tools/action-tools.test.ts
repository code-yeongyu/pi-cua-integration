import { describe, expect, it } from "vitest";

import { normalizeConfig } from "../../../src/config/normalize.js";
import { ActionGuard } from "../../../src/tools/action-guard.js";
import { type DaemonCall, fakeDaemon, localhostTools, run } from "./localhost-tools.js";

function failing(method: string, message: string): (call: DaemonCall) => unknown {
	return (call) => {
		if (call.method === method) {
			throw new Error(message);
		}
		return { ok: true };
	};
}

function answeringWithScreenshots(call: DaemonCall): unknown {
	if (call.params["screenshot"] !== true) {
		return { ok: true };
	}
	return {
		ok: true,
		screenshot: {
			data_b64: "/9j/SETTLED",
			mime: "image/jpeg",
			width: 1280,
			height: 831,
			settle: "settled",
			settle_ms: 163,
		},
	};
}

describe("cua action screenshots", () => {
	it("#given a click without the screenshot flag #when it runs #then the result carries the settled screenshot and its settle time", async () => {
		// given
		const tools = localhostTools(fakeDaemon(answeringWithScreenshots).daemon, new ActionGuard());
		// when
		const result = await run(tools, "cua_click", { x: 10, y: 20 });
		// then
		expect(result.content[0]).toEqual({ type: "image", data: "/9j/SETTLED", mimeType: "image/jpeg" });
		expect(result.content[1]).toEqual({ type: "text", text: expect.stringContaining("163 ms") });
	});

	it("#given screenshot false #when a type runs #then the result is text only", async () => {
		// given
		const tools = localhostTools(fakeDaemon(answeringWithScreenshots).daemon, new ActionGuard());
		// when
		const result = await run(tools, "cua_type", { text: "hello", screenshot: false });
		// then
		expect(result.content.map((block) => block.type)).toEqual(["text"]);
	});

	it("#given the screenshot after a key press fails #when the key tool runs #then it reports the press as done with the screenshot error", async () => {
		// given
		const { daemon } = fakeDaemon(() => ({ ok: true, screenshot_error: "CaptureError: display went away" }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		const result = await run(tools, "cua_key", { keys: "Return" });
		// then
		expect(result.content).toEqual([{ type: "text", text: expect.stringContaining("display went away") }]);
	});
});

describe("cua pointer requests", () => {
	it.each([
		{
			tool: "cua_move",
			params: { x: 640, y: 12, screenshot: false },
			call: {
				method: "move",
				params: { target_kind: "localhost", background: true, x: 640, y: 12, screenshot: false },
			},
		},
		{
			tool: "cua_drag",
			params: { from: { x: 100, y: 200 }, to: { x: 100, y: 420 } },
			call: {
				method: "drag",
				params: {
					target_kind: "localhost",
					background: true,
					from_x: 100,
					from_y: 200,
					to_x: 100,
					to_y: 420,
					screenshot: true,
				},
			},
		},
		{
			tool: "cua_click",
			params: { x: 5, y: 6, modifiers: ["cmd", "shift"], screenshot: false },
			call: {
				method: "click",
				params: {
					target_kind: "localhost",
					background: true,
					x: 5,
					y: 6,
					button: "left",
					clicks: 1,
					modifiers: ["cmd", "shift"],
					screenshot: false,
				},
			},
		},
	])(
		"#given $tool #when it runs #then the daemon receives the request in its wire shape",
		async ({ tool, params, call }) => {
			// given
			const { daemon, calls } = fakeDaemon(() => ({ ok: true }));
			const tools = localhostTools(daemon, new ActionGuard());
			// when
			await run(tools, tool, params);
			// then
			expect(calls).toEqual([call]);
		},
	);
});

describe("cua input and the front app", () => {
	it.each([
		{ localhost: {}, background: true },
		{ localhost: { background: true }, background: true },
		{ localhost: { background: false }, background: false },
	])(
		"#given localhost settings $localhost #when a click runs #then the daemon is told whether to leave the front app and the pointer to the user",
		async ({ localhost, background }) => {
			// given
			const { daemon, calls } = fakeDaemon(() => ({ ok: true }));
			const config = normalizeConfig({ mode: "localhost", localhost });
			const tools = localhostTools(daemon, new ActionGuard(), config);
			// when
			await run(tools, "cua_click", { x: 5, y: 6, screenshot: false });
			// then
			expect(calls[0]?.params["background"]).toBe(background);
		},
	);

	it("#given a click whose app the daemon brought to the front #when it runs #then the result says so after the click", async () => {
		// given
		const { daemon } = fakeDaemon(() => ({ ok: true, front: "Brought BenchLab to the front first." }));
		const tools = localhostTools(daemon, new ActionGuard());
		// when
		const result = await run(tools, "cua_click", { x: 5, y: 6, screenshot: false });
		// then
		expect(result.content).toEqual([
			{ type: "text", text: "left click at (5, 6). Brought BenchLab to the front first." },
		]);
	});
});

describe("cua action ordering", () => {
	it("#given the registered tools #when their execution modes are read #then only the read-only screenshot, tree and sandbox list may run in parallel", () => {
		// given
		const tools = localhostTools(fakeDaemon(() => ({ ok: true })).daemon, new ActionGuard());
		// when
		const parallel = [...tools.values()]
			.filter((tool) => tool.executionMode !== "sequential")
			.map((tool) => tool.name);
		// then
		expect(parallel.sort()).toEqual(["cua_sandbox_list", "cua_screenshot", "cua_ui_tree"]);
	});

	it("#given a click the daemon rejects #when a type follows in the same message #then the text is never sent and the error names the failed click", async () => {
		// given
		const { daemon, calls } = fakeDaemon(failing("click", "(1280, 0) is outside the latest 1280x831 screenshot"));
		const tools = localhostTools(daemon, new ActionGuard());
		await expect(run(tools, "cua_click", { x: 1280, y: 0 })).rejects.toThrow(/outside/);
		// when
		const typing = run(tools, "cua_type", { text: "hunter2" });
		// then
		await expect(typing).rejects.toThrow(/cua_click failed earlier in this message/);
		expect(calls.map((call) => call.method)).toEqual(["click"]);
	});

	it("#given a failed action #when a screenshot follows in the same message #then the screenshot still runs", async () => {
		// given
		const { daemon, calls } = fakeDaemon((call) =>
			call.method === "screenshot"
				? { data_b64: "/9j/AAAA", mime: "image/jpeg", width: 1280, height: 831 }
				: failing("key", "keyboard unavailable")(call),
		);
		const tools = localhostTools(daemon, new ActionGuard());
		await expect(run(tools, "cua_key", { keys: "Return" })).rejects.toThrow(/keyboard unavailable/);
		// when
		const result = await run(tools, "cua_screenshot", {});
		// then
		expect(result.content[0]).toEqual({ type: "image", data: "/9j/AAAA", mimeType: "image/jpeg" });
		expect(calls.map((call) => call.method)).toEqual(["key", "screenshot"]);
	});

	it("#given a failed action #when the next turn resets the guard #then actions reach the daemon again", async () => {
		// given
		const guard = new ActionGuard();
		const { daemon, calls } = fakeDaemon(failing("key", "keyboard unavailable"));
		const tools = localhostTools(daemon, guard);
		await expect(run(tools, "cua_key", { keys: "Return" })).rejects.toThrow(/keyboard unavailable/);
		// when
		guard.reset();
		await run(tools, "cua_type", { text: "a" });
		// then
		expect(calls.map((call) => call.method)).toEqual(["key", "type"]);
	});
});

describe("cua_click with done", () => {
	it.each([
		{ case: "an end that changed 2% of the window", end: { window_change: 0.02 }, ends: true },
		{
			case: "an end with a button no step names",
			end: { window_change: 0.66, new_buttons: ["Accept all"] },
			ends: false,
		},
	])(
		"#given done and $case #when the click runs #then it goes as a one-step batch with a settled screenshot and ends the run only when its end looks finished",
		async ({ end, ends }) => {
			// given
			const { daemon, calls } = fakeDaemon(() => ({ steps: [{ ok: true, ms: 4 }], ...end }));
			const tools = localhostTools(daemon, new ActionGuard());
			// when
			const result = await run(tools, "cua_click", { x: 120, y: 340, done: "DONE" });
			// then
			expect(calls).toEqual([
				{
					method: "batch",
					params: {
						target_kind: "localhost",
						app: undefined,
						background: true,
						on_dialog: undefined,
						steps: [{ do: "click", x: 120, y: 340, button: "left", clicks: 1, modifiers: [] }],
						screenshot: true,
					},
					timeoutMs: 60_000,
				},
			]);
			expect(result.terminate === true).toBe(ends);
		},
	);
});

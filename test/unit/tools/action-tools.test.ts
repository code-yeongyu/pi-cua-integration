import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { normalizeConfig } from "../../../src/config/normalize.js";
import { createCuaClient } from "../../../src/cua/client.js";
import type { DaemonHandle } from "../../../src/cua/daemon.js";
import type { ToolDefinition } from "../../../src/pi/index.js";
import { SandboxManager } from "../../../src/sandbox/manager.js";
import { ActionGuard } from "../../../src/tools/action-guard.js";
import { buildAllTools } from "../../../src/tools/index.js";

interface DaemonCall {
	readonly method: string;
	readonly params: Record<string, unknown>;
}

function fakeDaemon(answer: (call: DaemonCall) => unknown): {
	readonly daemon: DaemonHandle;
	readonly calls: DaemonCall[];
} {
	const calls: DaemonCall[] = [];
	const daemon: DaemonHandle = {
		async call(method, params = {}) {
			const call = { method, params };
			calls.push(call);
			return answer(call);
		},
		async shutdown() {
			return undefined;
		},
		ready: { type: "ready", version: "test", cuaAvailable: true, cuaVersion: null, cuaImportError: null },
		events: new EventEmitter(),
	};
	return { daemon, calls };
}

function localhostTools(daemon: DaemonHandle, guard: ActionGuard): ReadonlyMap<string, ToolDefinition> {
	const client = createCuaClient(daemon);
	const manager = new SandboxManager({
		client,
		config: normalizeConfig({ mode: "localhost" }),
		mode: "localhost",
		env: {},
	});
	return new Map(buildAllTools({ manager, client, guard }).map((tool) => [tool.name, tool]));
}

async function run(tools: ReadonlyMap<string, ToolDefinition>, name: string, params: Record<string, unknown>) {
	const tool = tools.get(name);
	if (tool === undefined) {
		throw new Error(`${name} is not registered`);
	}
	return tool.execute(`call-${name}`, params, undefined, undefined, {} as never);
}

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
			call: { method: "move", params: { target_kind: "localhost", x: 640, y: 12, screenshot: false } },
		},
		{
			tool: "cua_drag",
			params: { from: { x: 100, y: 200 }, to: { x: 100, y: 420 } },
			call: {
				method: "drag",
				params: { target_kind: "localhost", from_x: 100, from_y: 200, to_x: 100, to_y: 420, screenshot: true },
			},
		},
		{
			tool: "cua_click",
			params: { x: 5, y: 6, modifiers: ["cmd", "shift"], screenshot: false },
			call: {
				method: "click",
				params: {
					target_kind: "localhost",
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

describe("cua action ordering", () => {
	it("#given the registered tools #when their execution modes are read #then only the read-only screenshot and sandbox list may run in parallel", () => {
		// given
		const tools = localhostTools(fakeDaemon(() => ({ ok: true })).daemon, new ActionGuard());
		// when
		const parallel = [...tools.values()]
			.filter((tool) => tool.executionMode !== "sequential")
			.map((tool) => tool.name);
		// then
		expect(parallel.sort()).toEqual(["cua_sandbox_list", "cua_screenshot"]);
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

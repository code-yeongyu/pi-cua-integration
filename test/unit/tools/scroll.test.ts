import { describe, expect, it, vi } from "vitest";

import { normalizeConfig } from "../../../src/config/normalize.js";
import type { CuaClient } from "../../../src/cua/client.js";
import { SandboxManager } from "../../../src/sandbox/manager.js";
import { ActionGuard } from "../../../src/tools/action-guard.js";
import { createScrollTool } from "../../../src/tools/scroll.js";

function makeClient(): CuaClient {
	return {
		async ping() {
			return { ok: true, daemonVersion: "test" };
		},
		startSandbox: vi.fn(),
		stopSandbox: vi.fn(),
		listSandboxes: vi.fn(),
		screenshot: vi.fn(),
		click: vi.fn(),
		move: vi.fn(),
		drag: vi.fn(),
		type: vi.fn(),
		key: vi.fn(),
		scroll: vi.fn(async () => ({ kind: "none" as const, front: undefined })),
		shell: vi.fn(),
		uiTree: vi.fn(),
		warm: vi.fn(),
		batch: vi.fn(),
	} as CuaClient;
}

describe("createScrollTool", () => {
	it("#given dx and dy aliases #when the tool runs #then it forwards them as scroll deltas", async () => {
		// given
		const client = makeClient();
		const manager = new SandboxManager({
			client,
			config: normalizeConfig({ mode: "localhost" }),
			mode: "localhost",
			env: {},
		});
		const tool = createScrollTool(manager, client, new ActionGuard());
		// when
		await tool.execute("call-1", { x: 100, y: 200, dx: 1, dy: -3 }, undefined, undefined, {} as never);
		// then
		expect(client.scroll).toHaveBeenCalledWith(
			{ kind: "localhost", background: false },
			{ x: 100, y: 200, scrollX: 1, scrollY: -3, screenshot: true },
		);
	});
});

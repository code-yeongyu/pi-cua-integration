import { describe, expect, it, vi } from "vitest";

import { normalizeConfig } from "../../../src/config/normalize.js";
import type { CuaClient } from "../../../src/cua/client.js";
import type { ScreenshotResult } from "../../../src/cua/responses.js";
import { SandboxManager } from "../../../src/sandbox/manager.js";
import { createScreenshotTool } from "../../../src/tools/screenshot.js";

function clientReturning(screenshot: ScreenshotResult): CuaClient {
	return {
		async ping() {
			return { ok: true as const, daemonVersion: "test" };
		},
		startSandbox: vi.fn(),
		stopSandbox: vi.fn(),
		listSandboxes: vi.fn(),
		screenshot: vi.fn(async () => screenshot),
		click: vi.fn(),
		move: vi.fn(),
		drag: vi.fn(),
		type: vi.fn(),
		key: vi.fn(),
		scroll: vi.fn(),
		shell: vi.fn(),
		uiTree: vi.fn(),
		warm: vi.fn(),
		batch: vi.fn(),
	};
}

describe("createScreenshotTool", () => {
	it("#given a JPEG screenshot #when the tool runs #then the image block carries the JPEG bytes with their mime type", async () => {
		// given
		const client = clientReturning({ data: "/9j/AAAA", mimeType: "image/jpeg", width: 1280, height: 831 });
		const manager = new SandboxManager({
			client,
			config: normalizeConfig({ mode: "localhost" }),
			mode: "localhost",
			env: {},
		});
		const tool = createScreenshotTool(manager, client);
		// when
		const result = await tool.execute("call-1", {}, undefined, undefined, {} as never);
		// then
		expect(result.content[0]).toEqual({ type: "image", data: "/9j/AAAA", mimeType: "image/jpeg" });
	});
});

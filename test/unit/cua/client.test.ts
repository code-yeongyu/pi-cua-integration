import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import { createCuaClient } from "../../../src/cua/client.js";
import type { DaemonHandle } from "../../../src/cua/daemon.js";

function daemonAnswering(result: unknown): DaemonHandle {
	return {
		async call() {
			return result;
		},
		async shutdown() {
			return undefined;
		},
		ready: { type: "ready", version: "test", cuaAvailable: true, cuaVersion: null, cuaImportError: null },
		events: new EventEmitter(),
	};
}

describe("createCuaClient screenshot", () => {
	it("#given a JPEG screenshot from the daemon #when decoded #then it keeps the image bytes, mime type and size", async () => {
		// given
		const client = createCuaClient(
			daemonAnswering({
				data_b64: "/9j/AAAA",
				mime: "image/jpeg",
				width: 1280,
				height: 831,
				scale_x: 1.40625,
				scale_y: 1.4067,
				origin_x: 0,
				origin_y: 0,
				source: "screencapturekit",
				capture_ms: 30.1,
				encode_ms: 2.2,
			}),
		);
		// when
		const screenshot = await client.screenshot({ kind: "localhost", background: false });
		// then
		expect(screenshot).toEqual({ data: "/9j/AAAA", mimeType: "image/jpeg", width: 1280, height: 831 });
	});

	it("#given a settled screenshot after a click #when decoded #then the image, its settle outcome and settle time are kept", async () => {
		// given
		const client = createCuaClient(
			daemonAnswering({
				ok: true,
				screenshot: {
					data_b64: "/9j/AAAA",
					mime: "image/jpeg",
					width: 1280,
					height: 831,
					settle: "unchanged",
					settle_ms: 600,
				},
			}),
		);
		// when
		const after = await client.click({ kind: "localhost", background: false }, { x: 1, y: 2, screenshot: true });
		// then
		expect(after).toEqual({
			kind: "screenshot",
			screenshot: {
				data: "/9j/AAAA",
				mimeType: "image/jpeg",
				width: 1280,
				height: 831,
				settle: "unchanged",
				settleMs: 600,
			},
		});
	});

	it("#given a settle outcome the daemon never sends #when decoded #then the response is rejected", async () => {
		// given
		const client = createCuaClient(
			daemonAnswering({
				ok: true,
				screenshot: {
					data_b64: "/9j/AAAA",
					mime: "image/jpeg",
					width: 1,
					height: 1,
					settle: "maybe",
					settle_ms: 1,
				},
			}),
		);
		// when
		const decoding = client.click({ kind: "localhost", background: false }, { x: 1, y: 2, screenshot: true });
		// then
		await expect(decoding).rejects.toThrow(/settle/);
	});

	it("#given a screenshot in an image type the daemon never sends #when decoded #then the response is rejected", async () => {
		// given
		const client = createCuaClient(daemonAnswering({ data_b64: "R0lGODlh", mime: "image/gif", width: 1, height: 1 }));
		// when
		const decoding = client.screenshot({ kind: "localhost", background: false });
		// then
		await expect(decoding).rejects.toThrow(/mime/);
	});
});

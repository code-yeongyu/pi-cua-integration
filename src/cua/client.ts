import type { DaemonHandle } from "./daemon.js";
import {
	type AfterAction,
	decodeAfterAction,
	decodeListSandboxesResult,
	decodePingResult,
	decodeScreenshotResult,
	decodeShellResult,
	decodeStartSandboxResult,
	type SandboxSummary,
	type ScreenshotResult,
	type ShellResult,
} from "./responses.js";

export type Target = { readonly kind: "sandbox"; readonly name: string } | { readonly kind: "localhost" };

function encodeTarget(target: Target): Record<string, unknown> {
	if (target.kind === "sandbox") {
		return { target_kind: "sandbox", target_name: target.name };
	}
	return { target_kind: "localhost" };
}

export interface CuaClient {
	ping(): Promise<{ ok: true; daemonVersion: string }>;
	startSandbox(input: {
		mode: "local" | "cloud";
		name?: string;
		os: "linux" | "macos" | "windows" | "android";
		version?: string;
		kind?: "vm" | "container";
		runtime?: "auto" | "docker" | "qemu" | "lume" | "tart";
		apiKey?: string;
		region?: string;
	}): Promise<{ name: string }>;
	stopSandbox(name: string): Promise<void>;
	listSandboxes(): Promise<ReadonlyArray<SandboxSummary>>;
	screenshot(target: Target): Promise<ScreenshotResult>;
	click(
		target: Target,
		input: { x: number; y: number; button?: "left" | "right" | "middle"; clicks?: number; screenshot: boolean },
	): Promise<AfterAction>;
	type(target: Target, input: { text: string; screenshot: boolean }): Promise<AfterAction>;
	key(target: Target, input: { keys: ReadonlyArray<string> | string; screenshot: boolean }): Promise<AfterAction>;
	scroll(
		target: Target,
		input: { x: number; y: number; scrollX?: number; scrollY?: number; screenshot: boolean },
	): Promise<AfterAction>;
	shell(target: Target, command: string, options?: { timeoutMs?: number }): Promise<ShellResult>;
}

export function createCuaClient(daemon: DaemonHandle): CuaClient {
	const act = async (method: string, target: Target, params: Record<string, unknown>): Promise<AfterAction> =>
		decodeAfterAction(await daemon.call(method, { ...encodeTarget(target), ...params }), method);
	return {
		async ping() {
			const result = decodePingResult(await daemon.call("ping"));
			return { ok: true as const, daemonVersion: result.daemonVersion };
		},
		async startSandbox(input) {
			const result = decodeStartSandboxResult(
				await daemon.call("start_sandbox", {
					mode: input.mode,
					name: input.name ?? null,
					os: input.os,
					version: input.version ?? null,
					kind: input.kind ?? null,
					runtime: input.runtime ?? null,
					api_key: input.apiKey ?? null,
					region: input.region ?? null,
				}),
			);
			return { name: result.name };
		},
		async stopSandbox(name) {
			await daemon.call("stop_sandbox", { name });
		},
		async listSandboxes() {
			return decodeListSandboxesResult(await daemon.call("list_sandboxes"));
		},
		async screenshot(target) {
			return decodeScreenshotResult(await daemon.call("screenshot", encodeTarget(target)));
		},
		async click(target, input) {
			return act("click", target, {
				x: input.x,
				y: input.y,
				button: input.button ?? "left",
				clicks: input.clicks ?? 1,
				screenshot: input.screenshot,
			});
		},
		async type(target, input) {
			return act("type", target, { text: input.text, screenshot: input.screenshot });
		},
		async key(target, input) {
			return act("key", target, {
				keys: Array.isArray(input.keys) ? Array.from(input.keys) : input.keys,
				screenshot: input.screenshot,
			});
		},
		async scroll(target, input) {
			return act("scroll", target, {
				x: input.x,
				y: input.y,
				scroll_x: input.scrollX ?? 0,
				scroll_y: input.scrollY ?? 0,
				screenshot: input.screenshot,
			});
		},
		async shell(target, command, options) {
			return decodeShellResult(
				await daemon.call(
					"shell",
					{ ...encodeTarget(target), command, timeout_ms: options?.timeoutMs ?? null },
					options?.timeoutMs ?? undefined,
				),
			);
		},
	};
}

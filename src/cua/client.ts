import { type BatchStep, batchTimeoutMs, encodeOnDialog, encodeStep, type OnDialog } from "./batch.js";
import type { DaemonHandle } from "./daemon.js";
import {
	type AfterAction,
	type BatchResult,
	decodeAfterAction,
	decodeBatchResult,
	decodeListSandboxesResult,
	decodePingResult,
	decodeScreenshotResult,
	decodeShellResult,
	decodeStartSandboxResult,
	decodeUiTree,
	type SandboxSummary,
	type ScreenshotResult,
	type ShellResult,
	type UiTree,
} from "./responses.js";

/** A sandbox by name, or the host; background leaves the host's front app to the user (localhost.background). */
export type Target =
	| { readonly kind: "sandbox"; readonly name: string }
	| { readonly kind: "localhost"; readonly background: boolean };

/** A pixel in the latest screenshot. */
export interface Point {
	readonly x: number;
	readonly y: number;
}

/** Keys a click can hold; cmd is Command on macOS and the Super/Windows key elsewhere. */
export type Modifier = "shift" | "ctrl" | "alt" | "cmd";

function encodeTarget(target: Target): Record<string, unknown> {
	if (target.kind === "sandbox") {
		return { target_kind: "sandbox", target_name: target.name };
	}
	return target.background ? { target_kind: "localhost", background: true } : { target_kind: "localhost" };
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
	screenshot(target: Target, timeoutMs?: number): Promise<ScreenshotResult>;
	click(
		target: Target,
		input: {
			x: number;
			y: number;
			button?: "left" | "right" | "middle";
			clicks?: number;
			modifiers?: ReadonlyArray<Modifier>;
			screenshot: boolean;
		},
	): Promise<AfterAction>;
	move(target: Target, input: { x: number; y: number; screenshot: boolean }): Promise<AfterAction>;
	drag(target: Target, input: { from: Point; to: Point; screenshot: boolean }): Promise<AfterAction>;
	type(target: Target, input: { text: string; screenshot: boolean }): Promise<AfterAction>;
	key(target: Target, input: { keys: ReadonlyArray<string> | string; screenshot: boolean }): Promise<AfterAction>;
	scroll(
		target: Target,
		input: { x: number; y: number; scrollX?: number; scrollY?: number; screenshot: boolean },
	): Promise<AfterAction>;
	shell(target: Target, command: string, options?: { timeoutMs?: number }): Promise<ShellResult>;
	uiTree(
		target: Target,
		input: {
			readonly app?: string | undefined;
			/** Without app: read the one app with a window that this text (a task's prompt) names, else the frontmost. */
			readonly namedIn?: string | undefined;
			readonly query?: string | undefined;
			readonly since?: number | undefined;
			readonly maxNodes?: number | undefined;
			readonly timeoutMs?: number | undefined;
		},
	): Promise<UiTree>;
	/** Get the host's first accessibility read ready without reading a tree. */
	warm(target: Target, timeoutMs: number): Promise<void>;
	batch(
		target: Target,
		input: {
			readonly steps: ReadonlyArray<BatchStep>;
			readonly app?: string | undefined;
			readonly screenshot?: boolean | undefined;
			readonly onDialog?: OnDialog | undefined;
		},
	): Promise<BatchResult>;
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
		async screenshot(target, timeoutMs) {
			return decodeScreenshotResult(await daemon.call("screenshot", encodeTarget(target), timeoutMs));
		},
		async click(target, input) {
			return act("click", target, {
				x: input.x,
				y: input.y,
				button: input.button ?? "left",
				clicks: input.clicks ?? 1,
				modifiers: input.modifiers ?? [],
				screenshot: input.screenshot,
			});
		},
		async move(target, input) {
			return act("move", target, { x: input.x, y: input.y, screenshot: input.screenshot });
		},
		async drag(target, input) {
			return act("drag", target, {
				from_x: input.from.x,
				from_y: input.from.y,
				to_x: input.to.x,
				to_y: input.to.y,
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
		async uiTree(target, input) {
			return decodeUiTree(
				await daemon.call(
					"ui_tree",
					{
						...encodeTarget(target),
						app: input.app,
						named_in: input.namedIn,
						query: input.query,
						since: input.since,
						max_nodes: input.maxNodes,
					},
					input.timeoutMs,
				),
			);
		},
		async warm(target, timeoutMs) {
			await daemon.call("warm", encodeTarget(target), timeoutMs);
		},
		async batch(target, input) {
			const params = {
				...encodeTarget(target),
				steps: input.steps.map(encodeStep),
				app: input.app,
				screenshot: input.screenshot,
				on_dialog: input.onDialog === undefined ? undefined : encodeOnDialog(input.onDialog),
			};
			return decodeBatchResult(await daemon.call("batch", params, batchTimeoutMs(input.steps)));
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

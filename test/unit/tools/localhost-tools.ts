import { EventEmitter } from "node:events";

import { normalizeConfig, type ResolvedCuaConfig } from "../../../src/config/normalize.js";
import { createCuaClient } from "../../../src/cua/client.js";
import type { DaemonHandle } from "../../../src/cua/daemon.js";
import type { ToolDefinition } from "../../../src/pi/index.js";
import { SandboxManager } from "../../../src/sandbox/manager.js";
import type { ActionGuard } from "../../../src/tools/action-guard.js";
import { buildAllTools } from "../../../src/tools/index.js";

export interface DaemonCall {
	readonly method: string;
	readonly params: Record<string, unknown>;
	readonly timeoutMs: number | undefined;
}

export function fakeDaemon(answer: (call: DaemonCall) => unknown): {
	readonly daemon: DaemonHandle;
	readonly calls: DaemonCall[];
} {
	const calls: DaemonCall[] = [];
	const daemon: DaemonHandle = {
		async call(method, params = {}, timeoutMs) {
			const call = { method, params, timeoutMs };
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

export function localhostTools(
	daemon: DaemonHandle,
	guard: ActionGuard,
	config: ResolvedCuaConfig = normalizeConfig({ mode: "localhost" }),
): ReadonlyMap<string, ToolDefinition> {
	const client = createCuaClient(daemon);
	const manager = new SandboxManager({
		client,
		config,
		mode: "localhost",
		env: {},
	});
	return new Map(buildAllTools({ manager, client, guard }).map((tool) => [tool.name, tool]));
}

export async function run(tools: ReadonlyMap<string, ToolDefinition>, name: string, params: Record<string, unknown>) {
	const tool = tools.get(name);
	if (tool === undefined) {
		throw new Error(`${name} is not registered`);
	}
	return tool.execute(`call-${name}`, params, undefined, undefined, {} as never);
}

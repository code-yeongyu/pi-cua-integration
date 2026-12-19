import { registerCuaCommand } from "./commands/cua.js";
import type { CuaClient } from "./cua/client.js";
import type { DaemonHandle } from "./cua/daemon.js";
import { errorMessage } from "./cua/errors.js";
import {
	describeIncompatibleCua,
	describeMissingCua,
	describeStartFailure,
	installCommand,
} from "./cua/setup-diagnostics.js";
import { type Launch, type LaunchOptions, launch } from "./launch.js";
import type { ExtensionAPI } from "./pi/index.js";
import { type AgentStartHandler, createAgentStartHandler } from "./prompt/agent-start.js";
import type { SandboxManager } from "./sandbox/manager.js";
import { getSkillPaths, getSkillRoot } from "./skills/paths.js";
import { ActionGuard } from "./tools/action-guard.js";
import { registerAllTools } from "./tools/index.js";

interface ExtensionState {
	daemon: DaemonHandle;
	client: CuaClient;
	manager: SandboxManager;
	agentStart: AgentStartHandler;
}

let state: ExtensionState | undefined;

export default function piCuaIntegrationExtension(pi: ExtensionAPI): void {
	registerExtension(pi, launch);
}

/**
 * The extension, given how a session's daemon is launched. The first launch begins as the extension loads, for the
 * directory pi runs in, so the daemon's spawn, handshake and first tree read overlap pi's own startup instead of
 * following it; a session that starts in another directory launches its own.
 */
export function registerExtension(pi: ExtensionAPI, start: (options: LaunchOptions) => Launch): void {
	let early: Launch | undefined = start({ cwd: process.cwd(), early: true });
	const guard = new ActionGuard();
	pi.on("turn_start", () => {
		guard.reset();
	});

	pi.on("resources_discover", async () => {
		return { skillPaths: Array.from(getSkillPaths()) };
	});

	pi.on("before_agent_start", async (event) => state?.agentStart(event));

	pi.on("session_start", async (_event, ctx) => {
		const current = early?.cwd === ctx.cwd ? early : start({ cwd: ctx.cwd, early: false });
		if (early !== undefined && early !== current) {
			stopUnused(early, (message) => ctx.ui.notify(message, "warning"));
		}
		early = undefined;
		current.errors.attach((message) => ctx.ui.notify(message, "error"));
		const outcome = await current.outcome;
		const { loaded, resolution } = outcome;

		for (const warning of resolution.warnings) {
			ctx.ui.notify(`[pi-cua] ${warning}`, "warning");
		}

		const interpreter = { executable: loaded.resolved.python.executable, platform: process.platform };
		if (!outcome.ok) {
			const fix = describeStartFailure(outcome.error, interpreter);
			ctx.ui.notify(
				`[pi-cua] Failed to start Python daemon: ${errorMessage(outcome.error)}.${fix === undefined ? "" : ` ${fix}`} Extension disabled for this session.`,
				"error",
			);
			return;
		}

		const { daemon, client, manager } = outcome;
		if (!daemon.ready.cuaAvailable) {
			ctx.ui.notify(
				`[pi-cua] Cua Python package is not available (${daemon.ready.cuaImportError ?? "import failed"}). ${
					daemon.ready.cuaIncompatible === true
						? describeIncompatibleCua(interpreter, daemon.ready.cuaVersion)
						: describeMissingCua(interpreter, daemon.ready.pythonVersion)
				}`,
				"warning",
			);
		}

		await outcome.warmed;
		const agentStart = createAgentStartHandler({
			manager,
			client,
			platform: process.platform,
			activeTools: () => pi.getActiveTools(),
		});
		state = { daemon, client, manager, agentStart };

		registerAllTools(pi, { manager, client, guard });
		registerCuaCommand(pi, {
			manager,
			daemonVersion: daemon.ready.version,
			cuaAvailable: daemon.ready.cuaAvailable,
			cuaVersion: daemon.ready.cuaVersion,
			installCommand: installCommand(interpreter),
		});

		ctx.ui.notify(`[pi-cua] ready (mode=${resolution.mode}, skill paths=${getSkillRoot()})`, "info");
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		if (state === undefined) return;
		const { daemon, manager } = state;
		try {
			const results = await manager.shutdownAll();
			for (const result of results) {
				if (result.error !== undefined) {
					ctx.ui.notify(
						`[pi-cua] Failed to stop sandbox '${result.name}' during shutdown: ${result.error}`,
						"error",
					);
				}
			}
		} catch (error) {
			ctx.ui.notify(`[pi-cua] Failed to stop sandboxes during shutdown: ${errorMessage(error)}`, "error");
		}
		try {
			await daemon.shutdown();
		} catch (error) {
			ctx.ui.notify(`[pi-cua] Failed to stop Python daemon during shutdown: ${errorMessage(error)}`, "error");
		}
		state = undefined;
	});
}

function stopUnused(unused: Launch, warn: (message: string) => void): void {
	void unused.outcome
		.then((outcome) => (outcome.ok ? outcome.daemon.shutdown() : undefined))
		.catch((error: unknown) => {
			warn(`[pi-cua] The daemon started for ${unused.cwd} did not stop cleanly: ${errorMessage(error)}`);
		});
}

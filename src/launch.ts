import { type LoadedConfig, loadConfig } from "./config/load.js";
import { type CuaClient, createCuaClient } from "./cua/client.js";
import { type DaemonHandle, startDaemon } from "./cua/daemon.js";
import { PYTHON_DAEMON_SCRIPT } from "./cua/paths.js";
import { startTreeTarget, warmStartTree } from "./prompt/agent-start.js";
import { SandboxManager } from "./sandbox/manager.js";
import { type ModeResolution, resolveMode } from "./sandbox/mode.js";

/**
 * What a session in a directory starts with: that directory's config, and the daemon started for it with its client,
 * sandbox manager and first tree read getting ready, or why the daemon did not start.
 */
export type LaunchOutcome = { readonly loaded: LoadedConfig; readonly resolution: ModeResolution } & (
	| {
			readonly ok: true;
			readonly daemon: DaemonHandle;
			readonly client: CuaClient;
			readonly manager: SandboxManager;
			readonly warmed: Promise<void>;
	  }
	| { readonly ok: false; readonly error: unknown }
);

/** A session's start, begun for a directory, and the daemon's errors, held until a session can show them. */
export interface Launch {
	readonly cwd: string;
	readonly outcome: Promise<LaunchOutcome>;
	readonly errors: ErrorRelay;
}

export interface LaunchOptions {
	readonly cwd: string;
	/** Begun as the extension loads, before any session needs it: the daemon must not keep this process alive. */
	readonly early: boolean;
}

/** Messages held until a session attaches to show them, then passed straight on. */
export class ErrorRelay {
	readonly #held: string[] = [];
	#show: ((message: string) => void) | undefined;

	send(message: string): void {
		if (this.#show === undefined) {
			this.#held.push(message);
		} else {
			this.#show(message);
		}
	}

	attach(show: (message: string) => void): void {
		this.#show = show;
		for (const message of this.#held.splice(0)) {
			show(message);
		}
	}
}

export function launch(options: LaunchOptions): Launch {
	const errors = new ErrorRelay();
	return { cwd: options.cwd, outcome: awaitedLater(start(options, errors)), errors };
}

async function start(options: LaunchOptions, errors: ErrorRelay): Promise<LaunchOutcome> {
	const loaded = await loadConfig({ cwd: options.cwd });
	const resolution = resolveMode({ config: loaded.resolved, env: process.env });
	const apiKey = process.env[loaded.resolved.cloud.apiKeyEnv];
	let daemon: DaemonHandle;
	try {
		daemon = await startDaemon({
			pythonExecutable: loaded.resolved.python.executable,
			daemonScript: PYTHON_DAEMON_SCRIPT,
			env: buildPythonEnv(process.env, {
				telemetryEnabled: loaded.resolved.telemetry.enabled,
				cloudApiKey: resolution.mode === "cloud" ? apiKey : undefined,
			}),
			cwd: options.cwd,
			startupTimeoutMs: loaded.resolved.python.startupTimeoutMs,
			requestTimeoutMs: loaded.resolved.python.requestTimeoutMs,
			unref: options.early,
			onLog: (entry) => {
				if (entry.level === "error") {
					errors.send(`[pi-cua daemon] ${entry.message}`);
				}
			},
		});
	} catch (error) {
		return { loaded, resolution, ok: false, error };
	}
	const client = createCuaClient(daemon);
	const manager = new SandboxManager({ client, config: loaded.resolved, mode: resolution.mode, env: process.env });
	const observed = startTreeTarget(manager, process.platform);
	const warmed = observed === undefined ? Promise.resolve() : awaitedLater(warmStartTree(client, observed));
	return { loaded, resolution, ok: true, daemon, client, manager, warmed };
}

/**
 * A promise a session awaits later, where its failure surfaces; until then it does not count as unhandled, since a
 * launch begun as the extension loads may never meet a session.
 */
function awaitedLater<T>(promise: Promise<T>): Promise<T> {
	promise.catch(() => undefined);
	return promise;
}

function buildPythonEnv(
	baseEnv: NodeJS.ProcessEnv,
	options: { telemetryEnabled: boolean; cloudApiKey: string | undefined },
): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...baseEnv };
	env["CUA_TELEMETRY_ENABLED"] = options.telemetryEnabled ? "true" : "false";
	if (options.cloudApiKey !== undefined && options.cloudApiKey.length > 0) {
		env["CUA_API_KEY"] = options.cloudApiKey;
	}
	env["PYTHONUNBUFFERED"] = "1";
	return env;
}

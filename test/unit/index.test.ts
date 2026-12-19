import { describe, expect, it, vi } from "vitest";

import { normalizeConfig } from "../../src/config/normalize.js";
import { createCuaClient } from "../../src/cua/client.js";
import { registerExtension } from "../../src/index.js";
import { ErrorRelay, type Launch, type LaunchOptions, type LaunchOutcome } from "../../src/launch.js";
import { SandboxManager } from "../../src/sandbox/manager.js";
import { resolveMode } from "../../src/sandbox/mode.js";
import { fakeDaemon } from "./tools/localhost-tools.js";

interface FakePi {
	registerTool: ReturnType<typeof vi.fn>;
	registerCommand: ReturnType<typeof vi.fn>;
	on: ReturnType<typeof vi.fn>;
	handlers: Map<string, Array<(...args: unknown[]) => unknown>>;
}

function makeFakePi(): FakePi {
	const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
	return {
		handlers,
		registerTool: vi.fn(),
		registerCommand: vi.fn(),
		on: vi.fn((event: string, handler: (...args: unknown[]) => unknown) => {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		}),
	};
}

/** A launch whose daemon is a fake that is up at once; shutting it down calls stop with the launch's directory. */
function fakeLaunch({ cwd }: LaunchOptions, stop: (cwd: string) => void = () => undefined): Launch {
	const { daemon } = fakeDaemon(() => ({ ok: true }));
	const stoppable = {
		...daemon,
		async shutdown() {
			stop(cwd);
		},
	};
	const resolved = normalizeConfig({ mode: "localhost" });
	const client = createCuaClient(stoppable);
	const manager = new SandboxManager({ client, config: resolved, mode: "localhost", env: {} });
	const outcome: LaunchOutcome = {
		loaded: { resolved, sources: [], raw: undefined },
		resolution: resolveMode({ config: resolved, env: {} }),
		ok: true,
		daemon: stoppable,
		client,
		manager,
		warmed: Promise.resolve(),
	};
	return { cwd, errors: new ErrorRelay(), outcome: Promise.resolve(outcome) };
}

async function startSession(pi: FakePi, cwd: string) {
	const ctx = { cwd, ui: { notify: vi.fn() } };
	await pi.handlers.get("session_start")?.[0]?.({ type: "session_start", reason: "startup" }, ctx);
	return ctx;
}

describe("piCuaIntegrationExtension factory", () => {
	it("#given a fresh pi instance #when factory runs #then resources_discover, agent start, turn and session lifecycle hooks register", () => {
		// given
		const pi = makeFakePi();
		// when
		registerExtension(pi as never, (options) => fakeLaunch(options));
		// then
		expect(pi.handlers.has("resources_discover")).toBe(true);
		expect(pi.handlers.has("before_agent_start")).toBe(true);
		expect(pi.handlers.has("turn_start")).toBe(true);
		expect(pi.handlers.has("session_start")).toBe(true);
		expect(pi.handlers.has("session_shutdown")).toBe(true);
	});

	it("#given the factory has run #when resources_discover handler runs #then returns local skill paths", async () => {
		// given
		const pi = makeFakePi();
		registerExtension(pi as never, (options) => fakeLaunch(options));
		const handler = pi.handlers.get("resources_discover")?.[0];
		// when
		const result = await handler?.({ type: "resources_discover" }, {} as never);
		// then
		expect(result).toBeDefined();
		const skillPaths = (result as { skillPaths: string[] }).skillPaths;
		expect(skillPaths.length).toBeGreaterThan(0);
		for (const path of skillPaths) {
			expect(path).toContain("skills");
		}
	});
});

describe("the daemon's launch", () => {
	it("#given the extension loaded in pi's directory #when a session starts there #then it uses the early launch begun at load and registers the tools", async () => {
		// given
		const launches: LaunchOptions[] = [];
		const pi = makeFakePi();
		registerExtension(pi as never, (options) => {
			launches.push(options);
			return fakeLaunch(options);
		});
		// when
		await startSession(pi, process.cwd());
		// then
		expect(launches).toEqual([{ cwd: process.cwd(), early: true }]);
		expect(pi.registerTool).toHaveBeenCalled();
	});

	it("#given the extension loaded in pi's directory #when the session starts in another directory #then the session launches a daemon of its own and the one begun at load is stopped", async () => {
		// given
		const launches: LaunchOptions[] = [];
		let stopped: (cwd: string) => void = () => undefined;
		const stop = new Promise<string>((resolve) => {
			stopped = resolve;
		});
		const pi = makeFakePi();
		registerExtension(pi as never, (options) => {
			launches.push(options);
			return fakeLaunch(options, stopped);
		});
		// when
		await startSession(pi, "/elsewhere");
		// then
		await expect(stop).resolves.toBe(process.cwd());
		expect(launches).toEqual([
			{ cwd: process.cwd(), early: true },
			{ cwd: "/elsewhere", early: false },
		]);
	});

	it("#given a daemon error logged before any session started #when the session starts #then the session shows it", async () => {
		// given
		const launches: Launch[] = [];
		const pi = makeFakePi();
		registerExtension(pi as never, (options) => {
			const launched = fakeLaunch(options);
			launches.push(launched);
			return launched;
		});
		launches[0]?.errors.send("[pi-cua daemon] [python-stderr] ImportError: pyobjc");
		// when
		const ctx = await startSession(pi, process.cwd());
		// then
		expect(ctx.ui.notify).toHaveBeenCalledWith("[pi-cua daemon] [python-stderr] ImportError: pyobjc", "error");
	});
});

import { describe, expect, it } from "vitest";

import { startDaemon } from "../../src/cua/daemon.js";
import { daemonPath, pythonExecutable } from "./python-snippet.js";

/** The child processes and pipes that keep this test process alive; no other test in this file starts one. */
function holding(): number {
	return process.getActiveResourcesInfo().filter((name) => name === "ProcessWrap" || name === "PipeWrap").length;
}

function start(unref: boolean) {
	return startDaemon({
		pythonExecutable,
		daemonScript: daemonPath,
		env: process.env,
		cwd: process.cwd(),
		startupTimeoutMs: 20_000,
		requestTimeoutMs: 5_000,
		unref,
	});
}

describe("the daemon process", () => {
	it("#given a daemon started before any session needs it #when it is ready #then neither its process nor its pipes keep this process alive, as a session's daemon's do", async () => {
		// given
		const before = holding();
		// when
		const early = await start(true);
		const withEarly = holding();
		const session = await start(false);
		const withSession = holding();
		await Promise.all([early.shutdown(), session.shutdown()]);
		// then
		expect([withEarly - before, withSession - withEarly]).toEqual([0, 4]);
	});
});

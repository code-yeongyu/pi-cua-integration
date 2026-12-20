import { describe, expect, it } from "vitest";

import { normalizeConfig } from "../../../src/config/normalize.js";
import type { CuaConfig } from "../../../src/config/schema.js";
import { createCuaClient } from "../../../src/cua/client.js";
import { CuaDaemonExitError, CuaDaemonRequestTimeoutError, CuaDaemonRpcError } from "../../../src/cua/errors.js";
import {
	createAgentStartHandler,
	CUA_SECTION_TAG,
	SCREEN_ONLY_LINE,
	START_TREE_LINE,
	START_TREE_TYPE,
	startTreeTarget,
	warmStartTree,
} from "../../../src/prompt/agent-start.js";
import { SandboxManager } from "../../../src/sandbox/manager.js";
import { type DaemonCall, fakeDaemon } from "../tools/localhost-tools.js";

const PROMPT = "BenchLab is already open on your Mac. Reorder the list, then press Done.";
const SYSTEM = "You operate a macOS desktop. When the task is done, reply with the single word DONE.";
const LINES = [
	'[e1] AXTable "Task list" @130,145 200x90',
	...Array.from(
		{ length: 10 },
		(_, row) => `[e${row + 2}] AXRow #${row + 1} "Task ${row + 1}" @130,${110 + 18 * row} 200x18`,
	),
	'[e12] AXButton "Done" @55,207 50x15 [press]',
];
const TREE = {
	text: [`Window "BenchLab" of BenchLab (pid 42), revision 1: ${LINES.length} elements.`, ...LINES].join("\n"),
	revision: 1,
	sparse: false,
	front: "Brought BenchLab to the front first.",
};
const SPARSE = {
	text: 'Window "BenchLab" of BenchLab (pid 42), revision 1: 2 elements.\n[e1] AXGroup "Actions" @108,105 100x27\n[e2] AXStaticText "Status" @192,174 265x15',
	revision: 1,
	sparse: true,
};
const SHOT = { data_b64: "/9j/START", mime: "image/jpeg", width: 1280, height: 720 };

interface Setup {
	readonly config: CuaConfig;
	readonly answer: (call: DaemonCall) => unknown;
	readonly platform?: NodeJS.Platform;
	readonly active?: ReadonlyArray<string>;
}

function setup({ config, answer, platform = "darwin", active = ["cua_ui_tree", "cua_batch"] }: Setup) {
	const { daemon, calls } = fakeDaemon(answer);
	const client = createCuaClient(daemon);
	const resolved = normalizeConfig(config);
	const manager = new SandboxManager({ client, config: resolved, mode: resolved.mode, env: {} });
	const start = createAgentStartHandler({ manager, client, platform, activeTools: () => active });
	return { start, calls, manager };
}

function followsSystemPrompt(systemPrompt: string | undefined): boolean {
	return systemPrompt?.startsWith(`${SYSTEM}\n\n<${CUA_SECTION_TAG}>`) === true;
}

describe("before_agent_start", () => {
	it("#given an idle custom message #when it triggers a turn #then no screen is read or attached", async () => {
		// given
		const { start, calls } = setup({ config: { mode: "localhost" }, answer: () => TREE });
		// when
		const result = await start({ messageType: "custom", systemPrompt: SYSTEM });
		// then
		expect(calls).toEqual([]);
		expect(result).toBeUndefined();
	});

	it.each([
		{ background: false, target: { target_kind: "localhost", background: false } },
		{ background: true, target: { target_kind: "localhost", background: true } },
	])(
		"#given localhost mode on macOS with background $background #when a run starts #then the tree of the app the prompt names, read in at most 400 ms under that front-app rule, follows the prompt",
		async ({ background, target }) => {
			// given
			const { start, calls } = setup({
				config: { mode: "localhost", localhost: { background, observeOnStart: true } },
				answer: () => TREE,
			});
			// when
			const result = await start({ messageType: "user", prompt: PROMPT, systemPrompt: SYSTEM });
			// then
			expect(calls.map((call) => call.params)).toEqual([
				{ ...target, named_in: PROMPT, max_nodes: expect.any(Number) },
			]);
			expect(calls[0]?.timeoutMs).toBeLessThanOrEqual(400);
			expect(result?.message).toEqual({
				customType: START_TREE_TYPE,
				content: expect.stringContaining(`${TREE.front}\n${TREE.text}`),
				display: false,
			});
		},
	);

	it.each([
		{ case: "local mode", config: { mode: "local" }, platform: "darwin" },
		{ case: "cloud mode", config: { mode: "cloud" }, platform: "darwin" },
		{ case: "a Linux host", config: { mode: "localhost", localhost: { observeOnStart: true } }, platform: "linux" },
	] satisfies ReadonlyArray<{ case: string; config: CuaConfig; platform: NodeJS.Platform }>)(
		"#given $case #when a run starts #then no tree is read or attached, and the cua section follows the system prompt",
		async ({ config, platform }) => {
			// given
			const { start, calls } = setup({ config, answer: () => TREE, platform });
			// when
			const result = await start({ prompt: PROMPT, systemPrompt: SYSTEM });
			// then
			expect(calls).toEqual([]);
			expect(result?.message).toBeUndefined();
			expect(followsSystemPrompt(result?.systemPrompt)).toBe(true);
		},
	);

	it("#given localhost mode on macOS with observeOnStart off #when a run starts #then no tree is warmed, read or attached, and the system prompt is the observing run's without its start-tree line", async () => {
		// given
		const observing = setup({
			config: { mode: "localhost", localhost: { observeOnStart: true } },
			answer: () => TREE,
		});
		const off = setup({ config: { mode: "localhost", localhost: { observeOnStart: false } }, answer: () => TREE });
		// when
		const on = await observing.start({ prompt: PROMPT, systemPrompt: SYSTEM });
		const result = await off.start({ prompt: PROMPT, systemPrompt: SYSTEM });
		// then
		const lines = (prompt: string | undefined) => prompt?.split("\n") ?? [];
		expect(startTreeTarget(off.manager, "darwin")).toBeUndefined();
		expect(off.calls).toEqual([]);
		expect(result?.message).toBeUndefined();
		expect(lines(on?.systemPrompt)).toContain(`- ${START_TREE_LINE}`);
		expect(lines(result?.systemPrompt)).toEqual(
			lines(on?.systemPrompt).filter((line) => line !== `- ${START_TREE_LINE}`),
		);
	});

	it.each([
		{ case: "the daemon reports an error", error: new CuaDaemonRpcError("[cua daemon -32004] no accessibility") },
		{
			case: "the read outlasts its wait",
			error: new CuaDaemonRequestTimeoutError("timed out after 400 ms: ui_tree"),
		},
		{ case: "the daemon has exited", error: new CuaDaemonExitError("cua python daemon exited (code=1)", 1) },
	])(
		"#given $case #when a run starts #then nothing is attached and the cua section still follows the system prompt",
		async ({ error }) => {
			// given
			const { start } = setup({
				config: { mode: "localhost", localhost: { observeOnStart: true } },
				answer: () => {
					throw error;
				},
			});
			// when
			const result = await start({ prompt: PROMPT, systemPrompt: SYSTEM });
			// then
			expect(result?.message).toBeUndefined();
			expect(followsSystemPrompt(result?.systemPrompt)).toBe(true);
		},
	);

	it("#given a daemon answer that does not decode #when a run starts #then the handler fails instead of hiding it", async () => {
		// given
		const { start } = setup({
			config: { mode: "localhost", localhost: { observeOnStart: true } },
			answer: () => ({}),
		});
		// when
		const starting = start({ prompt: PROMPT, systemPrompt: SYSTEM });
		// then
		await expect(starting).rejects.toBeInstanceOf(Error);
	});

	it("#given a run with only screen tools and one that also has a shell #when each starts #then only the screen-only run is told to open files on screen, and the sections are otherwise the same", async () => {
		// given
		const screenOnly = setup({ config: { mode: "local" }, answer: () => TREE });
		const withShell = setup({
			config: { mode: "local" },
			answer: () => TREE,
			active: ["cua_ui_tree", "cua_batch", "bash"],
		});
		// when
		const only = await screenOnly.start({ prompt: PROMPT, systemPrompt: SYSTEM });
		const shell = await withShell.start({ prompt: PROMPT, systemPrompt: SYSTEM });
		// then
		const lines = (prompt: string | undefined) => prompt?.split("\n") ?? [];
		expect(lines(only?.systemPrompt)).toContain(`- ${SCREEN_ONLY_LINE}`);
		expect(lines(shell?.systemPrompt)).toEqual(
			lines(only?.systemPrompt).filter((line) => line !== `- ${SCREEN_ONLY_LINE}`),
		);
	});

	it("#given a system prompt that already carries the cua section #when the next run starts #then the section is not added again", async () => {
		// given
		const { start } = setup({ config: { mode: "local" }, answer: () => TREE });
		const first = await start({ prompt: PROMPT, systemPrompt: SYSTEM });
		// when
		const second = await start({ prompt: PROMPT, systemPrompt: first?.systemPrompt ?? "" });
		// then
		expect(first?.systemPrompt?.split(`<${CUA_SECTION_TAG}>`)).toHaveLength(2);
		expect(second?.systemPrompt).toBeUndefined();
	});

	it("#given a run whose tools do not include cua_batch #when it starts #then it gets neither the section nor a tree, and nothing is read", async () => {
		// given
		const { start, calls } = setup({
			config: { mode: "localhost", localhost: { observeOnStart: true } },
			answer: () => TREE,
			active: ["read", "bash"],
		});
		// when
		const result = await start({ prompt: PROMPT, systemPrompt: SYSTEM });
		// then
		expect(result).toBeUndefined();
		expect(calls).toEqual([]);
	});

	it("#given a tree far longer than 3k tokens #when a run starts #then the message keeps its first lines within about 12,000 characters", async () => {
		// given
		const rows = Array.from({ length: 400 }, (_, row) => `[e${row + 1}] AXStaticText "Row ${row}" @20,${row} 40x10`);
		const text = ['Window "List" of BenchLab (pid 42), revision 1: 400 elements.', ...rows].join("\n");
		const { start } = setup({
			config: { mode: "localhost", localhost: { observeOnStart: true } },
			answer: () => ({ text, revision: 1, sparse: false }),
		});
		// when
		const result = await start({ prompt: PROMPT, systemPrompt: SYSTEM });
		// then
		const content = result?.message?.content;
		expect(typeof content === "string" && content.length <= 12_500).toBe(true);
		expect(content).toEqual(expect.stringContaining(`${rows[0]}\n`));
		expect(content).not.toEqual(expect.stringContaining(rows[399] ?? ""));
	});
});

describe("a sparse start tree", () => {
	it("#given a start tree the daemon reads as sparse #when a run starts #then a screenshot taken within 1 s follows the tree in the start message", async () => {
		// given
		const { start, calls } = setup({
			config: { mode: "localhost", localhost: { observeOnStart: true } },
			answer: (call) => (call.method === "screenshot" ? SHOT : SPARSE),
		});
		// when
		const result = await start({ prompt: PROMPT, systemPrompt: SYSTEM });
		// then
		expect(calls.map((call) => call.method)).toEqual(["ui_tree", "screenshot"]);
		expect(calls[1]?.timeoutMs).toBeLessThanOrEqual(1_000);
		expect(result?.message?.content).toEqual([
			{ type: "text", text: expect.stringContaining(SPARSE.text) },
			{ type: "image", data: SHOT.data_b64, mimeType: SHOT.mime },
		]);
	});

	it("#given a sparse start tree and a screenshot the daemon does not take in time #when a run starts #then the tree alone follows the prompt", async () => {
		// given
		const { start } = setup({
			config: { mode: "localhost", localhost: { observeOnStart: true } },
			answer: (call) => {
				if (call.method === "screenshot") {
					throw new CuaDaemonRequestTimeoutError("timed out after 1000 ms: screenshot");
				}
				return SPARSE;
			},
		});
		// when
		const result = await start({ prompt: PROMPT, systemPrompt: SYSTEM });
		// then
		expect(result?.message?.content).toEqual(expect.stringContaining(SPARSE.text));
	});
});

describe("warmStartTree", () => {
	it("#given a host the daemon cannot warm #when session start warms it #then the call carries its own wait and session start goes on", async () => {
		// given
		const { daemon, calls } = fakeDaemon(() => {
			throw new CuaDaemonRpcError("[cua daemon -32004] no accessibility");
		});
		// when
		const warmed = warmStartTree(createCuaClient(daemon), { kind: "localhost", background: false });
		// then
		await expect(warmed).resolves.toBeUndefined();
		expect(calls).toEqual([
			{ method: "warm", params: { target_kind: "localhost", background: false }, timeoutMs: expect.any(Number) },
		]);
	});
});

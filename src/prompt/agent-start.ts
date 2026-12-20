import type { CuaClient, Target } from "../cua/client.js";
import { isDaemonFailure } from "../cua/errors.js";
import type { BeforeAgentStartEvent, BeforeAgentStartEventResult } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import { DIALOG_ADVICE } from "../tools/batch.js";
import { treeText } from "../tools/ui-tree.js";

/** The custom message type of the accessibility tree a run starts with. */
export const START_TREE_TYPE = "cua-ui-tree";
/** How long a run's start waits for its tree before it goes on without one. */
export const START_TREE_TIMEOUT_MS = 400;
/** How long session start waits for the daemon to get the first tree read ready. */
export const WARM_TIMEOUT_MS = 3_000;
/** How long a run's start waits for the screenshot after a sparse tree before it goes on without one. */
export const START_SHOT_TIMEOUT_MS = 1_000;
// Each text in a line is clipped, so 150 elements in 12,000 characters stay near 3k tokens at most.
const START_TREE_NODES = 150;
const START_TREE_CHARS = 12_000;

/** The tag around the cua section of the system prompt. */
export const CUA_SECTION_TAG = "cua_tools";
/** The cua section's line about the tree a run starts with; only a run that reads one gets it. */
export const START_TREE_LINE =
	"When the screen's accessibility tree could be read as the task starts, it follows the task: act on its ids, and read the tree again only when it is missing or stale.";
const BATCH_LINE = "Do each screen's work in one batch script, and write no text between tool calls.";
const DONE_LINE =
	"Finish in the batch that makes the final submit: end it with `wait screen; done <final reply>` when you cannot know what will confirm it, else with expect checks and done. When these instructions ask you to finish by replying DONE (or another word or status), that word is the final reply: `wait screen; done DONE`. When an earlier call already made the final submit, send only `done DONE`: a `wait screen` then has nothing left to wait for and fails. The done line IS your final reply, so never send a separate final message after a batch that passed. If a step fails, a dialog stays open, or the end looks like another step of the task (buttons no step names came up, or much of the window changed), the run goes on and the result says why.";
/** The cua section's line for a run that offers no shell or file tool; a run that has one never gets it. */
export const SCREEN_ONLY_LINE =
	"This run has no shell, file or web tool, only these screen tools: read a file, log or page by opening it in an app on screen, never by a path alone.";
/** pi's built-in tools that reach files or a shell without the screen. */
const OFF_SCREEN_TOOLS: ReadonlySet<string> = new Set(["bash", "read", "edit", "write", "grep", "find", "ls"]);
const REPLY_LINE =
	"When you end with a text reply instead of done, reply with only the final word these instructions ask for, such as DONE, and nothing else (one short line when they ask for none).";

type StartContent = NonNullable<BeforeAgentStartEventResult["message"]>["content"];

export type AgentStartHandler = (
	event: Pick<BeforeAgentStartEvent, "systemPrompt"> &
		({ prompt: string; messageType?: "user" } | { messageType: "custom" }),
) => Promise<BeforeAgentStartEventResult | undefined>;

export interface AgentStartOptions {
	readonly manager: SandboxManager;
	readonly client: CuaClient;
	readonly platform: NodeJS.Platform;
	readonly activeTools: () => ReadonlyArray<string>;
}

/** The host whose tree each run starts with: in localhost mode on macOS with localhost.observeOnStart; else none. */
export function startTreeTarget(manager: SandboxManager, platform: NodeJS.Platform): Target | undefined {
	const observes = manager.mode === "localhost" && platform === "darwin" && manager.config.localhost.observeOnStart;
	return observes ? manager.resolveTarget() : undefined;
}

/** Get the daemon's first tree read ready, so a run's start tree fits in its wait; when that fails, the read pays. */
export async function warmStartTree(client: CuaClient, target: Target): Promise<void> {
	await unlessDaemonFails(client.warm(target, WARM_TIMEOUT_MS));
}

/**
 * While cua_batch is active, the cua section goes after the system prompt (a custom one drops the tools' prompt
 * guidelines), and the screen's tree follows the prompt when it is read in time, with a screenshot when it is sparse.
 */
export function createAgentStartHandler(options: AgentStartOptions): AgentStartHandler {
	const target = startTreeTarget(options.manager, options.platform);
	const host = options.manager.mode === "localhost" && options.platform === "darwin";
	const section = (screenOnly: boolean): string =>
		[
			`<${CUA_SECTION_TAG}>`,
			"Screen tasks with the cua tools:",
			...[
				...(target === undefined ? [] : [START_TREE_LINE]),
				...(screenOnly ? [SCREEN_ONLY_LINE] : []),
				BATCH_LINE,
				DONE_LINE,
				REPLY_LINE,
				...(host ? [DIALOG_ADVICE] : []),
			].map((line) => `- ${line}`),
			`</${CUA_SECTION_TAG}>`,
		].join("\n");
	return async (event) => {
		// Idle custom turns have no user prompt. Older Pi user events have no messageType.
		if (event.messageType === "custom") return undefined;
		const active = options.activeTools();
		if (!active.includes("cua_batch")) return undefined;
		const screenOnly = !active.some((name) => OFF_SCREEN_TOOLS.has(name));
		const content = target === undefined ? undefined : await startScreen(options.client, target, event.prompt);
		const prompt = event.systemPrompt.includes(`<${CUA_SECTION_TAG}>`)
			? {}
			: { systemPrompt: `${event.systemPrompt}\n\n${section(screenOnly)}` };
		const message =
			content === undefined ? {} : { message: { customType: START_TREE_TYPE, content, display: false } };
		return { ...prompt, ...message };
	};
}

/**
 * The screen as the task starts: its tree, read through cua_ui_tree's own path and front-app rules so its ids and
 * revision carry on, then a screenshot when the tree is sparse. A daemon failure leaves the tree to the model's
 * cua_ui_tree, which reports it, and a screenshot that fails leaves the tree alone.
 */
async function startScreen(client: CuaClient, target: Target, prompt: string): Promise<StartContent | undefined> {
	const read = { namedIn: prompt, maxNodes: START_TREE_NODES, timeoutMs: START_TREE_TIMEOUT_MS };
	const tree = await unlessDaemonFails(client.uiTree(target, read));
	if (tree === undefined) return undefined;
	const text = `The screen's accessibility tree as this task starts (its ids and revision hold):\n${clip(treeText(tree))}`;
	const shot = tree.sparse ? await unlessDaemonFails(client.screenshot(target, START_SHOT_TIMEOUT_MS)) : undefined;
	if (shot === undefined) return text;
	const follows = `The tree leaves out what the window shows, so a ${shot.width}x${shot.height} screenshot of the screen follows; pixel steps use its coordinates.`;
	return [
		{ type: "text", text: `${text}\n${follows}` },
		{ type: "image", data: shot.data, mimeType: shot.mimeType },
	];
}

/** What a daemon call answers, or undefined when the daemon fails; a later call of the model's reports that. */
async function unlessDaemonFails<T>(call: Promise<T>): Promise<T | undefined> {
	try {
		return await call;
	} catch (error) {
		if (isDaemonFailure(error)) return undefined;
		throw error;
	}
}

function clip(text: string): string {
	if (text.length <= START_TREE_CHARS) return text;
	const cut = text.lastIndexOf("\n", START_TREE_CHARS);
	return `${text.slice(0, cut)}\n(The list is cut here; reading the tree again lists the rest.)`;
}

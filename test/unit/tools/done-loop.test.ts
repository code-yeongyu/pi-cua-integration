import { type AgentMessage, type AgentTool, runAgentLoop } from "@earendil-works/pi-agent-core";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";

import type { ToolDefinition } from "../../../src/pi/index.js";
import { ActionGuard, REPEAT_SKIPPED } from "../../../src/tools/action-guard.js";
import { fakeDaemon, localhostTools } from "./localhost-tools.js";

const TREE = {
	text: 'Window "Form" of BenchLab (pid 42), revision 2: 4 elements; 1 changed',
	revision: 2,
	sparse: false,
};

function agentTool(tools: ReadonlyMap<string, ToolDefinition>, name: string): AgentTool {
	const tool = tools.get(name);
	if (tool === undefined) {
		throw new Error(`${name} is not registered`);
	}
	return {
		name: tool.name,
		label: tool.label,
		description: tool.description,
		parameters: tool.parameters,
		execute: (toolCallId, params, signal, onUpdate) =>
			tool.execute(toolCallId, params, signal, onUpdate, {} as never),
	};
}

function isMessage(message: AgentMessage): message is Message {
	return message.role === "user" || message.role === "assistant" || message.role === "toolResult";
}

describe("a call repeated in one message, in pi's agent loop", () => {
	it("#given a model that sends the same cua_batch twice in one message and once more in the next #when pi's loop runs them #then the daemon runs it once per message and the repeat is answered as skipped, not as an error", async () => {
		// given
		const { daemon, calls } = fakeDaemon(() => ({ steps: [{ ok: true, ms: 9 }], tree: TREE }));
		const guard = new ActionGuard();
		const tools = localhostTools(daemon, guard);
		const click = { script: "click 243,139; shot" };
		const faux = createFauxCore({});
		faux.setResponses([
			fauxAssistantMessage(
				[fauxToolCall("cua_batch", click, { id: "first" }), fauxToolCall("cua_batch", click, { id: "repeat" })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(fauxToolCall("cua_batch", click, { id: "next" }), { stopReason: "toolUse" }),
			fauxAssistantMessage(fauxText("DONE")),
		]);
		// when
		const messages = await runAgentLoop(
			[{ role: "user", content: [{ type: "text", text: "Click Export once." }], timestamp: 0 }],
			{ messages: [], tools: [agentTool(tools, "cua_batch")] },
			{ model: faux.getModel(), convertToLlm: (all) => all.filter(isMessage) },
			(event) => {
				if (event.type === "turn_start") guard.reset();
			},
			undefined,
			faux.streamSimple,
		);
		// then
		const results = messages.filter((message) => message.role === "toolResult");
		expect(calls.filter((call) => call.method === "batch")).toHaveLength(2);
		expect(results.map((result) => [result.toolCallId, result.isError])).toEqual([
			["first", false],
			["repeat", false],
			["next", false],
		]);
		expect(results[1]?.content).toEqual([{ type: "text", text: REPEAT_SKIPPED }]);
	});

	it("#given a model that sends cua_move with its coordinates as strings and again as numbers in one message #when pi's loop validates and runs them #then the pointer moves once", async () => {
		// given
		const { daemon, calls } = fakeDaemon(() => ({ ok: true }));
		const tools = localhostTools(daemon, new ActionGuard());
		const faux = createFauxCore({});
		faux.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("cua_move", { x: "108", y: "105" }, { id: "strings" }),
					fauxToolCall("cua_move", { x: 108, y: 105 }, { id: "numbers" }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage(fauxText("DONE")),
		]);
		// when
		await runAgentLoop(
			[{ role: "user", content: [{ type: "text", text: "Point at Actions." }], timestamp: 0 }],
			{ messages: [], tools: [agentTool(tools, "cua_move")] },
			{ model: faux.getModel(), convertToLlm: (all) => all.filter(isMessage) },
			() => undefined,
			undefined,
			faux.streamSimple,
		);
		// then
		expect(calls.map((call) => [call.method, call.params["x"], call.params["y"]])).toEqual([["move", 108, 105]]);
	});
});

describe("done in pi's agent loop", () => {
	it.each([
		{
			case: "every step passes",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: true, ms: 2 },
			],
			end: {},
			calls: 1,
			last: "toolResult",
		},
		{
			case: "its check misses",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: false, ms: 2, error: 'Expected "Status" ="Done", but no element matches.' },
			],
			end: {},
			calls: 2,
			last: "assistant",
		},
		{
			case: "its Sign up put a cookie banner over the form",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: true, ms: 2 },
			],
			end: { window_change: 0.658, new_buttons: ["Accept all", "Reject non-essential", "Manage choices"] },
			calls: 2,
			last: "assistant",
		},
		{
			case: "its Sign up showed the confirmation over 2% of the window",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: true, ms: 2 },
			],
			end: { window_change: 0.021 },
			calls: 1,
			last: "toolResult",
		},
	])(
		"#given a model whose batch ends in done and $case #when pi's loop runs it #then the run ends after the tool result only when everything passed and the end looks finished",
		async ({ steps, end, calls, last }) => {
			// given
			const { daemon } = fakeDaemon(() => ({ steps, tree: TREE, ...end }));
			const tools = localhostTools(daemon, new ActionGuard());
			const faux = createFauxCore({});
			faux.setResponses([
				fauxAssistantMessage(
					fauxToolCall("cua_batch", { script: 'press e2; expect "Status" = Done; done Submitted' }),
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage(fauxText("The status did not change, so I look again.")),
			]);
			// when
			const messages = await runAgentLoop(
				[{ role: "user", content: [{ type: "text", text: "Submit the form." }], timestamp: 0 }],
				{ messages: [], tools: [agentTool(tools, "cua_batch")] },
				{ model: faux.getModel(), convertToLlm: (all) => all.filter(isMessage) },
				() => undefined,
				undefined,
				faux.streamSimple,
			);
			// then
			expect(faux.state.callCount).toBe(calls);
			expect(messages.at(-1)?.role).toBe(last);
		},
	);
});

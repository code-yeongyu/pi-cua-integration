import { type AgentMessage, type AgentTool, runAgentLoop } from "@earendil-works/pi-agent-core";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";

import type { ToolDefinition } from "../../../src/pi/index.js";
import { ActionGuard } from "../../../src/tools/action-guard.js";
import { fakeDaemon, localhostTools } from "./localhost-tools.js";

const TREE = { text: 'Window "Form" of BenchLab (pid 42), revision 2: 4 elements; 1 changed', revision: 2 };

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

describe("done in pi's agent loop", () => {
	it.each([
		{
			case: "every step passes",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: true, ms: 2 },
			],
			calls: 1,
			last: "toolResult",
		},
		{
			case: "its check misses",
			steps: [
				{ ok: true, ms: 9 },
				{ ok: false, ms: 2, error: 'Expected "Status" ="Done", but no element matches.' },
			],
			calls: 2,
			last: "assistant",
		},
	])(
		"#given a model whose batch ends in done and $case #when pi's loop runs it #then the run ends after the tool result only when everything passed",
		async ({ steps, calls, last }) => {
			// given
			const { daemon } = fakeDaemon(() => ({ steps, tree: TREE }));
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

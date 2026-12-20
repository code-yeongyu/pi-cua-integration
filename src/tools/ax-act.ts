import { type Static, Type } from "typebox";

import type { BatchStep } from "../cua/batch.js";
import type { CuaClient } from "../cua/client.js";
import { CuaStepFailedError } from "../cua/errors.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { AxActionParam, axAction } from "./batch-steps.js";
import { DoneParam, finish } from "./done.js";
import { observationLines } from "./observation.js";

export const AxActParams = Type.Object(
	{
		id: Type.String({ description: "Element id from the latest accessibility tree, e.g. 'e12'." }),
		action: Type.Optional(AxActionParam),
		value: Type.Optional(Type.String({ description: "The value to set." })),
		app: Type.Optional(
			Type.String({
				description: "The app whose tree listed the id; default: the app of the latest accessibility tree.",
			}),
		),
		screenshot: Type.Optional(
			Type.Boolean({
				description:
					"Also return a screenshot once the screen settles (default false: the result lists what changed in the accessibility tree).",
			}),
		),
		done: DoneParam,
		sandbox: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export type AxActInput = Static<typeof AxActParams>;

export function createAxActTool(manager: SandboxManager, client: CuaClient, guard: ActionGuard): ToolDefinition {
	return defineTool({
		name: "cua_ax_act",
		label: "Cua: accessibility action",
		description:
			"Act on one element of the latest accessibility tree by id through the macOS accessibility API, without the pointer: press (the default), set with a value (a field's text, the pop-up or menu item to pick, on or off, a slider's number; on a row, its editable cell), focus, menu (its context menu), or select a table or outline row. For more than one action, send a batch script. It brings the tree's app to the front first only when localhost.background is false, and refuses an element whose role or name changed since the tree. Returns what changed in the tree, or all of a sheet or dialog the action opened, with ids; screenshot: true adds a screenshot.",
		parameters: AxActParams,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			return guard.run("cua_ax_act", async () => {
				const target = manager.resolveTarget(params.sandbox);
				const action = axAction(params.action, params.value);
				const step: BatchStep = { do: "ax_act", id: params.id, action, value: params.value };
				const result = await client.batch(target, {
					steps: [step],
					app: params.app,
					screenshot: params.screenshot ?? false,
				});
				const outcome = result.steps[0];
				if (outcome === undefined || !outcome.ok) {
					const failure = outcome?.error ?? "The action did not run.";
					throw new CuaStepFailedError([failure, ...observationLines(result)].join("\n"));
				}
				const lines = [outcome.detail, outcome.front].filter((line): line is string => line !== undefined);
				return finish(params.done, true, lines, result);
			});
		},
	});
}

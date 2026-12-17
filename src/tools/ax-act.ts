import { type Static, Type } from "typebox";

import type { BatchStep } from "../cua/batch.js";
import type { CuaClient } from "../cua/client.js";
import { CuaStepFailedError } from "../cua/errors.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { AxActionParam } from "./batch-steps.js";
import { observationLines, observationResult } from "./observation.js";

export const AxActParams = Type.Object(
	{
		id: Type.String({ description: "Element id from the latest cua_ui_tree, e.g. 'e12'." }),
		action: AxActionParam,
		value: Type.Optional(Type.String({ description: "The value for set_value." })),
		screenshot: Type.Optional(
			Type.Boolean({
				description:
					"Also return a screenshot once the screen settles (default false: the result lists what changed in the accessibility tree).",
			}),
		),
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
			"Act on an element from the latest cua_ui_tree by its id through the macOS accessibility API instead of the pointer and keyboard: press it, set_value (type into a text field, pick a pop-up or menu item by its title, turn a checkbox on or off, move a slider), focus it, show_menu, or select a table or outline row as a click would. On a row, focus and set_value act on its editable cell. It never moves the pointer; it brings the tree's app to the front first unless localhost.background is set, where it acts on background windows without taking the focus. The element must still have the role and name the tree listed. Returns what changed in the tree since, or all of a sheet or dialog the action opened, with ids for its buttons; screenshot: true adds a screenshot.",
		parameters: AxActParams,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			return guard.run("cua_ax_act", async () => {
				const target = manager.resolveTarget(params.sandbox);
				const step: BatchStep = { do: "ax_act", id: params.id, action: params.action, value: params.value };
				const result = await client.batch(target, { steps: [step], screenshot: params.screenshot ?? false });
				const outcome = result.steps[0];
				if (outcome === undefined || !outcome.ok) {
					const failure = outcome?.error ?? "The action did not run.";
					throw new CuaStepFailedError([failure, ...observationLines(result)].join("\n"));
				}
				const done = [outcome.detail, outcome.front].filter((line): line is string => line !== undefined);
				return observationResult(done, result);
			});
		},
	});
}

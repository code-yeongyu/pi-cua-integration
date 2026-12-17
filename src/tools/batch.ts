import { type Static, Type } from "typebox";

import type { BatchStep } from "../cua/batch.js";
import type { CuaClient } from "../cua/client.js";
import type { StepOutcome } from "../cua/responses.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { BatchStepParam, describeStep } from "./batch-steps.js";
import { observationResult } from "./observation.js";

export const BatchParams = Type.Object(
	{
		steps: Type.Array(BatchStepParam, {
			minItems: 1,
			maxItems: 32,
			description: "Steps to run in order; the batch stops at the first that fails or whose check misses.",
		}),
		app: Type.Optional(
			Type.String({
				description:
					"App whose window the accessibility steps read; default: the app of the latest cua_ui_tree, else the frontmost app.",
			}),
		),
		screenshot: Type.Optional(
			Type.Boolean({
				description:
					"Return a screenshot once the screen settles after the last step. Default: true when no step uses the accessibility tree; otherwise the result lists what changed in the tree instead.",
			}),
		),
		onDialog: Type.Optional(
			Type.Object(
				{
					press: Type.Union([Type.String(), Type.Array(Type.String(), { minItems: 1, maxItems: 8 })], {
						description: "The button to press, or several names: the first one the dialog offers is pressed.",
					}),
				},
				{
					additionalProperties: false,
					description:
						'macOS host: answer each sheet or alert that comes up during the batch with this button and go on, e.g. { press: "Don\'t Allow" } or { press: "Save" }. Without it, a dialog the next step does not name stops the batch and is listed with ids.',
				},
			),
		),
		sandbox: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export type BatchInput = Static<typeof BatchParams>;

export function createBatchTool(manager: SandboxManager, client: CuaClient, guard: ActionGuard): ToolDefinition {
	return defineTool({
		name: "cua_batch",
		label: "Cua: batch",
		description:
			"Run up to 32 steps in one call, in order, stopping at the first that fails or whose check misses: input actions (click, move, drag, type, key, scroll; pixels from the latest screenshot), ax_act on an element by id or by name and role, reorder a table's or list's rows into an order given by their names (it drags them one at a time and checks each drop in the accessibility tree), wait_for an element to appear (gone: true, to go) or for the screen to change, and expect checks on elements and values. On the macOS host a click, hover, drag, ax_act or reorder first brings its app to the front (unless localhost.background is set), and a sheet or alert that comes up stops the batch before the next step unless that step names an element in it or onDialog answers it; a stopped batch lists the dialog with ids. Returns one line per step, then what changed in the accessibility tree and/or a screenshot. Use it for a sequence you already know, such as filling a form and pressing its buttons or reordering a list and pressing Done.",
		parameters: BatchParams,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			return guard.run("cua_batch", async () => {
				const target = manager.resolveTarget(params.sandbox);
				const result = await client.batch(target, {
					steps: params.steps,
					app: params.app,
					screenshot: params.screenshot,
					onDialog: params.onDialog,
				});
				const failed = result.steps.findIndex((step) => !step.ok);
				if (failed >= 0) {
					guard.fail("cua_batch", `its step ${failed + 1} failed`);
				}
				return observationResult(describeRun(params.steps, result.steps), result);
			});
		},
	});
}

function describeRun(steps: ReadonlyArray<BatchStep>, outcomes: ReadonlyArray<StepOutcome>): string[] {
	const lines = steps.flatMap((step, index) => {
		const outcome = outcomes[index];
		return outcome === undefined ? [] : [`${index + 1}. ${describeStep(step)}: ${describeOutcome(outcome)}`];
	});
	const failed = outcomes.findIndex((outcome) => !outcome.ok);
	if (failed < 0) {
		return [`Ran all ${steps.length} steps.`, ...lines];
	}
	const skipped = steps.length - failed - 1;
	const rest = skipped > 0 ? [`The last ${skipped} step${skipped === 1 ? " was" : "s were"} not run.`] : [];
	return [`Stopped at step ${failed + 1} of ${steps.length}.`, ...lines, ...rest];
}

function describeOutcome(outcome: StepOutcome): string {
	const head = `${outcome.ok ? "ok" : "FAILED"} (${outcome.ms} ms)`;
	const said = outcome.ok ? outcome.detail : outcome.error;
	const notes = [said, outcome.front, ...outcome.answered.map((answer) => `Then ${answer}.`)].filter(
		(note): note is string => note !== undefined,
	);
	return notes.length === 0 ? head : `${head} - ${notes.join(" ")}`;
}

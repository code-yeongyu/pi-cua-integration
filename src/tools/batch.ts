import { type Static, Type } from "typebox";

import type { BatchStep, OnDialog } from "../cua/batch.js";
import type { CuaClient } from "../cua/client.js";
import { CuaScriptError } from "../cua/errors.js";
import type { StepOutcome } from "../cua/responses.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { parseScript } from "./batch-script.js";
import { BatchStepParam, batchStep, describeStep } from "./batch-steps.js";
import { type Done, DoneParam, finish } from "./done.js";

export const BatchParams = Type.Object(
	{
		script: Type.Optional(
			Type.String({ description: "The steps, one per line or separated by ';', as the description shows." }),
		),
		steps: Type.Optional(
			Type.Array(BatchStepParam, {
				minItems: 1,
				maxItems: 32,
				description: "The steps as JSON objects instead of a script.",
			}),
		),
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
		done: DoneParam,
		sandbox: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export type BatchInput = Static<typeof BatchParams>;

const DESCRIPTION = `Run up to 32 steps in one call, in order; it stops at the first that fails or whose check misses, and answers with one line per step, then what changed in the accessibility tree and/or a screenshot. Write the steps as script, one per line or separated by ';':
set e6 9; pick e8 Medium; press e2   (ids from cua_ui_tree; set: a field's text, the pop-up item, on/off, a number)
focus e4; menu e5; select e30   (keyboard focus, context menu, select a table row)
press button "Done"; set "Email" a@b.co   (a name in quotes, optionally after a role)
wait "Saved"; wait e9 gone; wait e3 = Done; wait sheet 5s; wait screen   (default 3s, at most 15s)
expect e3 = Ada; expect "Error" gone
reorder e2 Print slides, Test projector   (drags the list's rows into this order)
click 120,340; click 120,340 right x2 cmd; move 50,50; drag 10,10 200,200; scroll 400,300 -5   (pixels of the latest screenshot)
type hello world; key cmd+s; key Tab Return
app BenchLab; shot; ondialog Save, "Don't Save"   (the app to read; a screenshot at the end; buttons that answer each sheet or alert)
done Saved the form   (ends the batch that finishes the task, after expect checks: when every step passes, the run ends with this answer)
Finish in the batch that completes the task: end it with expect checks and done; its text is your final reply, so a required final word goes there (done DONE), and no reply follows. If the task says a prompt, alert or sheet will appear, answer it in the same batch with ondialog.
A value runs to the end of its step; quote it to keep a ';'. On the macOS host a click, hover, drag or element step first brings its app to the front unless localhost.background is set, and a sheet or alert that the next step does not name stops the batch and is listed with ids.`;

export function createBatchTool(manager: SandboxManager, client: CuaClient, guard: ActionGuard): ToolDefinition {
	return defineTool({
		name: "cua_batch",
		label: "Cua: batch",
		description: DESCRIPTION,
		promptGuidelines: [
			"Screen tasks: send the steps you can already name as one cua_batch script, and write no text between cua calls.",
			"Finish a screen task in its last cua_batch: check the outcome with expect steps, then end the script with done <one-line answer>; when every step passes, the run ends there. Otherwise reply in one short line.",
		],
		parameters: BatchParams,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			return guard.run("cua_batch", async () => {
				const batch = batchRequest(params);
				const target = manager.resolveTarget(params.sandbox);
				const result = await client.batch(target, batch);
				const failed = result.steps.findIndex((step) => !step.ok);
				if (failed >= 0) {
					guard.fail("cua_batch", `its step ${failed + 1} failed`);
				}
				const passed = failed < 0 && result.steps.length === batch.steps.length;
				return finish(batch.done, passed, describeRun(batch.steps, result.steps), result);
			});
		},
	});
}

interface BatchRequest {
	readonly steps: ReadonlyArray<BatchStep>;
	readonly app: string | undefined;
	readonly screenshot: boolean | undefined;
	readonly onDialog: OnDialog | undefined;
	readonly done: Done;
}

/** The batch a call asks for, from its script or its JSON steps; a script's app, shot, ondialog and done lines are options. */
function batchRequest(params: BatchInput): BatchRequest {
	if (params.script === undefined) {
		if (params.steps === undefined) {
			throw new CuaScriptError('Give the steps as script, such as "set e6 9; press e2". Nothing was run.');
		}
		return { steps: params.steps.map(batchStep), ...options(params, undefined) };
	}
	if (params.steps !== undefined) {
		throw new CuaScriptError("Give the steps either as script or as steps, not both. Nothing was run.");
	}
	const script = parseScript(params.script);
	return { steps: script.steps, ...options(params, script) };
}

function options(params: BatchInput, script: Omit<BatchRequest, "steps"> | undefined): Omit<BatchRequest, "steps"> {
	return {
		app: once("app", params.app, script?.app),
		screenshot: once("screenshot", params.screenshot, script?.screenshot),
		onDialog: once("onDialog", params.onDialog, script?.onDialog),
		done: once("done", params.done, script?.done),
	};
}

function once<T>(name: string, param: T | undefined, line: T | undefined): T | undefined {
	if (param !== undefined && line !== undefined) {
		throw new CuaScriptError(`${name} is set both as a parameter and in the script. Nothing was run.`);
	}
	return param ?? line;
}

function describeRun(steps: ReadonlyArray<BatchStep>, outcomes: ReadonlyArray<StepOutcome>): string[] {
	const lines = steps.flatMap((step, index) => {
		const outcome = outcomes[index];
		return outcome === undefined ? [] : [`${index + 1}. ${describeOutcome(step, outcome)}`];
	});
	const failed = outcomes.findIndex((outcome) => !outcome.ok);
	if (failed < 0) {
		return [`Ran all ${steps.length} steps.`, ...lines];
	}
	const skipped = steps.length - failed - 1;
	const rest = skipped > 0 ? [`The last ${skipped} step${skipped === 1 ? " was" : "s were"} not run.`] : [];
	return [`Stopped at step ${failed + 1} of ${steps.length}.`, ...lines, ...rest];
}

/** A passed step's line says what it did (else names it), a failed step's names it and why; then what else happened. */
function describeOutcome(step: BatchStep, outcome: StepOutcome): string {
	const said = outcome.ok
		? (outcome.detail ?? `${describeStep(step)}: ok`)
		: `${describeStep(step)}: FAILED - ${outcome.error}`;
	const notes = [outcome.front, ...outcome.answered.map((answer) => `Then ${answer}.`)].filter(
		(note): note is string => note !== undefined,
	);
	return [said, ...notes].join(" ");
}

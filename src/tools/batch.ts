import { type Static, Type } from "typebox";

import type { BatchStep, OnDialog } from "../cua/batch.js";
import type { CuaClient } from "../cua/client.js";
import { CuaScriptError } from "../cua/errors.js";
import type { BatchResult, StepOutcome } from "../cua/responses.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { parseScript } from "./batch-script.js";
import { batchStep, BatchStepParam, describeStep } from "./batch-steps.js";
import { type Done, DoneParam, finish } from "./done.js";

export const BatchParams = Type.Object(
	{
		script: Type.Optional(
			Type.String({ description: "The steps, one per line or separated by ';', as the description shows." }),
		),
		steps: Type.Optional(
			Type.Array(BatchStepParam, {
				minItems: 1,
				maxItems: 64,
				description: "The steps as JSON objects instead of a script.",
			}),
		),
		app: Type.Optional(
			Type.String({
				description:
					"App whose window the accessibility steps read; default: the app of the latest accessibility tree, else the frontmost app.",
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
		ondialog: Type.Optional(
			Type.Union([Type.String(), Type.Array(Type.String(), { minItems: 1, maxItems: 8 })], {
				description: "The script's spelling of onDialog: the button to press, or several names.",
			}),
		),
		done: DoneParam,
		sandbox: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export type BatchInput = Static<typeof BatchParams>;

/** How a batch answers a dialog the task announces, as this tool's description and the cua system section teach it. */
export const DIALOG_ADVICE =
	"If the task mentions a prompt, permission request, or unsaved-changes question, add `ondialog <answer>` to the batch before it appears.";

const DESCRIPTION = `Run up to 64 steps in one call, in order; it stops at the first that fails or whose check misses, and answers with one line per step, then what changed in the accessibility tree and/or a screenshot. Write the steps as script, one per line or separated by ';':
set e6 9; pick e8 Medium; press e2   (ids from the accessibility tree; set: a field's text, the pop-up item, on/off, a number)
focus e4; menu e5; select e30   (keyboard focus, context menu, select a table row)
press button "Done"; set "Email" a@b.co   (a name in quotes, optionally after a role)
wait "Saved"; wait e9 gone; wait e3 = Done; wait sheet 5s; wait screen; wait 1s   (default 3s, at most 15s; name what you wait for: a time alone only waits until the screen settles)
expect e3 = Ada; expect "Error" gone
reorder e2 Print slides, Test projector   (drags the list's rows into this order)
click 120,340; click 120,340 right x2 cmd; move 50,50 1.5s; drag 10,10 200,200; scroll 400,300 -5   (pixels of the latest screenshot; a move's time rests the pointer there, as a tooltip needs)
type hello world; key cmd+s; key Tab Return
app BenchLab; shot; ondialog Save, "Don't Save"   (the app to read, and after a step the app the next steps act in; a screenshot at the end; buttons that answer each sheet or alert)
done DONE   (ends the run with this final reply when every step passes)
Finish in the batch that makes the final submit: end it with \`wait screen; done DONE\` (or done <final reply>) when you cannot know what confirms it, else with expect checks and done; when an earlier call already made the final submit, a script of only \`done DONE\` ends the run (a \`wait screen\` then has nothing left to wait for and fails). The done text is your final reply, so no reply follows. If a step fails, a dialog stays open, buttons no step names come up or much of the window changes, the run goes on and the result says why. ${DIALOG_ADVICE}
A value runs to the end of its step; quote it to keep a ';'. On the macOS host input stays in the background (no app comes to the front, a hover borrows the user's pointer until the batch answers, keys go to the app input last went to) unless localhost.background is false, and a sheet or alert that the next step does not name stops the batch and is listed with ids.`;

export function createBatchTool(manager: SandboxManager, client: CuaClient, guard: ActionGuard): ToolDefinition {
	return defineTool({
		name: "cua_batch",
		label: "Cua: batch",
		description: DESCRIPTION,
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
				return finish(batch.done, passed, describeRun(batch.steps, result), result);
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
		// A `shot` line asks for the screenshot outright, so it wins over a screenshot parameter left false.
		screenshot: script?.screenshot ?? params.screenshot,
		onDialog: once(
			"onDialog",
			params.onDialog ?? (params.ondialog === undefined ? undefined : { press: params.ondialog }),
			script?.onDialog,
		),
		done: once("done", params.done, script?.done),
	};
}

function once<T>(name: string, param: T | undefined, line: T | undefined): T | undefined {
	if (param !== undefined && line !== undefined && JSON.stringify(param) !== JSON.stringify(line)) {
		throw new CuaScriptError(`${name} is set to different values as a parameter and in the script. Nothing was run.`);
	}
	return param ?? line;
}

/** One line per step that ran, led by how the batch ended and, when a dialog is left open, the ondialog line to add. */
function describeRun(steps: ReadonlyArray<BatchStep>, result: BatchResult): string[] {
	const lines = steps.flatMap((step, index) => {
		const outcome = result.steps[index];
		return outcome === undefined ? [] : [`${index + 1}. ${describeOutcome(step, outcome)}`];
	});
	const failed = result.steps.findIndex((outcome) => !outcome.ok);
	const advice = dialogAdvice(result.dialogAnswers);
	if (failed < 0) {
		return [
			`Ran all ${steps.length} steps${advice === undefined ? "." : `, then a dialog came up: ${advice}`}`,
			...lines,
		];
	}
	const skipped = steps.length - failed - 1;
	const rest = skipped > 0 ? [`The last ${skipped} step${skipped === 1 ? " was" : "s were"} not run.`] : [];
	const stopped = `Stopped at step ${failed + 1} of ${steps.length}`;
	return [advice === undefined ? `${stopped}.` : `${stopped} by a dialog: ${advice}`, ...lines, ...rest];
}

/** The ondialog line that answers the dialog left open, or the lines to choose from when it is not a permission request. */
function dialogAdvice(answers: ReadonlyArray<string>): string | undefined {
	const lines = answers.map((name) => `\`ondialog ${scriptName(name)}\``);
	if (lines.length === 0) {
		return undefined;
	}
	return `add ${lines.length === 1 ? lines.join("") : `one of ${lines.join(", ")}`} to the batch before it appears.`;
}

/** A button name as a script line names it: with straight quotes, and quoted when a comma or ';' would cut it. */
function scriptName(name: string): string {
	const plain = name.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
	return /[,;]|^["']/.test(plain) ? JSON.stringify(plain) : plain;
}

/**
 * A passed step's line says what it did (else names it), a failed step's names it and why; a dialog on_dialog answered
 * before the first step comes first, what else happened after.
 */
function describeOutcome(step: BatchStep, outcome: StepOutcome): string {
	const said = outcome.ok
		? (outcome.detail ?? `${describeStep(step)}: ok`)
		: `${describeStep(step)}: FAILED - ${outcome.error}`;
	const notes = [outcome.front, ...outcome.answered.map((answer) => `Then ${answer}.`)].filter(
		(note): note is string => note !== undefined,
	);
	return [...outcome.before.map((answer) => `First ${answer}.`), said, ...notes].join(" ");
}

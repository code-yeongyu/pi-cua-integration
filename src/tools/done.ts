import { Type } from "typebox";

import type { BatchResult } from "../cua/responses.js";
import type { AgentToolResult } from "../pi/index.js";
import { observationResult } from "./observation.js";

/**
 * The share of the window that may change after the last step of a call that ends the run. A larger change may be a
 * step of the task still to take: on BenchLab's IR-04 the first Sign up put a cookie banner over 66% of the window
 * instead of signing up, and the sign-up itself changed 2%.
 */
export const DONE_MAX_WINDOW_CHANGE = 0.35;

export const DoneParam = Type.Optional(
	Type.Union([Type.Boolean(), Type.String()], {
		description: `true, or the final reply (DONE when the instructions ask for that word), when this call finishes the task: the run ends with it, without another turn, when every step passes and the end does not look like another step of the task: no dialog left open, no button come up that no step names, and less than ${DONE_MAX_WINDOW_CHANGE * 100}% of the window changed after the last step.`,
	}),
);

export type Done = boolean | string | undefined;

export function endsRun(done: Done): done is true | string {
	return done !== undefined && done !== false;
}

/** A call that may end the run settles a screenshot after its last step, which the window's change is measured on. */
export function doneScreenshot(done: Done, screenshot: boolean | undefined): boolean | undefined {
	return endsRun(done) ? true : screenshot;
}

/**
 * A call's result; with done, it ends the run (pi's terminate) when everything passed and the end does not look like
 * another step of the task, and reads as the final reply: its text first, led by the answer itself (`DONE` for
 * `done DONE`), or `Done.` for true. Otherwise it says why the task goes on.
 */
export function finish(
	done: Done,
	passed: boolean,
	lines: ReadonlyArray<string>,
	result: BatchResult,
): AgentToolResult<undefined> {
	if (!endsRun(done)) {
		return observationResult(lines, result);
	}
	const why = unfinished(passed, result);
	if (why !== undefined) {
		return observationResult([...lines, `Not done: ${why}, so the task goes on.`], result);
	}
	const ended = observationResult([done === true ? "Done." : done, ...lines], result);
	const text = ended.content.filter((part) => part.type === "text");
	return { ...ended, content: [...text, ...ended.content.filter((part) => part.type !== "text")], terminate: true };
}

function unfinished(passed: boolean, result: BatchResult): string | undefined {
	if (!passed) {
		return "a step failed";
	}
	if (result.dialog !== undefined) {
		return `${result.dialog} is open`;
	}
	if (result.newButtons.length > 0) {
		const names = result.newButtons.map((name) => JSON.stringify(name)).join(", ");
		return result.newButtons.length === 1
			? `the button ${names} came up and no step names it`
			: `the buttons ${names} came up and no step names them`;
	}
	if (result.windowChange !== undefined && result.windowChange >= DONE_MAX_WINDOW_CHANGE) {
		return `${Math.round(result.windowChange * 100)}% of the window changed after the last step`;
	}
	return undefined;
}

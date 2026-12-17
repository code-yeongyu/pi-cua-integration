import { Type } from "typebox";

import type { BatchResult } from "../cua/responses.js";
import type { AgentToolResult } from "../pi/index.js";
import { observationResult } from "./observation.js";

export const DoneParam = Type.Optional(
	Type.Union([Type.Boolean(), Type.String()], {
		description:
			"true, or the one-line answer, when this call finishes the task: if every step passes and no dialog is left open, the run ends with this result as the reply, without another turn.",
	}),
);

export type Done = boolean | string | undefined;

/**
 * A call's result; with done, it ends the run (pi's terminate) when everything passed and no dialog is open, led by
 * `Done: <answer>` as a final reply would be, and otherwise says why the task goes on.
 */
export function finish(
	done: Done,
	passed: boolean,
	lines: ReadonlyArray<string>,
	result: BatchResult,
): AgentToolResult<undefined> {
	if (done === undefined || done === false) {
		return observationResult(lines, result);
	}
	if (!passed || result.dialog !== undefined) {
		const why = passed ? `${result.dialog} is open` : "a step failed";
		return observationResult([...lines, `Not done: ${why}, so the task goes on.`], result);
	}
	return { ...observationResult([done === true ? "Done." : `Done: ${done}`, ...lines], result), terminate: true };
}

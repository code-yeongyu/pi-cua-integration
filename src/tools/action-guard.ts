import { isDeepStrictEqual } from "node:util";

import { CuaActionSkippedError, errorMessage } from "../cua/errors.js";
import type { ToolDefinition } from "../pi/index.js";
import { textResult } from "./result.js";

export const REPEAT_SKIPPED = "Skipped: same call as the previous one in this message.";

/**
 * Stops the rest of one assistant message's cua actions once one of them fails, and skips a call that repeats an
 * earlier one of the message.
 *
 * Pi and Senpi still run a message's remaining tool calls after one fails, so a failed click would
 * let the next cua_type or cua_key land in whatever window happens to have focus. Reset it when a
 * turn starts: the model has seen the failure by then. A model sometimes sends the same call twice in one message;
 * the second would repeat its action, such as a second click on a button meant to be clicked once.
 */
export class ActionGuard {
	#failure: string | undefined;
	#calls: Array<{ readonly tool: string; readonly params: unknown }> = [];

	reset(): void {
		this.#failure = undefined;
		this.#calls = [];
	}

	async run<T>(tool: string, action: () => Promise<T>): Promise<T> {
		if (this.#failure !== undefined) {
			throw new CuaActionSkippedError(
				`${tool} was not run: ${this.#failure} Take a screenshot and continue from what it shows.`,
			);
		}
		try {
			return await action();
		} catch (error) {
			this.fail(tool, errorMessage(error));
			throw error;
		}
	}

	/** Skip the rest of this message's actions after a failure that a tool reports in its result instead of throwing. */
	fail(tool: string, reason: string): void {
		this.#failure = `${tool} failed earlier in this message (${reason}).`;
	}

	/** Whether this message already made the same call; the first time, it is noted. */
	repeats(tool: string, params: unknown): boolean {
		if (this.#calls.some((call) => call.tool === tool && isDeepStrictEqual(call.params, params))) {
			return true;
		}
		this.#calls.push({ tool, params });
		return false;
	}
}

/** A tool that answers a repeat of an earlier call of its message with REPEAT_SKIPPED instead of running it. */
export function skippingRepeats(tool: ToolDefinition, guard: ActionGuard): ToolDefinition {
	return {
		...tool,
		execute: (toolCallId, params, signal, onUpdate, ctx) =>
			guard.repeats(tool.name, params)
				? Promise.resolve(textResult(REPEAT_SKIPPED))
				: tool.execute(toolCallId, params, signal, onUpdate, ctx),
	};
}

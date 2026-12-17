import { CuaActionSkippedError, errorMessage } from "../cua/errors.js";

/**
 * Stops the rest of one assistant message's cua actions once one of them fails.
 *
 * Pi and Senpi still run a message's remaining tool calls after one fails, so a failed click would
 * let the next cua_type or cua_key land in whatever window happens to have focus. Reset it when a
 * turn starts: the model has seen the failure by then.
 */
export class ActionGuard {
	#failure: string | undefined;

	reset(): void {
		this.#failure = undefined;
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
			this.#failure = `${tool} failed earlier in this message (${errorMessage(error)}).`;
			throw error;
		}
	}
}

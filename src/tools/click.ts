import { type Static, Type } from "typebox";

import type { CuaClient } from "../cua/client.js";
import { CuaStepFailedError } from "../cua/errors.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { DoneParam, endsRun, finish } from "./done.js";
import { observationLines } from "./observation.js";
import { actionResult, ScreenshotAfterParam, wantsScreenshot } from "./screenshot-after.js";

export const MouseButtonParam = Type.Union([Type.Literal("left"), Type.Literal("right"), Type.Literal("middle")], {
	description: "Mouse button. Default left.",
});

export const ModifiersParam = Type.Array(
	Type.Union([Type.Literal("shift"), Type.Literal("ctrl"), Type.Literal("alt"), Type.Literal("cmd")]),
	{
		description:
			"Keys held during the click, e.g. ['shift'] to extend a selection or ['cmd'] to add to one on macOS. cmd is Command on macOS and the Super/Windows key elsewhere.",
	},
);

export const ClickParams = Type.Object(
	{
		x: Type.Integer({ description: "X pixel in the latest screenshot." }),
		y: Type.Integer({ description: "Y pixel in the latest screenshot." }),
		button: Type.Optional(MouseButtonParam),
		clicks: Type.Optional(Type.Integer({ description: "Number of clicks (1=single, 2=double, 3=triple)." })),
		modifiers: Type.Optional(ModifiersParam),
		screenshot: ScreenshotAfterParam,
		done: DoneParam,
		sandbox: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export type ClickInput = Static<typeof ClickParams>;

export function createClickTool(manager: SandboxManager, client: CuaClient, guard: ActionGuard): ToolDefinition {
	return defineTool({
		name: "cua_click",
		label: "Cua: click",
		description:
			"Click at the given (x, y) on the current Cua target. Returns a screenshot once the screen settles unless screenshot is false. With done, a click that finishes the task ends the run.",
		parameters: ClickParams,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			return guard.run("cua_click", async () => {
				const target = manager.resolveTarget(params.sandbox);
				const click = {
					x: params.x,
					y: params.y,
					button: params.button ?? "left",
					clicks: params.clicks ?? 1,
					modifiers: params.modifiers ?? [],
				};
				const verb = params.clicks === 2 ? "double-click" : params.clicks === 3 ? "triple-click" : "click";
				const held = params.modifiers?.length ? ` with ${params.modifiers.join("+")}` : "";
				const summary = `${click.button} ${verb}${held} at (${params.x}, ${params.y}).`;
				if (endsRun(params.done)) {
					// A click that may end the run is a one-step batch, whose end done is checked against.
					const result = await client.batch(target, { steps: [{ do: "click", ...click }], screenshot: true });
					const outcome = result.steps[0];
					if (outcome === undefined || !outcome.ok) {
						const failure = outcome?.error ?? "The click did not run.";
						throw new CuaStepFailedError([failure, ...observationLines(result)].join("\n"));
					}
					const lines = [summary, outcome.front].filter((line): line is string => line !== undefined);
					return finish(params.done, true, lines, result);
				}
				const after = await client.click(target, { ...click, screenshot: wantsScreenshot(params.screenshot) });
				return actionResult(summary, after);
			});
		},
	});
}

import { type Static, Type } from "typebox";

import type { CuaClient } from "../cua/client.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { actionResult, ScreenshotAfterParam, wantsScreenshot } from "./screenshot-after.js";

export const ClickParams = Type.Object(
	{
		x: Type.Integer({ description: "X pixel in the latest screenshot." }),
		y: Type.Integer({ description: "Y pixel in the latest screenshot." }),
		button: Type.Optional(
			Type.Union([Type.Literal("left"), Type.Literal("right"), Type.Literal("middle")], {
				description: "Mouse button. Default left.",
			}),
		),
		clicks: Type.Optional(Type.Integer({ description: "Number of clicks (1=single, 2=double, 3=triple)." })),
		screenshot: ScreenshotAfterParam,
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
			"Click at the given (x, y) on the current Cua target. Returns a screenshot once the screen settles unless screenshot is false.",
		parameters: ClickParams,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			return guard.run("cua_click", async () => {
				const target = manager.resolveTarget(params.sandbox);
				const after = await client.click(target, {
					x: params.x,
					y: params.y,
					button: params.button ?? "left",
					clicks: params.clicks ?? 1,
					screenshot: wantsScreenshot(params.screenshot),
				});
				const verb = params.clicks === 2 ? "double-click" : params.clicks === 3 ? "triple-click" : "click";
				return actionResult(`${params.button ?? "left"} ${verb} at (${params.x}, ${params.y}).`, after);
			});
		},
	});
}

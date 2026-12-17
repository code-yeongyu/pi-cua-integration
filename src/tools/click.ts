import { type Static, Type } from "typebox";

import type { CuaClient } from "../cua/client.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { textResult } from "./result.js";

export const ClickParams = Type.Object(
	{
		x: Type.Integer({ description: "X pixel in the latest cua_screenshot image." }),
		y: Type.Integer({ description: "Y pixel in the latest cua_screenshot image." }),
		button: Type.Optional(
			Type.Union([Type.Literal("left"), Type.Literal("right"), Type.Literal("middle")], {
				description: "Mouse button. Default left.",
			}),
		),
		clicks: Type.Optional(Type.Integer({ description: "Number of clicks (1=single, 2=double, 3=triple)." })),
		sandbox: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export type ClickInput = Static<typeof ClickParams>;

export function createClickTool(manager: SandboxManager, client: CuaClient, guard: ActionGuard): ToolDefinition {
	return defineTool({
		name: "cua_click",
		label: "Cua: click",
		description: "Click at the given (x, y) on the current Cua target.",
		parameters: ClickParams,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			return guard.run("cua_click", async () => {
				const target = manager.resolveTarget(params.sandbox);
				await client.click(target, {
					x: params.x,
					y: params.y,
					button: params.button ?? "left",
					clicks: params.clicks ?? 1,
				});
				const verb = params.clicks === 2 ? "double-click" : params.clicks === 3 ? "triple-click" : "click";
				return textResult(`${params.button ?? "left"} ${verb} at (${params.x}, ${params.y}).`);
			});
		},
	});
}

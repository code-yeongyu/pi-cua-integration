import { type Static, Type } from "typebox";

import type { CuaClient } from "../cua/client.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { actionResult, ScreenshotAfterParam, wantsScreenshot } from "./screenshot-after.js";

export const ScrollParams = Type.Object(
	{
		x: Type.Integer({ description: "X pixel in the latest screenshot where the scroll originates." }),
		y: Type.Integer({ description: "Y pixel in the latest screenshot where the scroll originates." }),
		dx: Type.Optional(Type.Integer({ description: "Horizontal wheel delta. Positive values scroll right." })),
		dy: Type.Optional(Type.Integer({ description: "Vertical wheel delta. Negative values scroll down." })),
		scrollX: Type.Optional(Type.Integer({ description: "Alias for dx. Positive values scroll right." })),
		scrollY: Type.Optional(Type.Integer({ description: "Alias for dy. Negative values scroll down." })),
		screenshot: ScreenshotAfterParam,
		sandbox: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export type ScrollInput = Static<typeof ScrollParams>;

export function createScrollTool(manager: SandboxManager, client: CuaClient, guard: ActionGuard): ToolDefinition {
	return defineTool({
		name: "cua_scroll",
		label: "Cua: scroll",
		description:
			"Scroll at the given coordinates on the current Cua target. Returns a screenshot once the screen settles unless screenshot is false.",
		parameters: ScrollParams,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			return guard.run("cua_scroll", async () => {
				const target = manager.resolveTarget(params.sandbox);
				const scrollX = params.dx ?? params.scrollX ?? 0;
				const scrollY = params.dy ?? params.scrollY ?? 0;
				const after = await client.scroll(target, {
					x: params.x,
					y: params.y,
					scrollX,
					scrollY,
					screenshot: wantsScreenshot(params.screenshot),
				});
				return actionResult(`Scrolled (${scrollX}, ${scrollY}) at (${params.x}, ${params.y}).`, after);
			});
		},
	});
}

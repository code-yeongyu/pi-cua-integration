import { type Static, Type } from "typebox";

import type { CuaClient } from "../cua/client.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { actionResult, ScreenshotAfterParam, wantsScreenshot } from "./screenshot-after.js";

export const MoveParams = Type.Object(
	{
		x: Type.Integer({ description: "X pixel in the latest screenshot." }),
		y: Type.Integer({ description: "Y pixel in the latest screenshot." }),
		screenshot: ScreenshotAfterParam,
		sandbox: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export type MoveInput = Static<typeof MoveParams>;

export function createMoveTool(manager: SandboxManager, client: CuaClient, guard: ActionGuard): ToolDefinition {
	return defineTool({
		name: "cua_move",
		label: "Cua: move pointer",
		description:
			"Move the pointer to (x, y) without clicking, to hover: reveal toolbars, tooltips or menus that open on hover. On a macOS host in the background (localhost.background) it borrows the user's pointer: it rests there until the app shows a tooltip or menu (at most 2 s), the screenshot is taken, and the pointer goes back to where the user left it, so what the hover showed goes away again. To click something a hover shows, hover and click in one cua_batch (`move 120,40; click 300,90`). Refused when another window covers the point. Returns a screenshot once the screen settles unless screenshot is false.",
		parameters: MoveParams,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			return guard.run("cua_move", async () => {
				const target = manager.resolveTarget(params.sandbox);
				const after = await client.move(target, {
					x: params.x,
					y: params.y,
					screenshot: wantsScreenshot(params.screenshot),
				});
				return actionResult(`Moved the pointer to (${params.x}, ${params.y}).`, after);
			});
		},
	});
}

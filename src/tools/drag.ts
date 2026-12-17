import { type Static, Type } from "typebox";

import type { CuaClient } from "../cua/client.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { actionResult, ScreenshotAfterParam, wantsScreenshot } from "./screenshot-after.js";

export function pointParam(end: "start" | "end") {
	return Type.Object(
		{
			x: Type.Integer({ description: `X pixel of the ${end} point in the latest screenshot.` }),
			y: Type.Integer({ description: `Y pixel of the ${end} point in the latest screenshot.` }),
		},
		{ additionalProperties: false },
	);
}

export const DragParams = Type.Object(
	{
		from: pointParam("start"),
		to: pointParam("end"),
		screenshot: ScreenshotAfterParam,
		sandbox: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export type DragInput = Static<typeof DragParams>;

export function createDragTool(manager: SandboxManager, client: CuaClient, guard: ActionGuard): ToolDefinition {
	return defineTool({
		name: "cua_drag",
		label: "Cua: drag",
		description:
			"Drag with the left mouse button: press at from, move to to in small steps, release there. Use it to move sliders, windows or files, select text, or reorder items where the accessibility tree has no rows; on the macOS host, cua_batch's reorder step puts a list's rows in order in one call and checks each drop. Returns a screenshot once the screen settles unless screenshot is false.",
		parameters: DragParams,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			return guard.run("cua_drag", async () => {
				const target = manager.resolveTarget(params.sandbox);
				const after = await client.drag(target, {
					from: params.from,
					to: params.to,
					screenshot: wantsScreenshot(params.screenshot),
				});
				const { from, to } = params;
				return actionResult(`Dragged from (${from.x}, ${from.y}) to (${to.x}, ${to.y}).`, after);
			});
		},
	});
}

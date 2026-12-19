import { type Static, Type } from "typebox";

import type { CuaClient } from "../cua/client.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { actionResult, ScreenshotAfterParam, wantsScreenshot } from "./screenshot-after.js";

export const TypeParams = Type.Object(
	{
		text: Type.String({ description: "Text to type into the active surface." }),
		screenshot: ScreenshotAfterParam,
		sandbox: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export type TypeInput = Static<typeof TypeParams>;

export function createTypeTool(manager: SandboxManager, client: CuaClient, guard: ActionGuard): ToolDefinition {
	return defineTool({
		name: "cua_type",
		label: "Cua: type text",
		description:
			"Type a string into the active surface of the current Cua target; on a macOS host in the background (localhost.background), into the focused field of the app input last went to. Returns a screenshot once the screen settles unless screenshot is false.",
		parameters: TypeParams,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			return guard.run("cua_type", async () => {
				const target = manager.resolveTarget(params.sandbox);
				const after = await client.type(target, {
					text: params.text,
					screenshot: wantsScreenshot(params.screenshot),
				});
				const length = params.text.length;
				return actionResult(`Typed ${length} character${length === 1 ? "" : "s"}.`, after);
			});
		},
	});
}

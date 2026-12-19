import { type Static, Type } from "typebox";

import type { CuaClient } from "../cua/client.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import type { ActionGuard } from "./action-guard.js";
import { actionResult, ScreenshotAfterParam, wantsScreenshot } from "./screenshot-after.js";

export const KeyParams = Type.Object(
	{
		keys: Type.Union(
			[
				Type.String({
					description:
						"Single key or chord, e.g. 'Return', 'ctrl+s'. Cua maps these to pynput Key/KeyCode values.",
				}),
				Type.Array(Type.String(), {
					description: "Sequence of key chords to press in order.",
				}),
			],
			{
				description: "Either a single key/chord string or an array of chord strings to press in order.",
			},
		),
		screenshot: ScreenshotAfterParam,
		sandbox: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export type KeyInput = Static<typeof KeyParams>;

export function createKeyTool(manager: SandboxManager, client: CuaClient, guard: ActionGuard): ToolDefinition {
	return defineTool({
		name: "cua_key",
		label: "Cua: key press",
		description:
			"Press one or more key chords on the current Cua target; on a macOS host in the background (localhost.background), in the app input last went to, once its window is proven key. Returns a screenshot once the screen settles unless screenshot is false.",
		parameters: KeyParams,
		executionMode: "sequential",
		async execute(_toolCallId, params) {
			return guard.run("cua_key", async () => {
				const target = manager.resolveTarget(params.sandbox);
				const after = await client.key(target, {
					keys: params.keys,
					screenshot: wantsScreenshot(params.screenshot),
				});
				const summary = Array.isArray(params.keys) ? params.keys.join(", ") : params.keys;
				return actionResult(`Pressed: ${summary}.`, after);
			});
		},
	});
}

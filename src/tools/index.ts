import type { CuaClient } from "../cua/client.js";
import type { ExtensionAPI, ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";

import { type ActionGuard, skippingRepeats } from "./action-guard.js";
import { createAxActTool } from "./ax-act.js";
import { createBatchTool } from "./batch.js";
import { createClickTool } from "./click.js";
import { createDragTool } from "./drag.js";
import { createKeyTool } from "./key.js";
import { createMoveTool } from "./move.js";
import { createSandboxListTool } from "./sandbox-list.js";
import { createSandboxStartTool } from "./sandbox-start.js";
import { createSandboxStopTool } from "./sandbox-stop.js";
import { createScreenshotTool } from "./screenshot.js";
import { createScrollTool } from "./scroll.js";
import { createTypeTool } from "./type-text.js";
import { createUiTreeTool } from "./ui-tree.js";

export interface ToolRegistrationOptions {
	readonly manager: SandboxManager;
	readonly client: CuaClient;
	readonly guard: ActionGuard;
}

export function buildAllTools(options: ToolRegistrationOptions): ReadonlyArray<ToolDefinition> {
	const { manager, client, guard } = options;
	return [
		createSandboxStartTool(manager, guard),
		createSandboxStopTool(manager, guard),
		createSandboxListTool(manager),
		createScreenshotTool(manager, client),
		createClickTool(manager, client, guard),
		createMoveTool(manager, client, guard),
		createDragTool(manager, client, guard),
		createTypeTool(manager, client, guard),
		createKeyTool(manager, client, guard),
		createScrollTool(manager, client, guard),
		createUiTreeTool(manager, client),
		createAxActTool(manager, client, guard),
		createBatchTool(manager, client, guard),
	].map((tool) => skippingRepeats(tool, guard));
}

export function registerAllTools(pi: ExtensionAPI, options: ToolRegistrationOptions): void {
	for (const tool of buildAllTools(options)) {
		pi.registerTool(tool);
	}
}

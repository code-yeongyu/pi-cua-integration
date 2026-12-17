import { unreachable } from "../cua/errors.js";
import type { BatchResult, BatchScreen } from "../cua/responses.js";
import type { AgentToolResult } from "../pi/index.js";
import { multiContentResult, textResult } from "./result.js";
import { describeSettle } from "./screenshot-after.js";

/** Lines about what was done, then what the accessibility tree and the screen show now; the screenshot if any. */
export function observationResult(lines: ReadonlyArray<string>, result: BatchResult): AgentToolResult<undefined> {
	const text = [...lines, ...observationLines(result)].join("\n");
	const screen = result.screen;
	switch (screen.kind) {
		case "settled":
		case "captured":
			return multiContentResult(screen.screenshot, text);
		case "none":
		case "failed":
			return textResult(text);
		default:
			return unreachable(screen);
	}
}

export function observationLines(result: BatchResult): string[] {
	const lines: string[] = [];
	if (result.tree !== undefined) {
		lines.push(result.tree.text);
	}
	if (result.treeError !== undefined) {
		lines.push(`The accessibility tree could not be read (${result.treeError}).`);
	}
	const screen = describeScreen(result.screen);
	if (screen !== undefined) {
		lines.push(screen);
	}
	return lines;
}

function describeScreen(screen: BatchScreen): string | undefined {
	switch (screen.kind) {
		case "none":
			return undefined;
		case "settled":
			return describeSettle(screen.screenshot);
		case "captured":
			return `Screenshot ${screen.screenshot.width}x${screen.screenshot.height}.`;
		case "failed":
			return `The screenshot failed (${screen.error}); call cua_screenshot to see the screen.`;
		default:
			return unreachable(screen);
	}
}

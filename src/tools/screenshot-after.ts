import { Type } from "typebox";

import { unreachable } from "../cua/errors.js";
import type { AfterAction, SettledScreenshot } from "../cua/responses.js";
import type { AgentToolResult } from "../pi/index.js";
import { multiContentResult, textResult } from "./result.js";

export const ScreenshotAfterParam = Type.Optional(
	Type.Boolean({
		description:
			"Return a screenshot once the screen has settled after this action (default true). Pass false on every action of a group except the last.",
	}),
);

export function wantsScreenshot(requested: boolean | undefined): boolean {
	return requested ?? true;
}

export function actionResult(summary: string, after: AfterAction): AgentToolResult<undefined> {
	const done = after.front === undefined ? summary : `${summary} ${after.front}`;
	switch (after.kind) {
		case "none":
			return textResult(done);
		case "screenshot-failed":
			return textResult(
				`${done} The screenshot after it failed (${after.error}); call cua_screenshot to see the screen.`,
			);
		case "screenshot":
			return multiContentResult(after.screenshot, `${done} ${describeSettle(after.screenshot)}`);
		default:
			return unreachable(after);
	}
}

export function describeSettle(screenshot: SettledScreenshot): string {
	const size = `screenshot ${screenshot.width}x${screenshot.height}`;
	switch (screenshot.settle) {
		case "settled":
			return `The screen settled ${screenshot.settleMs} ms after it; ${size}.`;
		case "unchanged":
			return `No visible change ${screenshot.settleMs} ms after it; ${size}.`;
		case "changing":
			return `The screen was still changing ${screenshot.settleMs} ms after it; ${size}.`;
		default:
			return unreachable(screenshot.settle);
	}
}

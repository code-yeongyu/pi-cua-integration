import type { AgentToolResult } from "../pi/index.js";

export function textResult<TDetails = undefined>(
	text: string,
	details?: TDetails,
): AgentToolResult<TDetails | undefined> {
	return {
		content: [{ type: "text", text }],
		details,
	};
}

export function multiContentResult<TDetails = undefined>(
	image: { readonly data: string; readonly mimeType: string },
	text: string,
	details?: TDetails,
): AgentToolResult<TDetails | undefined> {
	return {
		content: [
			{ type: "image", data: image.data, mimeType: image.mimeType },
			{ type: "text", text },
		],
		details,
	};
}

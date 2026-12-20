/**
 * Older screenshots in the transcript are sent again on every model call and, being images, read again each time: a
 * run with ten of them pays for ten images per turn. Only the latest few still show the screen, so the rest are left
 * out of what the model is sent (the session keeps them all).
 */

export const KEPT_SCREENSHOTS = 2;

export const LEFT_OUT = "(An earlier screenshot, left out: the screen has changed since. The latest ones are kept.)";

interface Block {
	readonly type: string;
}

interface ToolResult {
	readonly role: "toolResult";
	readonly toolName: string;
	readonly content: ReadonlyArray<Block>;
}

function isCuaResult(message: unknown): message is ToolResult {
	if (typeof message !== "object" || message === null) return false;
	const { role, toolName, content } = message as Partial<ToolResult>;
	return (
		role === "toolResult" && typeof toolName === "string" && toolName.startsWith("cua_") && Array.isArray(content)
	);
}

/** The messages with every cua screenshot but the latest `kept` replaced by a short note; the same array when none is. */
export function keepLatestScreenshots<T>(messages: ReadonlyArray<T>, kept = KEPT_SCREENSHOTS): ReadonlyArray<T> {
	let seen = 0;
	let changed = false;
	const out = [...messages];
	for (let index = out.length - 1; index >= 0; index--) {
		const message = out[index];
		if (!isCuaResult(message)) continue;
		const images = message.content.filter((block) => block.type === "image").length;
		if (images === 0) continue;
		if (seen + images <= kept) {
			seen += images;
			continue;
		}
		let left = Math.max(0, kept - seen);
		seen = kept;
		const content = message.content.map((block) => {
			if (block.type !== "image") return block;
			if (left > 0) {
				left--;
				return block;
			}
			return { type: "text", text: LEFT_OUT };
		});
		out[index] = { ...message, content } as T;
		changed = true;
	}
	return changed ? out : messages;
}

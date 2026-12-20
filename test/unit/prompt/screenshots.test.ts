import { describe, expect, it } from "vitest";

import { keepLatestScreenshots, LEFT_OUT } from "../../../src/prompt/screenshots.js";

const image = { type: "image", data: "png", mimeType: "image/png" };
const text = (value: string) => ({ type: "text", text: value });
const result = (toolName: string, ...content: object[]) => ({ role: "toolResult", toolName, content });

describe("screenshots a model call sees", () => {
	it("#given four cua results with screenshots and one from another tool #when the transcript is sent #then only the latest two cua screenshots stay and the others become a note beside their text", () => {
		// given
		const messages = [
			{ role: "user", content: "task" },
			result("cua_batch", text("one"), image),
			result("cua_screenshot", image),
			result("read", image),
			result("cua_batch", text("three"), image),
			result("cua_click", image),
		];
		// when
		const sent = keepLatestScreenshots(messages);
		// then
		expect(sent).toEqual([
			{ role: "user", content: "task" },
			result("cua_batch", text("one"), text(LEFT_OUT)),
			result("cua_screenshot", text(LEFT_OUT)),
			result("read", image),
			result("cua_batch", text("three"), image),
			result("cua_click", image),
		]);
	});

	it("#given no more cua screenshots than are kept #when the transcript is sent #then it is sent as it is", () => {
		// given
		const messages = [result("cua_batch", text("one"), image), result("cua_screenshot", image)];
		// when
		const sent = keepLatestScreenshots(messages);
		// then
		expect(sent).toBe(messages);
	});
});

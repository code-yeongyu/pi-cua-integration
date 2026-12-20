import { type Static, Type } from "typebox";

import type { CuaClient } from "../cua/client.js";
import type { UiTree } from "../cua/responses.js";
import { defineTool, type ToolDefinition } from "../pi/index.js";
import type { SandboxManager } from "../sandbox/manager.js";
import { textResult } from "./result.js";

export const UiTreeParams = Type.Object(
	{
		app: Type.Optional(
			Type.String({
				description:
					"Read this app's window instead of the frontmost one (e.g. 'BenchLab'); with localhost.background false the app comes to the front first, so its window shows all it has. Later element actions and batch steps, clicks and keys act in the same app.",
			}),
		),
		query: Type.Optional(
			Type.String({
				description:
					"Only list elements whose role, name, value or tooltip contains this (any case); their texts show whole (up to 4,000 characters), where the full tree clips each to 80.",
			}),
		),
		since: Type.Optional(
			Type.Integer({
				description:
					"A revision from an earlier result: list only the lines that changed since (+ new, ~ changed, - gone).",
			}),
		),
		maxNodes: Type.Optional(
			Type.Integer({
				minimum: 1,
				maximum: 2000,
				description: "Elements to read, default 250; raise it when the result says not every element was read.",
			}),
		),
		sandbox: Type.Optional(Type.String()),
	},
	{ additionalProperties: false },
);

export type UiTreeInput = Static<typeof UiTreeParams>;

/** A tree as cua_ui_tree answers with it: that its app was brought to the front, if it was, above the tree. */
export function treeText(tree: UiTree): string {
	return tree.front === undefined ? tree.text : `${tree.front}\n${tree.text}`;
}

export function createUiTreeTool(manager: SandboxManager, client: CuaClient): ToolDefinition {
	return defineTool({
		name: "cua_ui_tree",
		label: "Cua: accessibility tree",
		description:
			'List the controls, text and named icons of the frontmost window (or app\'s) from the macOS accessibility tree, one line each: `[e12] AXButton "Apply" @412,300 80x22 [press]` gives an id for element actions and batch steps, the role and name, the value of fields, checkboxes and pop-ups (="Ada", =on), the centre and size in pixels of the latest screenshot, the actions it takes, its tooltip (help="...", readable without hovering) and its state (focused, selected, disabled). A table or outline row reads `[e30] AXRow #2 "Banana" @640,412 280x24 [select]`: its place from the top, its cells\' text, centre and size; the rows on screen of the focused list are read first. An open sheet or dialog is what the app has in focus, so it is listed instead of the window behind it. Far cheaper than a screenshot and exact about names and values; act on what it lists with a batch script. Returns a revision; pass it as since to list only what changed. Localhost mode on macOS only.',
		parameters: UiTreeParams,
		async execute(_toolCallId, params) {
			const target = manager.resolveTarget(params.sandbox);
			const tree = await client.uiTree(target, {
				app: params.app,
				query: params.query,
				since: params.since,
				maxNodes: params.maxNodes,
			});
			return textResult(treeText(tree));
		},
	});
}

import { Type } from "typebox";

import type { BatchStep } from "../cua/batch.js";
import { unreachable } from "../cua/errors.js";
import { ModifiersParam, MouseButtonParam } from "./click.js";
import { pointParam } from "./drag.js";

const strict = { additionalProperties: false };
const name = Type.Optional(Type.String({ description: "Text the element's name contains (any case)." }));
const role = Type.Optional(Type.String({ description: "Accessibility role, e.g. AXButton (the AX is optional)." }));
const value = Type.Optional(
	Type.String({ description: "The element's exact value as cua_ui_tree shows it: text without quotes, on or off." }),
);
const gone = Type.Optional(Type.Boolean({ description: "Look for no element matching instead." }));

export const AxActionParam = Type.Union(
	[
		Type.Literal("press"),
		Type.Literal("set_value"),
		Type.Literal("focus"),
		Type.Literal("show_menu"),
		Type.Literal("select"),
	],
	{
		description:
			"press: a button, checkbox, radio button or menu item. set_value: text for a field, the title of the pop-up or menu item to pick, on or off for a checkbox, a number for a slider; on a table row, the text of its editable cell. focus: give it the keyboard focus (a row: its editable cell). show_menu: open its context menu. select: make a table or outline row the selected one, as a click on it would.",
	},
);

export const BatchStepParam = Type.Union([
	Type.Object(
		{
			do: Type.Literal("click"),
			x: Type.Integer(),
			y: Type.Integer(),
			button: Type.Optional(MouseButtonParam),
			clicks: Type.Optional(Type.Integer({ minimum: 1, maximum: 3 })),
			modifiers: Type.Optional(ModifiersParam),
		},
		strict,
	),
	Type.Object({ do: Type.Literal("move"), x: Type.Integer(), y: Type.Integer() }, strict),
	Type.Object({ do: Type.Literal("drag"), from: pointParam("start"), to: pointParam("end") }, strict),
	Type.Object({ do: Type.Literal("type"), text: Type.String() }, strict),
	Type.Object({ do: Type.Literal("key"), keys: Type.Union([Type.String(), Type.Array(Type.String())]) }, strict),
	Type.Object(
		{
			do: Type.Literal("scroll"),
			x: Type.Integer(),
			y: Type.Integer(),
			dx: Type.Optional(Type.Integer()),
			dy: Type.Optional(Type.Integer()),
		},
		strict,
	),
	Type.Object(
		{
			do: Type.Literal("ax_act"),
			id: Type.Optional(
				Type.String({ description: "Element id from the latest cua_ui_tree; or give name and role." }),
			),
			name,
			role,
			action: AxActionParam,
			value: Type.Optional(Type.String({ description: "The value for set_value." })),
		},
		strict,
	),
	Type.Object(
		{
			do: Type.Literal("reorder"),
			id: Type.Optional(
				Type.String({
					description:
						"The list's id (AXTable, AXOutline or AXList) from the latest cua_ui_tree; or give name and role.",
				}),
			),
			name,
			role,
			order: Type.Array(Type.String(), {
				minItems: 1,
				maxItems: 200,
				description:
					"Row names top to bottom as cua_ui_tree shows them; rows not named keep their order below the named ones.",
			}),
		},
		strict,
	),
	Type.Object(
		{
			do: Type.Literal("wait_for"),
			name,
			role,
			value,
			gone,
			screenChange: Type.Optional(
				Type.Boolean({
					description: "Wait for the screen to change after the last action instead of for an element.",
				}),
			),
			timeoutMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 15_000, description: "Default 3000." })),
		},
		strict,
	),
	Type.Object({ do: Type.Literal("expect"), name, role, value, gone }, strict),
]);

export function describeStep(step: BatchStep): string {
	switch (step.do) {
		case "click": {
			const times = step.clicks !== undefined && step.clicks > 1 ? ` x${step.clicks}` : "";
			const held = step.modifiers?.length ? ` with ${step.modifiers.join("+")}` : "";
			return `${step.button ?? "left"} click${times}${held} at (${step.x}, ${step.y})`;
		}
		case "move":
			return `move to (${step.x}, ${step.y})`;
		case "drag":
			return `drag (${step.from.x}, ${step.from.y}) to (${step.to.x}, ${step.to.y})`;
		case "type":
			return `type ${step.text.length} character${step.text.length === 1 ? "" : "s"}`;
		case "key":
			return `key ${typeof step.keys === "string" ? step.keys : step.keys.join(", ")}`;
		case "scroll":
			return `scroll (${step.dx ?? 0}, ${step.dy ?? 0}) at (${step.x}, ${step.y})`;
		case "ax_act":
			return `${step.action} ${step.id ?? describeElement({ name: step.name, role: step.role })}`;
		case "reorder":
			return `reorder ${step.id ?? describeElement({ name: step.name, role: step.role })} into ${step.order.join(", ")}`;
		case "wait_for":
			return step.screenChange === true
				? "wait for a screen change"
				: `wait for ${describeElement(step)}${step.gone === true ? " to go" : ""}`;
		case "expect":
			return `expect ${step.gone === true ? "no " : ""}${describeElement(step)}`;
		default:
			return unreachable(step);
	}
}

function describeElement(element: {
	readonly name?: string | undefined;
	readonly role?: string | undefined;
	readonly value?: string | undefined;
}): string {
	const parts = [element.role ?? "element"];
	if (element.name !== undefined) {
		parts.push(JSON.stringify(element.name));
	}
	if (element.value !== undefined) {
		parts.push(`=${JSON.stringify(element.value)}`);
	}
	return parts.join(" ");
}

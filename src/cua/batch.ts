import type { Modifier, Point } from "./client.js";
import { unreachable } from "./errors.js";

export type MouseButton = "left" | "right" | "middle";
export type AxAction = "press" | "set_value" | "focus" | "show_menu" | "select";

/** The daemon's wait when a wait_for step names none; only used to budget the call. */
const WAIT_DEFAULT_MS = 3_000;
/** What one named row of a reorder may take at worst: two drags, each retried slowly, and their waits. */
const REORDER_ROW_MS = 4_000;
/** What a batch may take besides its waits: a minute, like any other daemon call. */
const BATCH_BASE_TIMEOUT_MS = 60_000;

/** An element for an accessibility action: an id from the latest cua_ui_tree, or its name and role. */
interface ElementName {
	readonly id?: string | undefined;
	readonly name?: string | undefined;
	readonly role?: string | undefined;
}

/**
 * Elements a wait or check looks for: the one listed as an id from the latest cua_ui_tree, or those every given
 * field matches; value must then match too, and gone asks that none does.
 */
interface ElementCheck {
	readonly id?: string | undefined;
	readonly name?: string | undefined;
	readonly role?: string | undefined;
	readonly value?: string | undefined;
	readonly gone?: boolean | undefined;
}

export type BatchStep =
	| {
			readonly do: "click";
			readonly x: number;
			readonly y: number;
			readonly button?: MouseButton | undefined;
			readonly clicks?: number | undefined;
			readonly modifiers?: ReadonlyArray<Modifier> | undefined;
	  }
	| { readonly do: "move"; readonly x: number; readonly y: number }
	| { readonly do: "drag"; readonly from: Point; readonly to: Point }
	| { readonly do: "type"; readonly text: string }
	| { readonly do: "key"; readonly keys: string | ReadonlyArray<string> }
	| {
			readonly do: "scroll";
			readonly x: number;
			readonly y: number;
			readonly dx?: number | undefined;
			readonly dy?: number | undefined;
	  }
	| (ElementName & { readonly do: "ax_act"; readonly action: AxAction; readonly value?: string | undefined })
	| (ElementName & { readonly do: "reorder"; readonly order: ReadonlyArray<string> })
	| (ElementCheck & {
			readonly do: "wait_for";
			readonly screenChange?: boolean | undefined;
			readonly timeoutMs?: number | undefined;
	  })
	| (ElementCheck & { readonly do: "expect" })
	| { readonly do: "pause"; readonly ms: number; readonly rest?: boolean | undefined }
	| { readonly do: "app"; readonly app: string };

/** How a batch answers a sheet or alert its steps did not plan for: the button to press, or several to try in order. */
export interface OnDialog {
	readonly press: string | ReadonlyArray<string>;
}

export function encodeOnDialog(rule: OnDialog): Record<string, unknown> {
	return { press: typeof rule.press === "string" ? [rule.press] : Array.from(rule.press) };
}

export function batchTimeoutMs(steps: ReadonlyArray<BatchStep>): number {
	const waits = steps.map((step) => {
		switch (step.do) {
			case "wait_for":
				return step.timeoutMs ?? WAIT_DEFAULT_MS;
			case "reorder":
				return step.order.length * REORDER_ROW_MS;
			case "pause":
				return step.ms;
			default:
				return 0;
		}
	});
	return waits.reduce((total, wait) => total + wait, BATCH_BASE_TIMEOUT_MS);
}

/** A step in the daemon's wire shape: the same fields as the single-action methods, snake_case. */
export function encodeStep(step: BatchStep): Record<string, unknown> {
	switch (step.do) {
		case "click":
			return {
				do: step.do,
				x: step.x,
				y: step.y,
				button: step.button ?? "left",
				clicks: step.clicks ?? 1,
				modifiers: step.modifiers ?? [],
			};
		case "move":
			return { do: step.do, x: step.x, y: step.y };
		case "drag":
			return { do: step.do, from_x: step.from.x, from_y: step.from.y, to_x: step.to.x, to_y: step.to.y };
		case "type":
			return { do: step.do, text: step.text };
		case "key":
			return { do: step.do, keys: typeof step.keys === "string" ? step.keys : Array.from(step.keys) };
		case "scroll":
			return { do: step.do, x: step.x, y: step.y, scroll_x: step.dx ?? 0, scroll_y: step.dy ?? 0 };
		case "ax_act":
			return { do: step.do, id: step.id, name: step.name, role: step.role, action: step.action, value: step.value };
		case "reorder":
			return { do: step.do, id: step.id, name: step.name, role: step.role, order: Array.from(step.order) };
		case "wait_for":
			return {
				do: step.do,
				id: step.id,
				name: step.name,
				role: step.role,
				value: step.value,
				gone: step.gone,
				screen_change: step.screenChange,
				timeout_ms: step.timeoutMs,
			};
		case "expect":
			return { do: step.do, id: step.id, name: step.name, role: step.role, value: step.value, gone: step.gone };
		case "pause":
			return { do: step.do, ms: step.ms, rest: step.rest };
		case "app":
			return { do: step.do, app: step.app };
		default:
			return unreachable(step);
	}
}

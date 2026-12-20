/**
 * cua_batch's script: the steps as text, one per line or separated by ";", such as
 * `set e6 9; pick e8 Medium; press e2; expect e3 = Ada`. A step takes a model a few output tokens where its JSON
 * object takes dozens, and output tokens are most of a turn's time. The whole script is parsed before any step
 * runs, so a script with a mistake changes nothing. How its text reads (quotes, values, lists) is script-text's.
 */
import type { AxAction, BatchStep, MouseButton, OnDialog } from "../cua/batch.js";
import type { Modifier } from "../cua/client.js";
import { CuaScriptError, unreachable } from "../cua/errors.js";
import { AX_ACTIONS } from "./batch-steps.js";
import { Scanner, splitSteps } from "./script-text.js";

/** What a script asks for: its steps, and the batch options its app, shot, ondialog and done lines set. */
export interface Script {
	readonly steps: ReadonlyArray<BatchStep>;
	readonly app: string | undefined;
	readonly screenshot: boolean | undefined;
	readonly onDialog: OnDialog | undefined;
	readonly done: string | true | undefined;
}

type Line =
	| { readonly kind: "step"; readonly step: BatchStep }
	| { readonly kind: "steps"; readonly steps: ReadonlyArray<BatchStep> }
	| { readonly kind: "app"; readonly app: string }
	| { readonly kind: "shot" }
	| { readonly kind: "ondialog"; readonly press: ReadonlyArray<string> }
	| { readonly kind: "done"; readonly answer: string | undefined };

type Element = { readonly id: string } | { readonly name: string } | { readonly role: string; readonly name?: string };

const MAX_STEPS = 64;
const MAX_WAIT_MS = 15_000;
const MAX_ROWS = 200;
const MAX_ANSWERS = 8;
const ID = /^e\d+$/;
/** A bare word names a role when it is lower case or starts with AX, so `press Done` is caught: names are quoted. */
const ROLE = /^(?:[a-z][A-Za-z]*|AX[A-Za-z]*)$/;
const NUMBER = /^-?\d+$/;
const ACTIONS: Readonly<Record<string, AxAction>> = AX_ACTIONS;
const BUTTONS: Readonly<Record<string, MouseButton>> = { left: "left", right: "right", middle: "middle" };
const CLICKS: Readonly<Record<string, number>> = { x1: 1, x2: 2, x3: 3, double: 2, triple: 3 };
const MODIFIERS: Readonly<Record<string, Modifier>> = { shift: "shift", ctrl: "ctrl", alt: "alt", cmd: "cmd" };
const VERBS =
	"press, set, pick, focus, menu, select, reorder, wait, expect, click, move, drag, scroll, type, key; options: app, shot, ondialog, done";
const ALIASES: Readonly<Record<string, number>> = {
	"double-click": 2,
	doubleclick: 2,
	"triple-click": 3,
	tripleclick: 3,
};
const STARTS = new Set([
	...VERBS.replace("; options:", ",").split(", "),
	...Object.keys(ACTIONS),
	...Object.keys(ALIASES),
	"screenshot",
]);
/** A `type` or `set` step whose value is bare text, which a ";" inside that text would otherwise cut. */
const BARE_VALUE = /^(?:type\s+(?!["'])|set\s+(?:e\d+|"[^"]*"|\S+)\s+(?!["']))\S/i;

/** Steps as written, with a piece after a ";" that starts no step put back into the bare text value before it. */
function joinedSteps(source: string): string[] {
	const steps: string[] = [];
	for (const { text, afterSemicolon } of splitSteps(source)) {
		const before = steps.at(-1);
		const word = text.split(/\s/, 1)[0]?.toLowerCase() ?? "";
		if (afterSemicolon && before !== undefined && BARE_VALUE.test(before) && !STARTS.has(word)) {
			steps[steps.length - 1] = `${before}; ${text}`;
		} else {
			steps.push(text);
		}
	}
	return steps;
}

export function parseScript(source: string): Script {
	const steps: BatchStep[] = [];
	let app: string | undefined;
	let screenshot: boolean | undefined;
	let onDialog: OnDialog | undefined;
	let done: string | true | undefined;
	for (const [index, written] of joinedSteps(source).entries()) {
		// `double click 10,20` as two words reads as double-click.
		const text = written.replace(/^(double|triple)(?:\s+|_)click\b/i, "$1-click");
		const clipped = text.length > 40 ? `${text.slice(0, 37)}...` : text;
		const scan = new Scanner(text, `Script step ${index + 1} (${JSON.stringify(clipped)})`);
		const line = parseLine(scan);
		const twice = (option: string) => scan.error(`${option} is given twice.`);
		switch (line.kind) {
			case "step":
				steps.push(line.step);
				break;
			case "steps":
				steps.push(...line.steps);
				break;
			case "app":
				// Before any step it is the batch's app; after one, the steps that follow act in it.
				if (steps.length > 0) {
					steps.push({ do: "app", app: line.app });
					break;
				}
				if (app !== undefined) throw twice("app");
				app = line.app;
				break;
			case "shot":
				screenshot = true;
				break;
			case "ondialog":
				if (onDialog !== undefined) throw twice("ondialog");
				onDialog = { press: line.press };
				break;
			case "done":
				if (done !== undefined) throw twice("done");
				done = line.answer ?? true;
				break;
			default:
				return unreachable(line);
		}
	}
	if (steps.length === 0 && app === undefined && done !== undefined) {
		// Only a done line, once the work is done: end the run without acting.
		steps.push({ do: "pause", ms: 0, rest: true });
	}
	if (steps.length === 0 && app !== undefined) {
		// Only options, as `app Mail; shot`: bring the app up and look.
		steps.push({ do: "app", app });
	}
	if (steps.length === 0 || steps.length > MAX_STEPS) {
		throw new CuaScriptError(`A script runs 1 to ${MAX_STEPS} steps; this one has ${steps.length}. Nothing was run.`);
	}
	return { steps, app, screenshot, onDialog, done };
}

function parseLine(scan: Scanner): Line {
	const verb = scan.token().toLowerCase();
	const action = lookup(ACTIONS, verb);
	if (action !== undefined) {
		return { kind: "step", step: act(scan, verb, action) };
	}
	switch (verb) {
		case "reorder":
			return { kind: "step", step: reorder(scan) };
		case "wait":
			return { kind: "step", step: wait(scan) };
		case "expect":
			return { kind: "step", step: check(scan) };
		case "click":
			return { kind: "step", step: click(scan) };
		case "double-click":
		case "doubleclick":
		case "triple-click":
		case "tripleclick":
			return { kind: "step", step: click(scan, ALIASES[verb]) };
		case "move":
			return move(scan);
		case "drag":
			return { kind: "step", step: drag(scan) };
		case "scroll":
			return { kind: "step", step: scroll(scan) };
		case "type":
			return {
				kind: "step",
				step: scan.end({ do: "type", text: scan.value("type needs the text, as in type hi.") }),
			};
		case "key":
			return { kind: "step", step: key(scan) };
		case "app":
			return scan.end({ kind: "app", app: scan.value("app needs the app's name, as in app BenchLab.") });
		case "shot":
		case "screenshot":
			return scan.end({ kind: "shot" });
		case "ondialog":
			return {
				kind: "ondialog",
				press: scan.list("ondialog needs a button's name, as in ondialog Save.", MAX_ANSWERS),
			};
		case "done":
			return { kind: "done", answer: scan.atEnd() ? undefined : scan.end(scan.value("")) };
		default:
			throw scan.error(`${JSON.stringify(verb)} is not a step. Steps: ${VERBS}.`);
	}
}

function act(scan: Scanner, verb: string, action: AxAction): BatchStep {
	const target = element(scan, verb);
	const missing = `${verb} needs a value after the element, as in ${verb} e6 High.`;
	// `set e6` with nothing after it empties the field; a pick still needs the item.
	const empties = verb === "set" && scan.atEnd();
	const value = action === "set_value" ? (empties ? "" : scan.value(missing)) : undefined;
	return scan.end({ do: "ax_act", ...target, action, value });
}

function reorder(scan: Scanner): BatchStep {
	const target = element(scan, "reorder");
	const order = scan.list("reorder needs the rows' names after the list, as in reorder e2 Lunch, Slides.", MAX_ROWS);
	return { do: "reorder", ...target, order };
}

function wait(scan: Scanner): BatchStep {
	const ms = duration(scan);
	if (ms !== undefined) {
		return scan.end({ do: "pause", ms });
	}
	if (scan.keyword("screen")) {
		return { do: "wait_for", screenChange: true, timeoutMs: suffixes(scan, "wait screen", false).timeoutMs };
	}
	const target = element(scan, "wait");
	const value = scan.take("=") ? scan.value("wait needs a value after =, as in wait e3 = Done.") : undefined;
	const { gone, timeoutMs } = suffixes(scan, "wait", true);
	return { do: "wait_for", ...target, value, gone: gone || undefined, timeoutMs };
}

function check(scan: Scanner): BatchStep {
	const target = element(scan, "expect");
	const value = scan.take("=") ? scan.value("expect needs a value after =, as in expect e3 = Ada.") : undefined;
	const { gone, timeoutMs } = suffixes(scan, "expect", true);
	if (timeoutMs !== undefined) {
		throw scan.error("expect checks at once and takes no timeout; use wait to wait.");
	}
	return { do: "expect", ...target, value, gone: gone || undefined };
}

/** What may follow a wait's or check's element: gone (a wait may say appears), and a wait's timeout such as 5s. */
function suffixes(scan: Scanner, verb: string, element: boolean): { gone: boolean; timeoutMs: number | undefined } {
	let gone: boolean | undefined;
	let timeoutMs: number | undefined;
	while (!scan.atEnd()) {
		const ms = timeoutMs === undefined ? duration(scan) : undefined;
		if (ms !== undefined) {
			timeoutMs = ms;
			continue;
		}
		const word = scan.token().toLowerCase();
		if (element && gone === undefined && (word === "gone" || word === "appears")) {
			gone = word === "gone";
		} else {
			const takes = element ? "gone, and a timeout such as 5s" : "a timeout such as 5s";
			throw scan.error(`${JSON.stringify(word)} is unexpected; ${verb} takes ${takes}. Quote a value to add more.`);
		}
	}
	return { gone: gone === true, timeoutMs };
}

/** A time such as 1.5s or 500ms, if one comes next: a wait's timeout, a pause, or how long a move rests. */
function duration(scan: Scanner): number | undefined {
	const ms = scan.maybeDuration();
	if (ms !== undefined && ms > MAX_WAIT_MS) {
		throw scan.error(`a wait lasts at most ${MAX_WAIT_MS / 1000}s.`);
	}
	return ms;
}

/** A hover; with a time such as 1.5s the pointer rests there that long, as a tooltip needs, before the next step. */
function move(scan: Scanner): Line {
	const step: BatchStep = { do: "move", ...scan.point("move") };
	const ms = duration(scan);
	return scan.end(
		ms === undefined ? { kind: "step", step } : { kind: "steps", steps: [step, { do: "pause", ms, rest: true }] },
	);
}

function click(scan: Scanner, times?: number): BatchStep {
	const point = scan.point("click");
	let button: MouseButton | undefined;
	let clicks: number | undefined = times;
	let modifiers: Modifier[] | undefined;
	while (!scan.atEnd()) {
		const word = scan.token().toLowerCase();
		const pressed = lookup(BUTTONS, word);
		// `clicks=2` as the JSON field reads, beside x2 and double.
		const times = lookup(CLICKS, word.replace(/^clicks?=(\d)$/, "x$1"));
		const held = word.split("+").map((name) => lookup(MODIFIERS, name));
		if (pressed !== undefined && button === undefined) {
			button = pressed;
		} else if (times !== undefined && clicks === undefined) {
			clicks = times;
		} else if (held.every((name): name is Modifier => name !== undefined) && modifiers === undefined) {
			modifiers = held;
		} else {
			const takes = "right or middle, x2 or x3, and keys to hold such as cmd+shift";
			throw scan.error(`${JSON.stringify(word)} is unexpected; a click takes ${takes}.`);
		}
	}
	return { do: "click", ...point, button, clicks, modifiers };
}

function drag(scan: Scanner): BatchStep {
	const from = scan.point("drag");
	scan.keyword("to");
	return scan.end({ do: "drag", from, to: scan.point("drag") });
}

function scroll(scan: Scanner): BatchStep {
	const at = scan.point("scroll");
	const by = scan.maybePoint();
	if (by !== undefined) {
		return scan.end({ do: "scroll", ...at, dx: by.x, dy: by.y });
	}
	const amounts: { dx?: number; dy?: number } = {};
	while (!scan.atEnd() || Object.keys(amounts).length === 0) {
		// A bare amount is dy; `dx=10` and `dy=-5` name theirs, as the JSON fields do.
		const word = scan.atEnd() ? "" : scan.token();
		const [, axis = "dy", amount = word] = /^(dx|dy)=(.*)$/i.exec(word) ?? [];
		if (!NUMBER.test(amount)) {
			throw scan.error(
				"scroll needs an amount after the point: dy (negative is down) or dx,dy, as in scroll 1,2 -5.",
			);
		}
		amounts[axis.toLowerCase() === "dx" ? "dx" : "dy"] = Number(amount);
	}
	return { do: "scroll", ...at, ...amounts };
}

function key(scan: Scanner): BatchStep {
	const keys: string[] = [];
	while (!scan.atEnd()) {
		keys.push(scan.quoted() ?? scan.token());
	}
	const [first, ...more] = keys;
	if (first === undefined) {
		throw scan.error("key needs a key or chord, as in key cmd+s or key Tab Return.");
	}
	return { do: "key", keys: more.length === 0 ? first : keys };
}

function element(scan: Scanner, verb: string): Element {
	const name = scan.quoted();
	if (name !== undefined) {
		return { name };
	}
	const word = scan.token("=,");
	if (ID.test(word)) {
		return { id: word };
	}
	if (word === "") {
		throw scan.error(`${verb} needs an element: an id such as e12, or a name in quotes such as "OK".`);
	}
	if (!ROLE.test(word)) {
		const roles = "a role is lower case or starts with AX (button, AXButton)";
		throw scan.error(`${word} is not an id or a role: put a name in quotes ("${word}"); ${roles}.`);
	}
	const named = scan.quoted();
	return named === undefined ? { role: word } : { role: word, name: named };
}

function lookup<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
	return Object.hasOwn(table, key) ? table[key] : undefined;
}

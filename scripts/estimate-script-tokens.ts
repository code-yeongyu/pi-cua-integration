#!/usr/bin/env bun
// ─── How to run ───
//   bun scripts/estimate-script-tokens.ts <dir> [<dir> ...]
// <dir> holds pi session transcripts (**/*.jsonl), e.g. a CuaDriverBench results directory.
/**
 * Estimate the output tokens a model saves by writing cua_batch steps as a script instead of JSON, by writing no text
 * between tool calls, and by ending a task with `done` instead of a final reply, from recorded pi sessions.
 *
 * Every cua_batch and cua_ax_act call is rewritten as the script that means the same batch, and that script must
 * parse back to the same steps and options through the extension's own parser. The JSON form costs what a model
 * fitted on the transcripts' own tool-call messages says (a call's base, each top-level parameter, each character of
 * a parameter's value); the script form costs one parameter plus its text at 3 to 4 characters a token. Characters/4
 * for both forms is the simple cross-check. Time is priced at the measured 6.45 ms per output token, plus a whole
 * final call for each reply that `done` replaces.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { BatchStep, OnDialog } from "../src/cua/batch.js";
import { parseScript } from "../src/tools/batch-script.js";
import { batchStep } from "../src/tools/batch-steps.js";

interface Call {
	readonly name: string;
	readonly arguments: Record<string, unknown>;
}

interface Message {
	readonly output: number;
	readonly calls: ReadonlyArray<Call>;
	readonly words: number;
	readonly totalMs: number;
}

interface Batch {
	readonly steps: ReadonlyArray<BatchStep>;
	readonly app: string | undefined;
	readonly screenshot: true | undefined;
	readonly onDialog: OnDialog | undefined;
}

const MS_PER_TOKEN = 6.45;
const SAMPLE_DONE_LINE = "; done Submitted the form for Lucas Moreau";
const VERBS = { press: "press", set_value: "set", focus: "focus", show_menu: "menu", select: "select" };

function plain(text: string): boolean {
	return text !== "" && text === text.trim() && !/[;\n]/.test(text) && !/^["']/.test(text);
}

function value(text: string, more: boolean): string {
	return plain(text) && !more ? text : JSON.stringify(text);
}

function element(step: { id?: string; name?: string; role?: string }): string {
	if (step.id !== undefined) return step.id;
	const role = step.role?.replace(/^AX/, "").toLowerCase();
	return [role, step.name === undefined ? undefined : JSON.stringify(step.name)].filter(Boolean).join(" ");
}

function line(step: BatchStep): string {
	switch (step.do) {
		case "click": {
			const times = (step.clicks ?? 1) > 1 ? `x${step.clicks}` : undefined;
			const options = [step.button === "left" ? undefined : step.button, times, step.modifiers?.join("+")];
			return [`click ${step.x},${step.y}`, ...options].filter(Boolean).join(" ");
		}
		case "move":
			return `move ${step.x},${step.y}`;
		case "drag":
			return `drag ${step.from.x},${step.from.y} ${step.to.x},${step.to.y}`;
		case "type":
			return `type ${value(step.text, false)}`;
		case "key":
			return `key ${typeof step.keys === "string" ? step.keys : step.keys.join(" ")}`;
		case "scroll":
			return `scroll ${step.x},${step.y} ${step.dx ? `${step.dx},${step.dy ?? 0}` : (step.dy ?? 0)}`;
		case "ax_act":
			return `${VERBS[step.action]} ${element(step)}${step.value === undefined ? "" : ` ${value(step.value, false)}`}`;
		case "reorder": {
			const rows = step.order.map((row) => (plain(row) && !row.includes(",") ? row : JSON.stringify(row)));
			return `reorder ${element(step)} ${rows.join(", ")}`;
		}
		case "wait_for": {
			const timeout = step.timeoutMs === undefined ? "" : ` ${step.timeoutMs}ms`;
			if (step.screenChange) return `wait screen${timeout}`;
			const shown = step.value === undefined ? "" : ` = ${value(step.value, step.gone === true || timeout !== "")}`;
			return `wait ${element(step)}${shown}${step.gone ? " gone" : ""}${timeout}`;
		}
		case "expect": {
			const shown = step.value === undefined ? "" : ` = ${value(step.value, step.gone === true)}`;
			return `expect ${element(step)}${shown}${step.gone ? " gone" : ""}`;
		}
	}
}

function batchOf(call: Call): Batch {
	const args = call.arguments;
	const steps =
		call.name === "cua_ax_act"
			? [batchStep({ do: "ax_act", id: String(args["id"]), action: args["action"], value: args["value"] } as never)]
			: (args["steps"] as never[]).map((step) => batchStep(step));
	const press = (args["onDialog"] as { press?: string | string[] } | undefined)?.press;
	return {
		steps,
		app: args["app"] as string | undefined,
		screenshot: args["screenshot"] === true ? true : undefined,
		onDialog: press === undefined ? undefined : { press: typeof press === "string" ? [press] : press },
	};
}

function scriptOf(batch: Batch): string {
	const app = batch.app === undefined ? [] : [`app ${batch.app}`];
	const answers = batch.onDialog === undefined ? [] : [`ondialog ${[batch.onDialog.press].flat().join(", ")}`];
	return [...app, ...answers, ...batch.steps.map(line), ...(batch.screenshot ? ["shot"] : [])].join("; ");
}

/** Roles compare as the daemon compares them: any case, AX optional. */
function comparable(steps: ReadonlyArray<BatchStep>): unknown {
	const role = (key: string, item: unknown) => (key === "role" ? String(item).replace(/^AX/i, "").toLowerCase() : item);
	return JSON.parse(JSON.stringify(steps, role));
}

function roundTrips(batch: Batch, script: string): boolean {
	const parsed = parseScript(script);
	return (
		isDeepStrictEqual(comparable(parsed.steps), comparable(batch.steps)) &&
		parsed.app === batch.app &&
		parsed.screenshot === batch.screenshot &&
		isDeepStrictEqual(parsed.onDialog, batch.onDialog)
	);
}

/** Least squares: the coefficients b that minimise the squared error of y = b·x over the rows. */
function fit(rows: ReadonlyArray<ReadonlyArray<number>>, ys: ReadonlyArray<number>): number[] {
	const size = rows[0]?.length ?? 0;
	const matrix = Array.from({ length: size }, (_, i) => [
		...Array.from({ length: size }, (_, j) => rows.reduce((sum, row) => sum + (row[i] ?? 0) * (row[j] ?? 0), 0)),
		rows.reduce((sum, row, k) => sum + (row[i] ?? 0) * (ys[k] ?? 0), 0),
	]);
	for (let i = 0; i < size; i++) {
		for (let k = i + 1; k < size; k++) {
			const factor = (matrix[k]?.[i] ?? 0) / (matrix[i]?.[i] ?? 1);
			matrix[k] = (matrix[k] ?? []).map((cell, j) => cell - factor * (matrix[i]?.[j] ?? 0));
		}
	}
	const solved = Array.from({ length: size }, () => 0);
	for (let i = size - 1; i >= 0; i--) {
		const known = solved.reduce((sum, coefficient, j) => sum + (j > i ? (matrix[i]?.[j] ?? 0) * coefficient : 0), 0);
		solved[i] = ((matrix[i]?.[size] ?? 0) - known) / (matrix[i]?.[i] ?? 1);
	}
	return solved;
}

function valueChars(args: Record<string, unknown>): number {
	const chars = (item: unknown) => (typeof item === "string" ? item.length : JSON.stringify(item).length);
	return Object.values(args).reduce<number>((sum, item) => sum + chars(item), 0);
}

function messageOf(entry: {
	message: {
		usage: { output: number };
		timing?: { requestedAt?: number; endedAt?: number };
		content: { type: string; text?: string; thinking?: string; name?: string; arguments?: Record<string, unknown> }[];
	};
}): Message {
	const { content, usage, timing } = entry.message;
	const calls = content.filter((part) => part.type === "toolCall");
	return {
		output: usage.output,
		calls: calls.map((part) => ({ name: part.name ?? "", arguments: part.arguments ?? {} })),
		words: content.reduce((sum, part) => sum + (part.text ?? part.thinking ?? "").length, 0),
		totalMs: (timing?.endedAt ?? 0) - (timing?.requestedAt ?? 0),
	};
}

async function sessions(dirs: ReadonlyArray<string>): Promise<Message[][]> {
	const found: Message[][] = [];
	for (const dir of dirs) {
		const files = (await readdir(dir, { recursive: true })).filter((name) => name.endsWith(".jsonl"));
		for (const file of files) {
			const entries = (await readFile(join(dir, file), "utf8")).split("\n").filter((raw) => raw.trim().endsWith("}"));
			const messages = entries
				.map((raw) => JSON.parse(raw))
				.filter((entry) => entry.type === "message" && entry.message?.role === "assistant")
				.map(messageOf);
			if (messages.length > 0) found.push(messages);
		}
	}
	return found;
}

const runs = await sessions(process.argv.slice(2));
const all = runs.flat();
const finals = all.filter((message) => message.calls.length === 0);
const pure = all.filter((message) => message.calls.length === 1 && message.words === 0);
const callRows = pure.map((message) => message.calls[0]?.arguments ?? {});
const [callBase = 0, perParameter = 0, perValueChar = 0] = fit(
	callRows.map((args) => [1, Object.keys(args).length, valueChars(args)]),
	pure.map((message) => message.output),
);
const [, perProseChar = 0] = fit(
	finals.map((message) => [1, message.words]),
	finals.map((message) => message.output),
);
const totals = { json: 0, script: [0, 0], jsonQuarter: 0, scriptQuarter: 0, converted: 0, failed: 0, narration: 0 };
for (const message of all) {
	if (message.calls.length > 0) totals.narration += message.words * perProseChar;
	for (const call of message.calls.filter((item) => item.name === "cua_batch" || item.name === "cua_ax_act")) {
		const batch = batchOf(call);
		const script = scriptOf(batch);
		if (!roundTrips(batch, script)) {
			totals.failed++;
			console.error(`does not round-trip: ${JSON.stringify(call.arguments)}\n  as: ${script}`);
			continue;
		}
		totals.converted++;
		totals.json += perParameter * Object.keys(call.arguments).length + perValueChar * valueChars(call.arguments);
		totals.script = [totals.script[0] + perParameter + script.length / 3, totals.script[1] + perParameter + script.length / 4];
		totals.jsonQuarter += JSON.stringify(call.arguments).length / 4;
		totals.scriptQuarter += script.length / 4;
	}
}
const output = all.reduce((sum, message) => sum + message.output, 0);
const finalOutput = finals.reduce((sum, message) => sum + message.output, 0);
const doneLines = finals.length * (SAMPLE_DONE_LINE.length / 3);
const finalCallMs = finals.reduce((sum, message) => sum + message.totalMs, 0) / Math.max(1, finals.length);
const scriptOnly = totals.script.map((script) => output - (totals.json - script));
const terse = scriptOnly.map((tokens) => tokens - totals.narration - finalOutput + doneLines);
const remaining = all.length - finals.length;
console.log(
	JSON.stringify(
		{
			sessions: runs.length,
			assistantMessages: all.length,
			outputTokens: output,
			fit: { callBase, perParameter, perValueChar, perProseChar, toolCallMessages: pure.length },
			batchCalls: {
				converted: totals.converted,
				failedRoundTrip: totals.failed,
				jsonTokens: totals.json,
				scriptTokens: totals.script,
				charsOver4: { json: totals.jsonQuarter, script: totals.scriptQuarter },
			},
			narrationTokens: totals.narration,
			finalReplies: { count: finals.length, tokens: finalOutput, meanCallMs: finalCallMs, doneLineTokens: doneLines },
			outputPerCall: {
				before: output / all.length,
				scriptOnly: scriptOnly.map((tokens) => tokens / all.length),
				scriptNoNarrationDone: terse.map((tokens) => tokens / remaining),
			},
			perSession: {
				callsBefore: all.length / runs.length,
				callsAfter: remaining / runs.length,
				outputBefore: output / runs.length,
				outputAfter: terse.map((tokens) => tokens / runs.length),
				secondsSaved: terse.map(
					(tokens) =>
						((output - finalOutput - tokens) * MS_PER_TOKEN) / 1000 / runs.length +
						(finalCallMs / 1000) * (finals.length / runs.length),
				),
			},
		},
		(_key, item) => (typeof item === "number" ? Math.round(item * 100) / 100 : item),
		2,
	),
);

import { describe, expect, it } from "vitest";

import { CuaScriptError } from "../../../src/cua/errors.js";
import { parseScript } from "../../../src/tools/batch-script.js";

describe("cua_batch scripts", () => {
	it.each([
		{ script: "set e6 9", step: { do: "ax_act", id: "e6", action: "set_value", value: "9" } },
		{ script: "pick e8 Medium", step: { do: "ax_act", id: "e8", action: "set_value", value: "Medium" } },
		{ script: "press e2", step: { do: "ax_act", id: "e2", action: "press" } },
		{ script: "focus e4", step: { do: "ax_act", id: "e4", action: "focus" } },
		{ script: "menu e5", step: { do: "ax_act", id: "e5", action: "show_menu" } },
		{ script: "select e30", step: { do: "ax_act", id: "e30", action: "select" } },
		{
			script: `press button "Don't Save"`,
			step: { do: "ax_act", role: "button", name: "Don't Save", action: "press" },
		},
		{
			script: 'set "Email address" ava@example.org',
			step: { do: "ax_act", name: "Email address", action: "set_value", value: "ava@example.org" },
		},
		{ script: "set e7 Smith, John", step: { do: "ax_act", id: "e7", action: "set_value", value: "Smith, John" } },
		{ script: 'set e7 ""', step: { do: "ax_act", id: "e7", action: "set_value", value: "" } },
		{
			script: "reorder e1 Apple,Banana, Cherry pie",
			step: { do: "reorder", id: "e1", order: ["Apple", "Banana", "Cherry pie"] },
		},
		{
			script: 'reorder AXTable "Tasks" "Smith, John", Doe',
			step: { do: "reorder", role: "AXTable", name: "Tasks", order: ["Smith, John", "Doe"] },
		},
		{ script: "wait e12 appears", step: { do: "wait_for", id: "e12" } },
		{ script: 'wait "Saved"', step: { do: "wait_for", name: "Saved" } },
		{ script: "wait sheet gone 5s", step: { do: "wait_for", role: "sheet", gone: true, timeoutMs: 5000 } },
		{
			script: 'wait e3 = "Office move" 2500ms',
			step: { do: "wait_for", id: "e3", value: "Office move", timeoutMs: 2500 },
		},
		{ script: "wait e3 = Ready to ship", step: { do: "wait_for", id: "e3", value: "Ready to ship" } },
		{ script: "wait screen 1.5s", step: { do: "wait_for", screenChange: true, timeoutMs: 1500 } },
		{ script: "wait 1s", step: { do: "pause", ms: 1000 } },
		{ script: "wait 250MS", step: { do: "pause", ms: 250 } },
		{ script: 'expect e3 = "Ada"', step: { do: "expect", id: "e3", value: "Ada" } },
		{
			script: 'expect textfield "Title" = Office move',
			step: { do: "expect", role: "textfield", name: "Title", value: "Office move" },
		},
		{ script: 'expect "Error" gone', step: { do: "expect", name: "Error", gone: true } },
		{ script: "click 120,340", step: { do: "click", x: 120, y: 340 } },
		{
			script: "click (10, 20) right x2 cmd+shift",
			step: { do: "click", x: 10, y: 20, button: "right", clicks: 2, modifiers: ["cmd", "shift"] },
		},
		{ script: "click 504,185 clicks=2", step: { do: "click", x: 504, y: 185, clicks: 2 } },
		{ script: "double click 505,185", step: { do: "click", x: 505, y: 185, clicks: 2 } },
		{ script: "double_click 504,185", step: { do: "click", x: 504, y: 185, clicks: 2 } },
		{ script: "set e154", step: { do: "ax_act", id: "e154", action: "set_value", value: "" } },
		{ script: "scroll 600,350 dx=10", step: { do: "scroll", x: 600, y: 350, dx: 10 } },
		{ script: "move 50 50", step: { do: "move", x: 50, y: 50 } },
		{ script: "drag 10,10 to 200,200", step: { do: "drag", from: { x: 10, y: 10 }, to: { x: 200, y: 200 } } },
		{ script: "scroll 400,300 -5", step: { do: "scroll", x: 400, y: 300, dy: -5 } },
		{ script: "scroll 400,300 3,0", step: { do: "scroll", x: 400, y: 300, dx: 3, dy: 0 } },
		{ script: "type hello  world", step: { do: "type", text: "hello  world" } },
		{ script: 'type "a; b\\nc"', step: { do: "type", text: "a; b\nc" } },
		{ script: "key cmd+s", step: { do: "key", keys: "cmd+s" } },
		{ script: "key Tab Return", step: { do: "key", keys: ["Tab", "Return"] } },
	])("#given the step $script #when it is parsed #then it is the matching JSON step", ({ script, step }) => {
		// when
		const parsed = parseScript(script);
		// then
		expect(parsed.steps).toEqual([step]);
	});

	it("#given option lines among the steps #when the script is parsed #then they set the batch's app, screenshot, dialog answers and done, and only the rest are steps", () => {
		// given
		const script = `app BenchLab\nset e7 Raven plan;\n\n ondialog Save, "Don't Save" ; press e2; shot\ndone Saved the plan`;
		// when
		const parsed = parseScript(script);
		// then
		expect(parsed).toEqual({
			steps: [
				{ do: "ax_act", id: "e7", action: "set_value", value: "Raven plan" },
				{ do: "ax_act", id: "e2", action: "press" },
			],
			app: "BenchLab",
			screenshot: true,
			onDialog: { press: ["Save", "Don't Save"] },
			done: "Saved the plan",
		});
	});

	it("#given a move with a time after its point #when the script is parsed #then the pointer moves there and rests that long before the next step", () => {
		// when
		const parsed = parseScript("move 125,140 1.5s; shot");
		// then
		expect(parsed.steps).toEqual([
			{ do: "move", x: 125, y: 140 },
			{ do: "pause", ms: 1500, rest: true },
		]);
	});

	it("#given done without an answer #when the script is parsed #then done is true", () => {
		// when
		const parsed = parseScript("press e2; done");
		// then
		expect(parsed.done).toBe(true);
	});

	it("#given semicolons and a line break inside quotes and an apostrophe outside them #when the script is parsed #then only the unquoted semicolons end a step", () => {
		// given
		const script = `type 'a; b'; set e3 "x\ny"; type Don't; press e2`;
		// when
		const parsed = parseScript(script);
		// then
		expect(parsed.steps).toEqual([
			{ do: "type", text: "a; b" },
			{ do: "ax_act", id: "e3", action: "set_value", value: "x\ny" },
			{ do: "type", text: "Don't" },
			{ do: "ax_act", id: "e2", action: "press" },
		]);
	});

	it("#given a double-click, a semicolon inside bare typed text, and 64 steps #when the script is parsed #then the click goes twice, the text keeps its semicolon, and every step is kept", () => {
		// given
		const script = [
			"double-click 504,185",
			"type DISCREPANCY: amount mismatch; book 864.50 vs source 846.50",
			...Array.from({ length: 62 }, () => "key Tab"),
		].join("; ");
		// when
		const parsed = parseScript(script);
		// then
		expect(parsed.steps.slice(0, 2)).toEqual([
			{ do: "click", x: 504, y: 185, button: undefined, clicks: 2, modifiers: undefined },
			{ do: "type", text: "DISCREPANCY: amount mismatch; book 864.50 vs source 846.50" },
		]);
		expect(parsed.steps).toHaveLength(64);
	});

	it.each([
		{
			case: "an app line after a step",
			script: "app Mail; press e1; app Calc; type x",
			steps: [
				{ do: "ax_act", id: "e1", action: "press" },
				{ do: "app", app: "Calc" },
				{ do: "type", text: "x" },
			],
			screenshot: undefined,
		},
		{
			case: "only a done line",
			script: "done DONE",
			steps: [{ do: "pause", ms: 0, rest: true }],
			screenshot: undefined,
		},
		{
			case: "only an app and a shot line",
			script: "app Calc; shot",
			steps: [{ do: "app", app: "Calc" }],
			screenshot: true,
		},
	])(
		"#given $case #when the script is parsed #then the steps from there act in that app",
		({ script, steps, screenshot }) => {
			// when
			const parsed = parseScript(script);
			// then
			expect({ steps: parsed.steps, screenshot: parsed.screenshot }).toEqual({ steps, screenshot });
		},
	);

	it("#given a value led by an apostrophe that no quote closes before a step ends #when the script is parsed #then the apostrophe is typed as text and each step stays its own", () => {
		// given
		const script = "type '11:00; key Tab; type '12:00";
		// when
		const parsed = parseScript(script);
		// then
		expect(parsed.steps).toEqual([
			{ do: "type", text: "'11:00" },
			{ do: "key", keys: "Tab" },
			{ do: "type", text: "'12:00" },
		]);
	});

	it.each([
		{ case: "a name without quotes", script: "press e1; press Done" },
		{ case: "a pick without a value", script: "pick e8" },
		{ case: "an unknown step", script: "frobnicate e2" },
		{ case: "an unknown click option", script: "click 10,20 sideways" },
		{ case: "a click without a point", script: "click e5" },
		{ case: "a scroll without an amount", script: "scroll 10,20" },
		{ case: "a wait over 15 s", script: 'wait "Saved" 20s' },
		{ case: "a pause over 15 s", script: "wait 16s" },
		{ case: "a move rest over 15 s", script: "move 10,20 20s" },
		{ case: "a move with a word after its point", script: "move 10,20 soon" },
		{ case: "an expect with a timeout", script: 'expect "Saved" 5s' },
		{ case: "a name whose quote is not closed", script: 'press "Save' },
		{ case: "an empty name in a reorder", script: "reorder e2 Apple,,Pear" },
		{ case: "app given twice", script: "app A; app B; press e2" },
		{ case: "only a shot line", script: "shot" },
		{ case: "65 steps", script: Array.from({ length: 65 }, () => "press e2").join("; ") },
	])("#given $case #when the script is parsed #then it is refused", ({ script }) => {
		// when
		const parsing = () => parseScript(script);
		// then
		expect(parsing).toThrow(CuaScriptError);
	});
});

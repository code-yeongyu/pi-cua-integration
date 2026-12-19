// Exercise the actual Bun configuration, not the rule functions in isolation.
// Run in `check` rather than the unit suite, which also runs on Node without Bun.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

function run(command, args, input, expectedStatus) {
	const result = spawnSync("bun", [command, "--no-script", ...args], { input, encoding: "utf8" });
	if (result.error) throw result.error;
	assert.equal(result.status, expectedStatus, result.stderr || result.stdout);
	return result.stdout;
}

// Each line must produce the specified error, not just an incidental diagnostic.
const cases = [
	["@typescript-eslint/no-unused-vars", 'import { unused } from "pkg";'],
	["@typescript-eslint/no-unused-vars", "const unusedValue = 2;"],
	["@typescript-eslint/no-unused-vars", "const { discarded, ...rest } = obj; export { rest };"],
	["@typescript-eslint/no-non-null-assertion", "export const x = value!;"],
	["@typescript-eslint/no-explicit-any", "export type Unsafe = any;"],
	["@typescript-eslint/consistent-type-imports", 'import { T } from "pkg"; export type Alias = T;'],
	["@typescript-eslint/no-import-type-side-effects", 'import { type A } from "pkg"; export type { A };'],
	["prefer-const", "export let single = 1;"],
	["eqeqeq", "export const loose = left == right;"],
	["no-eval", "eval(source);"],
	["project/no-implicit-any-let", "export let implicit;"],
	["project/no-assign-in-expressions", "export const y = (implicit = 2);"],
	["project/no-flat-map-identity", "list.flatMap(item => item);"],
	["project/no-this-in-static", "export class Example { static getValue() { return this.value; } }"],
	["project/no-useless-continue", "while (next()) { continue; }"],
	["project/no-useless-string-raw", "export const raw = String.raw`plain`;"],
	["project/no-string-case-mismatch", 'export const mismatch = text.toUpperCase() === "lower";'],
	["project/no-dynamic-namespace-import-access", 'import * as ns from "pkg"; export const lookup = ns[key];'],
	["project/no-void-type-return", "export function nothing(): void { return undefined; }"],
	["project/use-simple-number-keys", "export const keys = {0x1: true};"],
	["project/use-arrow-function", "export const fn = function() { return 1; };"],
	["project/no-empty-negated-class", "export const negated = /[^]/;"],
	["project/no-shadow-builtins", "export function Array() {}"],
	["project/no-copy-accumulator", "list.reduce((acc, item) => Object.assign({}, acc, item), {});"],
	["project/no-adjacent-regex-spaces", "export const spaces = /a  */;"],
	["project/no-super-without-base", "export class Base { constructor() { super(); } }"],
	["project/use-array-literals", "export const numbers = new Array<number>();"],
];
const args = ["--stdin", "--stdin-filename=src/fixture.ts", "--max-warnings=0", "--format=json"];
const bad = cases.map(([, code]) => code).join("\n");
const [{ messages }] = JSON.parse(run("lint", args, bad, 1));
for (const [index, [rule]] of cases.entries()) {
	assert(
		messages.some(({ ruleId, line, severity }) => ruleId === rule && line === index + 1 && severity === 2),
		`Missing ${rule} on line ${index + 1}`,
	);
}

// Intentional exceptions and near misses, including shadowing a namespace parameter.
const good = `import { readFile } from "fs";
import * as ns from "pkg";
export interface Empty {}
export const ctrl = /\\x01/;
export const name = readFile["name"];
export const fn = ns.get;
export function pick(ns: string[], index: number) { return ns[index]; }
export const list = [1].flatMap(x => [x]);
export const raw = String.raw\`\\n\`;
export const escaped = /\\[\\^\\]/;
`;
run("lint", args, good, 0);
const format = (input) => run("fmt", ["--stdin-filepath=src/fixture.ts"], input, 0);
const formatted = format('import { z, a } from "pkg";function f(){return a(z); }');
assert.equal(formatted, 'import { a, z } from "pkg";\nfunction f() {\n\treturn a(z);\n}\n');
assert.equal(format(formatted), formatted);

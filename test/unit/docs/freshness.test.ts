import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { normalizeConfig } from "../../../src/config/normalize.js";
import { createCuaClient } from "../../../src/cua/client.js";
import { SandboxManager } from "../../../src/sandbox/manager.js";
import { ActionGuard } from "../../../src/tools/action-guard.js";
import { buildAllTools } from "../../../src/tools/index.js";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT_DIR = resolve(HERE, "..", "..", "..");

async function readProjectFile(path: string): Promise<string> {
	return readFile(resolve(ROOT_DIR, path), "utf8");
}

function registeredToolNames(): string[] {
	const client = createCuaClient({
		async call() {
			return { ok: true };
		},
		async shutdown() {
			return undefined;
		},
		ready: { type: "ready", version: "test", cuaAvailable: true, cuaVersion: null, cuaImportError: null },
		events: new EventEmitter(),
	});
	const manager = new SandboxManager({
		client,
		config: normalizeConfig({ mode: "localhost" }),
		mode: "localhost",
		env: {},
	});
	return buildAllTools({ manager, client, guard: new ActionGuard() }).map((tool) => tool.name);
}

describe("documentation freshness", () => {
	it("#given localhost docs #when checked #then they describe the current cua_auto backend", async () => {
		// given
		const readme = await readProjectFile("README.md");
		const modes = await readProjectFile("docs/MODES.md");
		const localhostSkill = await readProjectFile("skills/cua-localhost/SKILL.md");
		// when / then
		expect(readme).not.toMatch(/xdotool\s*\/\s*cliclick/);
		expect(readme).not.toContain("cua-agent");
		expect(modes).not.toMatch(/xdotool.*scrot/);
		expect(localhostSkill).not.toMatch(/xdotool.*scrot/);
	});

	it.each([
		{ file: "docs/TOOLS.md", entry: /^### `(cua_\w+)`$/gm },
		{ file: "README.md", entry: /^\| `(cua_\w+)`\s+\|/gm },
		{ file: "skills/cua-overview/SKILL.md", entry: /^\| `(cua_\w+)`\s+\|/gm },
	])(
		"#given the registered tools #when $file is read #then it documents exactly those tools",
		async ({ file, entry }) => {
			// given
			const registered = registeredToolNames();
			// when
			const documented = [...(await readProjectFile(file)).matchAll(entry)].map((match) => match[1]);
			// then
			expect(documented.sort()).toEqual(registered.sort());
		},
	);

	it("#given skill docs #when checked #then they mention the five-skill bundle", async () => {
		// given
		const skills = await readProjectFile("docs/SKILLS.md");
		// when / then
		expect(skills).not.toContain("seven markdown skills");
		expect(skills).toContain("five markdown skills");
	});
});

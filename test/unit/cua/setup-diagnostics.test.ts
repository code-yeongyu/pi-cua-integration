import { describe, expect, it } from "vitest";

import { CuaDaemonExitError } from "../../../src/cua/errors.js";
import { PYTHON_REQUIREMENTS_FILE } from "../../../src/cua/paths.js";
import {
	describeIncompatibleCua,
	describeMissingCua,
	describeStartFailure,
	isSupportedPython,
} from "../../../src/cua/setup-diagnostics.js";

const windows = { executable: "python3", platform: "win32" } as const;
const linux = { executable: "/usr/bin/python3.11", platform: "linux" } as const;

function spawnError(code: string): Error {
	return Object.assign(new Error(`spawn python3 ${code}`), { code });
}

describe("describeStartFailure", () => {
	it("#given the executable is not on the machine #when the spawn fails with ENOENT #then it names the setting to fix", () => {
		const hint = describeStartFailure(spawnError("ENOENT"), windows);
		expect(hint).toContain("'python3' was not found");
		expect(hint).toContain("python.executable");
		expect(hint).toContain("Python 3.12 or 3.13");
	});

	it("#given the Store app alias on Windows #when the daemon exits 9009 #then it explains the alias and the setting", () => {
		const hint = describeStartFailure(new CuaDaemonExitError("cua python daemon exited (code=9009)", 9009), windows);
		expect(hint).toContain("exit 9009");
		expect(hint).toContain("python.executable");
	});

	it("#given exit 9009 outside Windows #when described #then it is not treated as the Store alias", () => {
		expect(describeStartFailure(new CuaDaemonExitError("exited", 9009), linux)).toBeUndefined();
	});

	it("#given a failure that is not about the interpreter #when described #then there is no hint", () => {
		expect(describeStartFailure(new CuaDaemonExitError("exited (code=1)", 1), windows)).toBeUndefined();
		expect(describeStartFailure(new Error("startup timeout"), windows)).toBeUndefined();
	});
});

describe("isSupportedPython", () => {
	it("#given versions around cua's range #when checked #then only 3.12 and 3.13 pass", () => {
		expect(isSupportedPython("3.11.9")).toBe(false);
		expect(isSupportedPython("3.12.0")).toBe(true);
		expect(isSupportedPython("3.13.4")).toBe(true);
		expect(isSupportedPython("3.14.0")).toBe(false);
		expect(isSupportedPython("not a version")).toBeUndefined();
	});
});

describe("describeMissingCua", () => {
	it("#given an interpreter cua does not support #when cua is missing #then it asks for a supported interpreter", () => {
		const hint = describeMissingCua(linux, "3.11.9");
		expect(hint).toContain("Python 3.11.9");
		expect(hint).toContain("not supported by cua");
		expect(hint).toContain("python.executable");
	});

	it("#given a supported interpreter #when cua is missing #then it gives the install command for that interpreter", () => {
		const hint = describeMissingCua(linux, "3.12.4");
		expect(hint).toContain(`/usr/bin/python3.11 -m pip install -r ${PYTHON_REQUIREMENTS_FILE}`);
		expect(hint).not.toContain("not supported");
	});

	it("#given a daemon that reports no version #when cua is missing #then it falls back to the install command", () => {
		expect(describeMissingCua(linux, null)).toContain(`-m pip install -r ${PYTHON_REQUIREMENTS_FILE}`);
	});
});

describe("describeIncompatibleCua", () => {
	it("#given a cua without the API the daemon needs #when described #then it names the version and the pinned-stack command", () => {
		const hint = describeIncompatibleCua(linux, "0.31.22");
		expect(hint).toContain("(0.31.22) is incompatible");
		expect(hint).toContain(`/usr/bin/python3.11 -m pip install -r ${PYTHON_REQUIREMENTS_FILE}`);
	});

	it("#given an interpreter path with a space #when described #then the command quotes it", () => {
		const spaced = { executable: "C:/Program Files/Python313/python.exe", platform: "win32" } as const;
		expect(describeIncompatibleCua(spaced, null)).toContain(
			'"C:/Program Files/Python313/python.exe" -m pip install -r',
		);
	});
});

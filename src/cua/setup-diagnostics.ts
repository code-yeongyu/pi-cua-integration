import { CuaDaemonExitError, hasErrorCode } from "./errors.js";
import { PYTHON_REQUIREMENTS_FILE } from "./paths.js";

/** cmd.exe's "not recognized as a command" exit code, which the Microsoft Store python alias also returns. */
const WINDOWS_COMMAND_NOT_FOUND = 9009;
const SUPPORTED_RANGE = ">=3.12,<3.14";
const SET_EXECUTABLE =
	"set python.executable in ~/.pi/cua.json to the absolute path of a Python 3.12 or 3.13 interpreter";

export interface PythonInterpreter {
	readonly executable: string;
	readonly platform: NodeJS.Platform;
}

/** The fix for a daemon that never started, or undefined when the failure is not an interpreter problem. */
export function describeStartFailure(error: unknown, interpreter: PythonInterpreter): string | undefined {
	if (hasErrorCode(error, "ENOENT")) {
		return `Python executable '${interpreter.executable}' was not found; ${SET_EXECUTABLE}.`;
	}
	if (
		interpreter.platform === "win32" &&
		error instanceof CuaDaemonExitError &&
		error.exitCode === WINDOWS_COMMAND_NOT_FOUND
	) {
		return `'${interpreter.executable}' did not start a Python interpreter (exit 9009, usually the Microsoft Store app alias); ${SET_EXECUTABLE}.`;
	}
	return undefined;
}

/** Whether cua supports this interpreter version; undefined when the version cannot be read. */
export function isSupportedPython(version: string): boolean | undefined {
	const match = /^(\d+)\.(\d+)/.exec(version);
	if (match === null) return undefined;
	const major = Number(match[1]);
	const minor = Number(match[2]);
	return major === 3 && minor >= 12 && minor < 14;
}

function shellQuote(value: string): string {
	return /\s/.test(value) ? `"${value}"` : value;
}

/** The one install command: this package's pinned cua stack, installed into exactly this interpreter. */
export function installCommand(interpreter: PythonInterpreter): string {
	return `${shellQuote(interpreter.executable)} -m pip install -r ${shellQuote(PYTHON_REQUIREMENTS_FILE)}`;
}

/** Why cua could not be imported: an interpreter cua does not support, or cua missing from this one. */
export function describeMissingCua(interpreter: PythonInterpreter, pythonVersion: string | null | undefined): string {
	if (typeof pythonVersion === "string" && isSupportedPython(pythonVersion) === false) {
		return `Python ${pythonVersion} at '${interpreter.executable}' is not supported by cua (it needs Python ${SUPPORTED_RANGE}); ${SET_EXECUTABLE}.`;
	}
	return `The cua package is not installed for '${interpreter.executable}'. Install the pinned stack into that interpreter: ${installCommand(interpreter)}`;
}

/** cua imports but lacks the API the daemon needs (newer cua dropped Localhost); the pinned stack replaces it. */
export function describeIncompatibleCua(interpreter: PythonInterpreter, cuaVersion: string | null): string {
	return `The cua installed for '${interpreter.executable}'${cuaVersion === null ? "" : ` (${cuaVersion})`} is incompatible with this extension. Install the pinned stack into that interpreter: ${installCommand(interpreter)}`;
}

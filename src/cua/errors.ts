export class CuaDaemonExitError extends Error {
	/** The daemon process's exit code; null when a signal ended it. */
	readonly exitCode: number | null;

	constructor(message: string, exitCode: number | null = null) {
		super(message);
		this.name = "CuaDaemonExitError";
		this.exitCode = exitCode;
	}
}

export class CuaDaemonRpcError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CuaDaemonRpcError";
	}
}

export class CuaDaemonStartupTimeoutError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CuaDaemonStartupTimeoutError";
	}
}

export class CuaDaemonRequestTimeoutError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CuaDaemonRequestTimeoutError";
	}
}

export class CuaSandboxModeError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CuaSandboxModeError";
	}
}

export class CuaNoActiveSandboxError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CuaNoActiveSandboxError";
	}
}

export class CuaSandboxNotActiveError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CuaSandboxNotActiveError";
	}
}

export class CuaActionSkippedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CuaActionSkippedError";
	}
}

export class CuaStepFailedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CuaStepFailedError";
	}
}

/** A cua_batch request that cannot run as written, such as a script step that does not parse; none of it ran. */
export class CuaScriptError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CuaScriptError";
	}
}

export class CuaConfigValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "CuaConfigValidationError";
	}
}

/** Whether a daemon call went unanswered: the daemon reported an error, did not answer in time, or has exited. */
export function isDaemonFailure(error: unknown): boolean {
	return (
		error instanceof CuaDaemonRpcError ||
		error instanceof CuaDaemonRequestTimeoutError ||
		error instanceof CuaDaemonExitError
	);
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function errorFromUnknown(error: unknown): Error {
	return error instanceof Error ? error : new Error(String(error));
}

/** The default branch of an exhaustive switch: a type error when a case is missing, a throw if one arrives anyway. */
export function unreachable(value: never): never {
	throw new Error(`Unhandled value: ${JSON.stringify(value)}`);
}

export function hasErrorCode(error: unknown, code: string): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

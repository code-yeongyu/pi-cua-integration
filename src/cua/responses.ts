export interface SandboxSummary {
	readonly name: string;
	readonly mode: "local" | "cloud";
	readonly osType: string;
	readonly status: string;
	readonly createdAt: number;
}

export type ScreenshotMimeType = "image/jpeg" | "image/png";

export interface ScreenshotResult {
	/** Base64 image bytes, already sized for the model; click coordinates are pixels in this image. */
	readonly data: string;
	readonly mimeType: ScreenshotMimeType;
	readonly width: number;
	readonly height: number;
}

/** How the screen ended up after an action: its change held still, nothing changed, or it was still changing at the cap. */
export type SettleOutcome = "settled" | "unchanged" | "changing";

export interface SettledScreenshot extends ScreenshotResult {
	readonly settle: SettleOutcome;
	/** Milliseconds from the end of the action to this screenshot. */
	readonly settleMs: number;
}

/** What an input action reports about the screen after it ran. */
export type AfterAction =
	| { readonly kind: "none" }
	| { readonly kind: "screenshot"; readonly screenshot: SettledScreenshot }
	| { readonly kind: "screenshot-failed"; readonly error: string };

export interface ShellResult {
	readonly stdout: string;
	readonly stderr: string;
	readonly exitCode: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function expectRecord(value: unknown, method: string): Record<string, unknown> {
	if (!isRecord(value)) {
		throw new Error(`Invalid cua daemon response for ${method}: expected object`);
	}
	return value;
}

function expectString(value: unknown, method: string, field: string): string {
	if (typeof value !== "string") {
		throw new Error(`Invalid cua daemon response for ${method}: expected string field '${field}'`);
	}
	return value;
}

function expectNumber(value: unknown, method: string, field: string): number {
	if (typeof value !== "number") {
		throw new Error(`Invalid cua daemon response for ${method}: expected number field '${field}'`);
	}
	return value;
}

function isSandboxMode(value: unknown): value is SandboxSummary["mode"] {
	return value === "local" || value === "cloud";
}

function isScreenshotMimeType(value: unknown): value is ScreenshotMimeType {
	return value === "image/jpeg" || value === "image/png";
}

function isSettleOutcome(value: unknown): value is SettleOutcome {
	return value === "settled" || value === "unchanged" || value === "changing";
}

export function decodePingResult(value: unknown): { ok: boolean; daemonVersion: string } {
	const record = expectRecord(value, "ping");
	if (typeof record["ok"] !== "boolean") {
		throw new Error("Invalid cua daemon response for ping: expected boolean field 'ok'");
	}
	return { ok: record["ok"], daemonVersion: expectString(record["daemon_version"], "ping", "daemon_version") };
}

export function decodeStartSandboxResult(value: unknown): { name: string } {
	const record = expectRecord(value, "start_sandbox");
	return { name: expectString(record["name"], "start_sandbox", "name") };
}

export function decodeListSandboxesResult(value: unknown): ReadonlyArray<SandboxSummary> {
	const record = expectRecord(value, "list_sandboxes");
	const sandboxes = record["sandboxes"];
	if (!Array.isArray(sandboxes)) {
		throw new Error("Invalid cua daemon response for list_sandboxes: expected array field 'sandboxes'");
	}
	return sandboxes.map((entry) => {
		const sandbox = expectRecord(entry, "list_sandboxes");
		const mode = sandbox["mode"];
		if (!isSandboxMode(mode)) {
			throw new Error("Invalid cua daemon response for list_sandboxes: expected sandbox mode 'local' or 'cloud'");
		}
		return {
			name: expectString(sandbox["name"], "list_sandboxes", "name"),
			mode,
			osType: expectString(sandbox["os_type"], "list_sandboxes", "os_type"),
			status: expectString(sandbox["status"], "list_sandboxes", "status"),
			createdAt: expectNumber(sandbox["created_at"], "list_sandboxes", "created_at"),
		};
	});
}

export function decodeScreenshotResult(value: unknown): ScreenshotResult {
	const record = expectRecord(value, "screenshot");
	const mimeType = record["mime"];
	if (!isScreenshotMimeType(mimeType)) {
		throw new Error("Invalid cua daemon response for screenshot: expected mime 'image/jpeg' or 'image/png'");
	}
	return {
		data: expectString(record["data_b64"], "screenshot", "data_b64"),
		mimeType,
		width: expectNumber(record["width"], "screenshot", "width"),
		height: expectNumber(record["height"], "screenshot", "height"),
	};
}

export function decodeAfterAction(value: unknown, method: string): AfterAction {
	const record = expectRecord(value, method);
	const failure = record["screenshot_error"];
	if (typeof failure === "string") {
		return { kind: "screenshot-failed", error: failure };
	}
	if (record["screenshot"] === undefined) {
		return { kind: "none" };
	}
	const screenshot = expectRecord(record["screenshot"], method);
	const settle = screenshot["settle"];
	if (!isSettleOutcome(settle)) {
		throw new Error(
			`Invalid cua daemon response for ${method}: expected settle 'settled', 'unchanged' or 'changing'`,
		);
	}
	return {
		kind: "screenshot",
		screenshot: {
			...decodeScreenshotResult(screenshot),
			settle,
			settleMs: expectNumber(screenshot["settle_ms"], method, "settle_ms"),
		},
	};
}

export function decodeShellResult(value: unknown): ShellResult {
	const record = expectRecord(value, "shell");
	return {
		stdout: expectString(record["stdout"], "shell", "stdout"),
		stderr: expectString(record["stderr"], "shell", "stderr"),
		exitCode: expectNumber(record["exit_code"], "shell", "exit_code"),
	};
}

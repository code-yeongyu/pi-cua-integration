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

/** What an input action reports about the screen after it ran, and whether its app was brought to the front first. */
export type AfterAction = { readonly front: string | undefined } & (
	| { readonly kind: "none" }
	| { readonly kind: "screenshot"; readonly screenshot: SettledScreenshot }
	| { readonly kind: "screenshot-failed"; readonly error: string }
);

export interface ShellResult {
	readonly stdout: string;
	readonly stderr: string;
	readonly exitCode: number;
}

/**
 * A window's accessibility tree as text, its revision for a later `since`, whether the read looks sparse (few
 * elements, or a group with nothing listed in it, so the screen shows more than it), and whether its app came to the
 * front.
 */
export interface UiTree {
	readonly text: string;
	readonly revision: number;
	readonly sparse: boolean;
	readonly front: string | undefined;
}

/**
 * How one batch step went: detail says what an accessibility step did or found, front that its app was brought to the
 * front first, before which dialog open when the batch started on_dialog answered first, and answered which dialogs
 * on_dialog answered after it.
 */
export type StepOutcome = {
	readonly front: string | undefined;
	readonly before: ReadonlyArray<string>;
	readonly answered: ReadonlyArray<string>;
} & ({ readonly ok: true; readonly detail: string | undefined } | { readonly ok: false; readonly error: string });

/** The screen at the end of a batch: settled after its last action, taken as it was, or none. */
export type BatchScreen =
	| { readonly kind: "none" }
	| { readonly kind: "settled"; readonly screenshot: SettledScreenshot }
	| { readonly kind: "captured"; readonly screenshot: ScreenshotResult }
	| { readonly kind: "failed"; readonly error: string };

/**
 * A batch's steps that ran, in order, what the tree and the screen showed at its end, and a dialog left open with the
 * button names on_dialog could answer it with (of a permission request, only the one that denies it). Once every step
 * ran: the share of the target window that changed after the last action, when the batch looked before it, and the
 * buttons the end shows that no earlier tree listed and no step names.
 */
export interface BatchResult {
	readonly steps: ReadonlyArray<StepOutcome>;
	readonly tree: UiTree | undefined;
	readonly treeError: string | undefined;
	readonly screen: BatchScreen;
	readonly dialog: string | undefined;
	readonly dialogAnswers: ReadonlyArray<string>;
	readonly windowChange: number | undefined;
	readonly newButtons: ReadonlyArray<string>;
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

function optionalString(value: unknown, method: string, field: string): string | undefined {
	return value === undefined ? undefined : expectString(value, method, field);
}

function expectBoolean(value: unknown, method: string, field: string): boolean {
	if (typeof value !== "boolean") {
		throw new Error(`Invalid cua daemon response for ${method}: expected boolean field '${field}'`);
	}
	return value;
}

function optionalNumber(value: unknown, method: string, field: string): number | undefined {
	return value === undefined ? undefined : expectNumber(value, method, field);
}

function optionalStrings(value: unknown, method: string, field: string): ReadonlyArray<string> {
	if (value === undefined) {
		return [];
	}
	if (!Array.isArray(value)) {
		throw new Error(`Invalid cua daemon response for ${method}: expected array field '${field}'`);
	}
	return value.map((item) => expectString(item, method, field));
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
	const front = optionalString(record["front"], method, "front");
	const failure = record["screenshot_error"];
	if (typeof failure === "string") {
		return { kind: "screenshot-failed", error: failure, front };
	}
	if (record["screenshot"] === undefined) {
		return { kind: "none", front };
	}
	return {
		kind: "screenshot",
		screenshot: decodeSettledScreenshot(expectRecord(record["screenshot"], method), method),
		front,
	};
}

function decodeSettledScreenshot(screenshot: Record<string, unknown>, method: string): SettledScreenshot {
	const settle = screenshot["settle"];
	if (!isSettleOutcome(settle)) {
		throw new Error(
			`Invalid cua daemon response for ${method}: expected settle 'settled', 'unchanged' or 'changing'`,
		);
	}
	return {
		...decodeScreenshotResult(screenshot),
		settle,
		settleMs: expectNumber(screenshot["settle_ms"], method, "settle_ms"),
	};
}

export function decodeUiTree(value: unknown): UiTree {
	const record = expectRecord(value, "ui_tree");
	return {
		text: expectString(record["text"], "ui_tree", "text"),
		revision: expectNumber(record["revision"], "ui_tree", "revision"),
		sparse: expectBoolean(record["sparse"], "ui_tree", "sparse"),
		front: optionalString(record["front"], "ui_tree", "front"),
	};
}

export function decodeBatchResult(value: unknown): BatchResult {
	const record = expectRecord(value, "batch");
	const steps = record["steps"];
	if (!Array.isArray(steps)) {
		throw new Error("Invalid cua daemon response for batch: expected array field 'steps'");
	}
	return {
		steps: steps.map(decodeStepOutcome),
		tree: record["tree"] === undefined ? undefined : decodeUiTree(record["tree"]),
		treeError: optionalString(record["tree_error"], "batch", "tree_error"),
		screen: decodeBatchScreen(record),
		dialog: optionalString(record["dialog"], "batch", "dialog"),
		dialogAnswers: optionalStrings(record["dialog_answers"], "batch", "dialog_answers"),
		windowChange: optionalNumber(record["window_change"], "batch", "window_change"),
		newButtons: optionalStrings(record["new_buttons"], "batch", "new_buttons"),
	};
}

function decodeStepOutcome(value: unknown): StepOutcome {
	const step = expectRecord(value, "batch");
	const front = optionalString(step["front"], "batch", "front");
	const before = optionalStrings(step["before"], "batch", "before");
	const answered = optionalStrings(step["answered"], "batch", "answered");
	if (step["ok"] === true) {
		return { ok: true, detail: optionalString(step["detail"], "batch", "detail"), front, before, answered };
	}
	return { ok: false, error: expectString(step["error"], "batch", "error"), front, before, answered };
}

function decodeBatchScreen(record: Record<string, unknown>): BatchScreen {
	const failure = record["screenshot_error"];
	if (typeof failure === "string") {
		return { kind: "failed", error: failure };
	}
	if (record["screenshot"] === undefined) {
		return { kind: "none" };
	}
	const screenshot = expectRecord(record["screenshot"], "batch");
	return screenshot["settle"] === undefined
		? { kind: "captured", screenshot: decodeScreenshotResult(screenshot) }
		: { kind: "settled", screenshot: decodeSettledScreenshot(screenshot, "batch") };
}

export function decodeShellResult(value: unknown): ShellResult {
	const record = expectRecord(value, "shell");
	return {
		stdout: expectString(record["stdout"], "shell", "stdout"),
		stderr: expectString(record["stderr"], "shell", "stderr"),
		exitCode: expectNumber(record["exit_code"], "shell", "exit_code"),
	};
}

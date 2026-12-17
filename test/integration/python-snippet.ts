import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const daemonPath = fileURLToPath(new URL("../../python/daemon.py", import.meta.url));
export const pythonExecutable = process.env["PI_CUA_PYTHON"] ?? "python3";

export async function runPythonSnippet(source: string): Promise<unknown> {
	const result = await execFileAsync(pythonExecutable, ["-c", source], {
		env: { ...process.env, PI_CUA_DAEMON_PATH: daemonPath },
		encoding: "utf8",
		maxBuffer: 1024 * 1024,
	});
	const stderr = String(result.stderr).trim();
	if (stderr.length > 0) {
		throw new Error(stderr);
	}
	return JSON.parse(String(result.stdout));
}

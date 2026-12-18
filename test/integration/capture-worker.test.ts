import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { pythonExecutable, runPythonSnippet } from "./python-snippet.js";

const hasPillow = spawnSync(pythonExecutable, ["-c", "import PIL"]).status === 0;

const LOAD_WORKER = `
import importlib
import json
import os
import subprocess
import sys
import time
import types

python_dir = os.path.dirname(os.environ["PI_CUA_DAEMON_PATH"])
package = types.ModuleType("pi_cua")
package.__path__ = [python_dir]
sys.modules.setdefault("pi_cua", package)
worker_module = importlib.import_module("pi_cua.capture_worker")
model_size = importlib.import_module("pi_cua.screen_geometry").model_size

def worker_command(source):
	boot = (
		"import importlib, sys, types, threading\\n"
		"package = types.ModuleType('pi_cua')\\n"
		f"package.__path__ = [{python_dir!r}]\\n"
		"sys.modules['pi_cua'] = package\\n"
		f"{source}\\n"
		"importlib.import_module('pi_cua.capture_worker').serve(Source())\\n"
	)
	return [sys.executable, "-u", "-c", boot]

def children(pid=None):
	found = subprocess.run(["pgrep", "-P", str(pid or os.getpid())], capture_output=True, text=True).stdout.split()
	return [int(child) for child in found]

ANSWERS = """
from PIL import Image

class Source:
	def grab(self, fit):
		span = (1800, 1169)
		return Image.new("RGB", fit(*span), (10, 20, 30)), (-1800, -200), span
"""

HANGS = """
class Source:
	def grab(self, fit):
		threading.Event().wait()
"""

FAILS = """
class Source:
	def grab(self, fit):
		raise RuntimeError("display went away")
"""
`;

describe("capture worker", () => {
	it.skipIf(!hasPillow)(
		"#given a worker whose source answers #when the daemon grabs twice #then it gets the fitted image, origin and span, and one worker serves both",
		async () => {
			// given
			const source = `${LOAD_WORKER}
worker = worker_module.WorkerSource(worker_command(ANSWERS))
grabs = [worker.grab(model_size) for _ in range(2)]
served_by = children()
worker.close()
print(json.dumps({
	"grabs": [[list(image.size), list(origin), list(span), image.getpixel((0, 0))] for image, origin, span in grabs],
	"workers_while_open": len(served_by),
	"workers_after_close": len(children()),
}))
`;
			// when
			const result = await runPythonSnippet(source);
			// then
			const grab = [
				[1280, 831],
				[-1800, -200],
				[1800, 1169],
				[10, 20, 30],
			];
			expect(result).toEqual({ grabs: [grab, grab], workers_while_open: 1, workers_after_close: 0 });
		},
	);

	it.each([
		["hangs", "HANGS", "did not answer within 1 s"],
		["raises", "FAILS", "RuntimeError: display went away"],
	])(
		"#given a worker whose source %s #when the daemon grabs #then the grab fails, the worker process is gone, and the next grab rests without starting another",
		async (_label, fake, reason) => {
			// given
			const source = `${LOAD_WORKER}
worker = worker_module.WorkerSource(worker_command(${fake}), deadline_s=1.0, rest_s=60.0)
errors = []
started = time.monotonic()
for _ in range(2):
	try:
		worker.grab(model_size)
	except worker_module.CaptureWorkerError as error:
		errors.append(str(error))
print(json.dumps({
	"first_failed_with_reason": ${JSON.stringify(reason)} in errors[0],
	"second_rests": errors[1].startswith("the capture worker rests for"),
	"within_deadline": time.monotonic() - started < 5,
	"workers_left": len(children()),
}))
`;
			// when
			const result = await runPythonSnippet(source);
			// then
			expect(result).toEqual({
				first_failed_with_reason: true,
				second_rests: true,
				within_deadline: true,
				workers_left: 0,
			});
		},
	);

	it("#given a worker hung in a capture #when the daemon that started it exits #then the worker exits too", async () => {
		// given
		const source = `${LOAD_WORKER}
daemon_code = (
	"import importlib, os, sys, threading, time, types, subprocess\\n"
	"package = types.ModuleType('pi_cua')\\n"
	f"package.__path__ = [{python_dir!r}]\\n"
	"sys.modules['pi_cua'] = package\\n"
	"worker_module = importlib.import_module('pi_cua.capture_worker')\\n"
	f"worker = worker_module.WorkerSource({worker_command(HANGS)!r}, deadline_s=60.0)\\n"
	"threading.Thread(target=worker.grab, args=(lambda w, h: (w, h),), daemon=True).start()\\n"
	"deadline = time.monotonic() + 10\\n"
	"while time.monotonic() < deadline:\\n"
	"\\tfound = subprocess.run(['pgrep', '-P', str(os.getpid())], capture_output=True, text=True).stdout.split()\\n"
	"\\tif found:\\n"
	"\\t\\tprint(found[0], flush=True)\\n"
	"\\t\\tos._exit(0)\\n"
	"\\ttime.sleep(0.05)\\n"
)
daemon = subprocess.run([sys.executable, "-c", daemon_code], capture_output=True, text=True, timeout=20)
worker_pid = int(daemon.stdout.split()[0])
deadline = time.monotonic() + 10
alive = True
while alive and time.monotonic() < deadline:
	try:
		os.kill(worker_pid, 0)
		time.sleep(0.05)
	except ProcessLookupError:
		alive = False
print(json.dumps({"worker_alive": alive}))
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual({ worker_alive: false });
	});

	it("#given a Windows host #when the daemon discovers its screenshot sources #then it gets the in-process ones, not the worker", async () => {
		// given
		const source = `${LOAD_WORKER}
screen_sources = importlib.import_module("pi_cua.screen_sources")
in_process = (["in-process source"], ["in-process reason"])
screen_sources.discover_local_sources = lambda: in_process
platform, sys.platform = sys.platform, "win32"
found = worker_module.discover(worker_module.WorkerSource(worker_command(ANSWERS)))
sys.platform = platform
print(json.dumps({"in_process": found is in_process}))
`;
		// when
		const result = await runPythonSnippet(source);
		// then
		expect(result).toEqual({ in_process: true });
	});
});

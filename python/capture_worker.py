"""Host screenshots taken in a child process that is killed when a capture fails or hangs.

ScreenCaptureKit can stop answering (seen on macOS 27.3): the abandoned request is never cancelled and keeps a
dispatch queue busy for as long as its process lives, which grew a long-running daemon by about 50 MB a minute.
The in-process sources from screen_sources.py therefore run in this worker. A failed or late capture ends the
worker, so nothing it left behind outlives it, and the worker rests for a while so the next sources serve instead.

Protocol: the daemon writes b"grab\\n"; the worker answers one JSON header line, then width * height * 3 RGB bytes
when the header says ok.
"""

from __future__ import annotations

import importlib
import importlib.util
import json
import os
import selectors
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Sequence
from types import ModuleType
from typing import Any, ClassVar, Final

DEADLINE_S: Final = 8.0
REST_S: Final = 600.0
MAX_REST_S: Final = 3600.0
_PARENT_CHECK_S: Final = 0.5
_PARENT_ENV: Final = "PI_CUA_CAPTURE_PARENT"

Fit = Callable[[int, int], tuple[int, int]]
Grab = tuple[Any, tuple[int, int], tuple[int, int]]


class CaptureWorkerError(RuntimeError):
	"""The capture worker failed, answered late, exited, or is resting after a failure."""


class WorkerSource:
	"""A LocalSource whose captures run in the capture worker process."""

	name: ClassVar[str] = "capture-worker"

	def __init__(
		self, command: Sequence[str] | None = None, *, deadline_s: float = DEADLINE_S, rest_s: float = REST_S
	) -> None:
		self._command = list(command or (sys.executable, "-u", os.path.abspath(__file__)))
		self._deadline_s = deadline_s
		self._rest_s = rest_s
		self._process: subprocess.Popen[bytes] | None = None
		self._resting_until = 0.0
		self._failures = 0
		self._lock = threading.Lock()

	def grab(self, fit: Fit) -> Grab:
		with self._lock:
			resting = self._resting_until - time.monotonic()
			if resting > 0:
				raise CaptureWorkerError(f"the capture worker rests for {resting:.0f} s after a failed capture")
			try:
				header, pixels = self._exchange()
			except CaptureWorkerError:
				self._stop()
				self._failures += 1
				rest = min(self._rest_s * 2 ** (self._failures - 1), MAX_REST_S)
				self._resting_until = time.monotonic() + rest
				raise
			self._failures = 0
		pil = importlib.import_module("PIL.Image")
		size = (header["width"], header["height"])
		image = pil.frombuffer("RGB", size, pixels, "raw", "RGB", 0, 1)
		origin, span = tuple(header["origin"]), tuple(header["span"])
		fitted = fit(*span)
		if image.size != fitted:
			image = image.resize(fitted, pil.Resampling.BOX)
		return image, origin, span

	def close(self) -> None:
		"""End the worker; the next capture starts a new one."""
		with self._lock:
			self._stop()

	def _exchange(self) -> tuple[dict[str, Any], bytes]:
		deadline = time.monotonic() + self._deadline_s
		if self._process is None:
			self._process = subprocess.Popen(
				self._command,
				stdin=subprocess.PIPE,
				stdout=subprocess.PIPE,
				stderr=subprocess.DEVNULL,
				env={**os.environ, _PARENT_ENV: str(os.getpid())},
			)
		process = self._process
		assert process.stdin is not None and process.stdout is not None
		try:
			process.stdin.write(b"grab\n")
			process.stdin.flush()
		except OSError as error:
			raise CaptureWorkerError(f"the capture worker cannot take requests: {error}") from error
		header, pixels = self._read(process.stdout.fileno(), deadline)
		if not header.get("ok"):
			raise CaptureWorkerError(f"the capture worker failed: {header.get('error')}")
		return header, pixels

	def _read(self, fd: int, deadline: float) -> tuple[dict[str, Any], bytes]:
		buffer = bytearray()
		header: dict[str, Any] | None = None
		needed = 0
		with selectors.DefaultSelector() as selector:
			selector.register(fd, selectors.EVENT_READ)
			while True:
				if header is None and (end := buffer.find(b"\n")) >= 0:
					try:
						parsed: dict[str, Any] = json.loads(bytes(buffer[:end]))
					except ValueError as error:
						raise CaptureWorkerError(f"the capture worker answered garbage: {error}") from error
					del buffer[: end + 1]
					header = parsed
					needed = parsed["width"] * parsed["height"] * 3 if parsed.get("ok") else 0
				if header is not None and len(buffer) >= needed:
					return header, bytes(buffer[:needed])
				remaining = deadline - time.monotonic()
				if remaining <= 0 or not selector.select(remaining):
					raise CaptureWorkerError(f"the capture worker did not answer within {self._deadline_s:g} s")
				chunk = os.read(fd, 1 << 20)
				if not chunk:
					raise CaptureWorkerError("the capture worker exited")
				buffer += chunk

	def _stop(self) -> None:
		process, self._process = self._process, None
		if process is None:
			return
		process.kill()
		process.wait()
		for pipe in (process.stdin, process.stdout):
			if pipe is not None:
				pipe.close()


def discover(worker: WorkerSource) -> tuple[list[Any], list[str]]:
	"""The host sources in the order they are tried: the capture worker, then the screencapture tool.

	On Windows the in-process sources stay in the daemon: select() waits only on sockets there, so the daemon could
	not bound its wait on the worker's pipe.
	"""
	from . import screen_sources  # noqa: PLC0415 - loaded lazily so this file also runs as the worker script

	if sys.platform == "win32":
		return screen_sources.discover_local_sources()
	sources: list[Any] = []
	unavailable: list[str] = []
	if any(importlib.util.find_spec(package) for package in ("ScreenCaptureKit", "mss")):
		sources.append(worker)
	else:
		unavailable.append("capture-worker: neither pyobjc-framework-ScreenCaptureKit nor mss is installed")
	cli, reason = screen_sources.screencapture_cli()
	if cli is None:
		unavailable.append(reason)
	else:
		sources.append(cli)
	return sources, unavailable


def serve(source: Any) -> None:
	"""Answer grab requests on stdin with one source until stdin closes or the parent exits."""
	from .screen_geometry import model_size  # noqa: PLC0415 - see discover

	_exit_with_parent()
	out = sys.stdout.buffer
	for _request in sys.stdin.buffer:
		pixels = b""
		try:
			image, origin, span = source.grab(model_size)
			pixels = image.convert("RGB").tobytes()
			header: dict[str, Any] = {"ok": True, "width": image.size[0], "height": image.size[1]}
			header.update(origin=list(origin), span=list(span))
		except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - every failure is reported and ends this worker
			header = {"ok": False, "error": f"{type(error).__name__}: {error}"}
		out.write(json.dumps(header).encode() + b"\n" + pixels)
		out.flush()


def _exit_with_parent() -> None:
	"""Exit once the daemon is gone, even while a capture hangs and no request is read.

	The daemon passes its pid, because it may already be gone (and the worker reparented) when this starts.
	"""
	parent = int(os.environ.get(_PARENT_ENV) or os.getppid())

	def watch() -> None:
		while os.getppid() == parent:
			time.sleep(_PARENT_CHECK_S)
		os._exit(0)

	threading.Thread(target=watch, daemon=True, name="capture-worker-parent").start()


def main() -> None:
	from . import screen_sources  # noqa: PLC0415 - see discover

	sources, unavailable = screen_sources.discover_local_sources()
	if not sources:
		raise SystemExit(f"no in-process screenshot source: {'; '.join(unavailable)}")
	serve(sources[0])


if __name__ == "__main__":
	package = ModuleType("pi_cua")
	package.__path__ = [os.path.dirname(os.path.abspath(__file__))]
	sys.modules.setdefault("pi_cua", package)
	importlib.import_module("pi_cua.capture_worker").main()

#!/usr/bin/env python3
"""pi-cua-integration daemon.

Speaks newline-delimited JSON-RPC on stdin/stdout. Each request is a JSON
object with id (number), method (string), params (object). Each response is
either {id, result} or {id, error: {code, message}}.

Startup emits a single {type: "ready", version, cua_available, cua_version,
cua_import_error, python_version} event.

This daemon depends on the cua Python package for sandbox/agent control
when in use. When cua is missing the daemon still starts and reports the
import error in the ready event so the TypeScript side can warn cleanly.
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK
import importlib
import importlib.util
import json
import os
import sys
import threading
import traceback
from collections.abc import Awaitable, Callable
from types import ModuleType
from typing import Any


def _load_sibling(name: str) -> ModuleType:
	"""Import a module shipped next to this file, whether it runs as a script or is loaded by path."""
	path = os.path.join(os.path.dirname(os.path.abspath(__file__)), f"{name}.py")
	spec = importlib.util.spec_from_file_location(f"pi_cua_{name}", path)
	assert spec is not None and spec.loader is not None
	module = importlib.util.module_from_spec(spec)
	# dataclasses resolve string annotations through sys.modules, so register before executing.
	sys.modules[spec.name] = module
	spec.loader.exec_module(module)
	return module


input_actions = _load_sibling("input_actions")
screen_capture = _load_sibling("screen_capture")
screen_settle = _load_sibling("screen_settle")
screen_sources = _load_sibling("screen_sources")

DAEMON_VERSION = "0.2.0"


def _emit(event: dict[str, Any]) -> None:
	sys.stdout.write(json.dumps(event, separators=(",", ":"), ensure_ascii=False))
	sys.stdout.write("\n")
	sys.stdout.flush()


def _log(level: str, message: str) -> None:
	_emit({"type": "log", "level": level, "message": message})


def _target_key(kind: str | None, name: str | None) -> str:
	return f"{kind}:{name or ''}"


def _load_cua() -> tuple[Any, Any, Any, Any, bool, str | None, str | None]:
	try:
		cua_module = importlib.import_module("cua")
		return (
			cua_module,
			getattr(cua_module, "Sandbox"),
			getattr(cua_module, "Image"),
			getattr(cua_module, "Localhost"),
			True,
			getattr(cua_module, "__version__", None),
			None,
		)
	except Exception as error:  # noqa: BLE001
		return None, None, None, None, False, None, f"{type(error).__name__}: {error}"


cua, Sandbox, Image, Localhost, _CUA_AVAILABLE, _CUA_VERSION, _CUA_IMPORT_ERROR = _load_cua()


class CuaUnavailableError(RuntimeError):
	"""Raised when a request requires cua but the package is not importable."""


def _require_cua() -> None:
	if not _CUA_AVAILABLE:
		raise CuaUnavailableError(
			f"cua Python package is not installed: {_CUA_IMPORT_ERROR}. Install with 'pip install cua'."
		)


def _image_from_params(params: dict[str, Any]) -> Any:
	_require_cua()
	os_type = params.get("os") or "linux"
	version = params.get("version")
	kind = params.get("kind") or "container"
	constructor = {
		"linux": Image.linux,
		"macos": Image.macos,
		"windows": Image.windows,
		"android": Image.android,
	}.get(os_type)
	if constructor is None:
		raise ValueError(f"Unsupported os: {os_type}")
	# SDK >= 0.1.6: Image is a dataclass; `kind`/`version` are fields, not
	# callable methods (calling them raised TypeError and the params were
	# silently dropped). The classmethods accept them as parameters.
	kwargs: dict[str, Any] = {}
	if version is not None:
		kwargs["version"] = version
	if kind in {"vm", "container"}:
		kwargs["kind"] = kind
	else:
		_log("debug", f"Ignoring unsupported image kind {kind!r}")
	try:
		return constructor(**kwargs)
	except TypeError as error:
		# Older SDKs whose classmethods do not accept these parameters:
		# build with defaults and try the legacy builder methods.
		_log("debug", f"Image constructor rejected {kwargs!r}: {error}; trying legacy builder methods")
		image = constructor()
		if version is not None:
			try:
				image = image.version(version)
			except Exception as error:  # noqa: BLE001
				_log("debug", f"Ignoring unsupported image version {version!r}: {error}")
		if kind in {"vm", "container"}:
			try:
				image = image.kind(kind)
			except Exception as error:  # noqa: BLE001
				_log("debug", f"Ignoring unsupported image kind {kind!r}: {error}")
		return image


def _runtime_from_name(name: str | None) -> Any:
	if name is None or name == "auto":
		return None
	cua_runtime = importlib.import_module("cua_sandbox.runtime")

	mapping = {
		"docker": getattr(cua_runtime, "DockerRuntime", None),
		"qemu": getattr(cua_runtime, "QEMURuntime", None),
		"lume": getattr(cua_runtime, "LumeRuntime", None),
		"tart": getattr(cua_runtime, "TartRuntime", None),
	}
	cls = mapping.get(name)
	if cls is None:
		raise ValueError(f"Unsupported runtime: {name}")
	return cls()


class Daemon:
	def __init__(self) -> None:
		self._sandboxes: dict[str, Any] = {}
		self._localhost: Any | None = None
		self._sandbox_meta: dict[str, dict[str, Any]] = {}
		self._screens = screen_capture.ScreenCapture(_log, screen_sources.discover_local_sources)
		self._lock: asyncio.Lock | None = None
		self._stop: asyncio.Event | None = None

	def _ensure_async_primitives(self) -> None:
		if self._lock is None:
			self._lock = asyncio.Lock()
		if self._stop is None:
			self._stop = asyncio.Event()

	async def _get_localhost(self) -> Any:
		_require_cua()
		if self._localhost is None:
			assert Localhost is not None
			self._localhost = await Localhost.connect()
		return self._localhost

	async def _resolve_target(self, params: dict[str, Any]) -> Any:
		kind = params.get("target_kind")
		if kind == "localhost":
			return await self._get_localhost()
		if kind == "sandbox":
			name = params.get("target_name")
			if not isinstance(name, str):
				raise ValueError("Sandbox target requires target_name (string).")
			sandbox = self._sandboxes.get(name)
			if sandbox is None:
				raise ValueError(f"Sandbox '{name}' is not active.")
			return sandbox
		raise ValueError(f"Unknown target_kind: {kind!r}")

	async def handle_ping(self, _params: dict[str, Any]) -> dict[str, Any]:
		return {"ok": True, "daemon_version": DAEMON_VERSION}

	async def handle_start_sandbox(self, params: dict[str, Any]) -> dict[str, Any]:
		_require_cua()
		mode = params.get("mode")
		if mode not in {"local", "cloud"}:
			raise ValueError(f"start_sandbox requires mode in {{local, cloud}}, got {mode!r}")
		os_type = params.get("os") or "linux"
		name = params.get("name")
		image = _image_from_params(params)
		assert Sandbox is not None
		create_kwargs: dict[str, Any] = {}
		if name is not None:
			create_kwargs["name"] = name
		if mode == "local":
			create_kwargs["local"] = True
			runtime = _runtime_from_name(params.get("runtime"))
			if runtime is not None:
				create_kwargs["runtime"] = runtime
		else:
			api_key = params.get("api_key")
			if api_key is not None:
				create_kwargs["api_key"] = api_key
			region = params.get("region")
			if region is not None:
				create_kwargs["region"] = region
		sandbox = await Sandbox.create(image, **create_kwargs)
		resolved_name = getattr(sandbox, "name", None) or name or f"sb-{len(self._sandboxes) + 1}"
		self._sandboxes[resolved_name] = sandbox
		self._sandbox_meta[resolved_name] = {
			"mode": mode,
			"os_type": os_type,
			"created_at": asyncio.get_running_loop().time(),
		}
		return {"name": resolved_name}

	async def handle_stop_sandbox(self, params: dict[str, Any]) -> dict[str, Any]:
		_require_cua()
		name = params.get("name")
		if not isinstance(name, str):
			raise ValueError("stop_sandbox requires name (string).")
		sandbox = self._sandboxes.pop(name, None)
		self._sandbox_meta.pop(name, None)
		self._screens.forget(_target_key("sandbox", name))
		if sandbox is None:
			raise ValueError(f"Sandbox '{name}' is not active.")
		try:
			await sandbox.destroy()
		except Exception as error:  # noqa: BLE001
			# Some cua versions only support disconnect()
			try:
				await sandbox.disconnect()
			except Exception:  # noqa: BLE001
				raise error
		return {"ok": True}

	async def handle_list_sandboxes(self, _params: dict[str, Any]) -> dict[str, Any]:
		entries: list[dict[str, Any]] = []
		for name, sandbox in self._sandboxes.items():
			meta = self._sandbox_meta.get(name, {})
			entries.append(
				{
					"name": name,
					"mode": meta.get("mode", "local"),
					"os_type": meta.get("os_type", "linux"),
					"status": getattr(sandbox, "status", "running") if hasattr(sandbox, "status") else "running",
					"created_at": meta.get("created_at", 0),
				}
			)
		return {"sandboxes": entries}

	def _target_point(self, params: dict[str, Any], x: Any, y: Any) -> tuple[int, int]:
		"""Pixel coordinates from the target's latest screenshot, mapped to the target's own coordinates."""
		key = _target_key(params.get("target_kind"), params.get("target_name"))
		return self._screens.to_target(key, int(x), int(y))

	async def handle_screenshot(self, params: dict[str, Any]) -> dict[str, Any]:
		target = await self._resolve_target(params)
		kind = params.get("target_kind")
		frame = await self._screens.capture(
			_target_key(kind, params.get("target_name")), target, localhost=kind == "localhost"
		)
		return frame.to_result()

	async def _act(self, params: dict[str, Any], target: Any, action: Callable[[], Awaitable[None]]) -> dict[str, Any]:
		"""Run an input action; with screenshot set, also answer with the screen once the result has settled."""
		if not params.get("screenshot"):
			await action()
			return {"ok": True}
		kind = params.get("target_kind")
		key = _target_key(kind, params.get("target_name"))

		async def look() -> Any:
			frame = await self._screens.peek(key, target, localhost=kind == "localhost")
			return screen_settle.Look(frame, screen_settle.cells_of(frame.data))

		before = await look()
		await action()
		try:
			settled = await screen_settle.settle(look, before)
		except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - the action already ran, so it must not be reported as failed
			message = f"{type(error).__name__}: {error}"
			_log("warning", f"Screenshot after the action failed: {message}")
			return {"ok": True, "screenshot_error": message}
		frame = settled.look.frame
		self._screens.remember(key, frame)
		return {
			"ok": True,
			"screenshot": {**frame.to_result(), "settle": settled.outcome, "settle_ms": round(settled.elapsed_ms)},
		}

	async def handle_click(self, params: dict[str, Any]) -> dict[str, Any]:
		target = await self._resolve_target(params)
		request = input_actions.Click(
			point=self._target_point(params, params["x"], params["y"]),
			button=input_actions.parse_button(str(params.get("button", "left"))),
			clicks=int(params.get("clicks", 1)),
			modifiers=tuple(str(key) for key in params.get("modifiers") or ()),
		)
		return await self._act(params, target, lambda: input_actions.click(target, request))

	async def handle_move(self, params: dict[str, Any]) -> dict[str, Any]:
		target = await self._resolve_target(params)
		point = self._target_point(params, params["x"], params["y"])
		return await self._act(params, target, lambda: input_actions.move(target, point))

	async def handle_drag(self, params: dict[str, Any]) -> dict[str, Any]:
		target = await self._resolve_target(params)
		start = self._target_point(params, params["from_x"], params["from_y"])
		end = self._target_point(params, params["to_x"], params["to_y"])
		return await self._act(params, target, lambda: input_actions.drag(target, start, end))

	async def handle_type(self, params: dict[str, Any]) -> dict[str, Any]:
		target = await self._resolve_target(params)
		text = str(params["text"])
		return await self._act(params, target, lambda: input_actions.type_text(target, text))

	async def handle_key(self, params: dict[str, Any]) -> dict[str, Any]:
		target = await self._resolve_target(params)
		keys = params["keys"]
		chords = [str(chord) for chord in (keys if isinstance(keys, list) else [keys])]
		return await self._act(params, target, lambda: input_actions.press(target, chords))

	async def handle_scroll(self, params: dict[str, Any]) -> dict[str, Any]:
		target = await self._resolve_target(params)
		point = self._target_point(params, params["x"], params["y"])
		delta = (int(params.get("scroll_x", params.get("dx", 0))), int(params.get("scroll_y", params.get("dy", 0))))
		return await self._act(params, target, lambda: input_actions.scroll(target, point, delta))

	async def handle_shell(self, params: dict[str, Any]) -> dict[str, Any]:
		target = await self._resolve_target(params)
		command = str(params["command"])
		shell = getattr(target, "shell", None)
		if shell is None or not hasattr(shell, "run"):
			raise RuntimeError("Target has no .shell.run method")
		timeout_ms = params.get("timeout_ms")
		kwargs: dict[str, Any] = {}
		if timeout_ms is not None:
			kwargs["timeout"] = int(timeout_ms) / 1000.0
		result = await shell.run(command, **kwargs)
		stdout = getattr(result, "stdout", "") or ""
		stderr = getattr(result, "stderr", "") or ""
		exit_code = int(getattr(result, "exit_code", getattr(result, "returncode", 0)))
		return {"stdout": stdout, "stderr": stderr, "exit_code": exit_code}

	async def handle_shutdown(self, _params: dict[str, Any]) -> dict[str, Any]:
		for name in list(self._sandboxes.keys()):
			try:
				await self.handle_stop_sandbox({"name": name})
			except Exception as error:  # noqa: BLE001
				_log("warning", f"Failed to stop sandbox '{name}' on shutdown: {error}")
		if self._localhost is not None:
			try:
				await self._localhost.disconnect()
			except Exception as error:  # noqa: BLE001
				_log("warning", f"Failed to disconnect localhost on shutdown: {error}")
		if self._stop is not None:
			self._stop.set()
		return {"ok": True}

	async def dispatch(self, request: dict[str, Any]) -> dict[str, Any]:
		method = request.get("method")
		params = request.get("params") or {}
		handler_name = f"handle_{method}"
		handler = getattr(self, handler_name, None)
		if handler is None:
			raise ValueError(f"Unknown method: {method!r}")
		assert self._lock is not None
		async with self._lock:
			return await handler(params)

	async def run(self) -> None:
		self._ensure_async_primitives()
		_emit(
			{
				"type": "ready",
				"version": DAEMON_VERSION,
				"cuaAvailable": _CUA_AVAILABLE,
				"cuaVersion": _CUA_VERSION,
				"cuaImportError": _CUA_IMPORT_ERROR,
				"pythonVersion": "%d.%d.%d" % sys.version_info[:3],
			}
		)
		loop = asyncio.get_running_loop()
		assert self._stop is not None
		# None is the EOF sentinel; an empty bytes item is a blank input line.
		line_queue: asyncio.Queue[bytes | None] = asyncio.Queue()

		def _deliver(item: bytes | None) -> bool:
			try:
				loop.call_soon_threadsafe(line_queue.put_nowait, item)
				return True
			except RuntimeError:
				# Event loop already closed (daemon shutting down).
				return False

		def _pump_stdin() -> None:
			# CPython's Windows proactor cannot register plain fds (e.g.
			# sys.stdin) with IOCP: _register_with_iocp passes obj.fileno()
			# to CreateIoCompletionPort which expects a HANDLE (bpo-26832).
			# Read stdin in a worker thread and feed the queue thread-safely.
			# Read raw bytes on fd 0 (unbuffered): a blocked buffered reader
			# would hold the stdin lock at interpreter shutdown and abort.
			partial = b""
			try:
				while True:
					chunk = os.read(0, 4096)
					if not chunk:
						break
					partial += chunk
					while b"\n" in partial:
						line, partial = partial.split(b"\n", 1)
						if not _deliver(line):
							return
			except OSError as error:
				# Log on the loop thread so stdout writes never interleave.
				message = f"stdin reader stopped: {type(error).__name__}: {error}"
				try:
					loop.call_soon_threadsafe(_log, "warning", message)
				except RuntimeError:
					return
			if partial:
				_deliver(partial)
			_deliver(None)

		threading.Thread(target=_pump_stdin, daemon=True, name="cua-stdin").start()
		while not self._stop.is_set():
			line = await line_queue.get()
			if line is None:
				break
			text = line.decode("utf-8", errors="replace").strip()
			if not text:
				continue
			try:
				request = json.loads(text)
			except json.JSONDecodeError as error:
				_emit(
					{
						"id": 0,
						"error": {
							"code": -32700,
							"message": f"Parse error: {error}",
						},
					}
				)
				continue
			request_id = request.get("id", 0)
			if request.get("method") == "shutdown":
				_emit({"id": request_id, "result": {"ok": True}})
				try:
					await self.handle_shutdown({})
				except Exception as error:  # noqa: BLE001
					_log("warning", f"Failed to finish shutdown: {type(error).__name__}: {error}")
				break
			asyncio.create_task(self._handle_request(request_id, request))

	async def _handle_request(self, request_id: int, request: dict[str, Any]) -> None:
		try:
			result = await self.dispatch(request)
			_emit({"id": request_id, "result": result})
		except CuaUnavailableError as error:
			_emit({"id": request_id, "error": {"code": -32001, "message": str(error)}})
		except ValueError as error:
			_emit({"id": request_id, "error": {"code": -32602, "message": str(error)}})
		except Exception as error:  # noqa: BLE001
			_emit(
				{
					"id": request_id,
					"error": {
						"code": -32603,
						"message": f"{type(error).__name__}: {error}",
						"data": traceback.format_exc(),
					},
				}
			)


def main() -> None:
	asyncio.run(Daemon().run())


if __name__ == "__main__":
	main()

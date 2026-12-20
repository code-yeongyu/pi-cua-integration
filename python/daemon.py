#!/usr/bin/env python3
"""pi-cua-integration daemon.

Speaks newline-delimited JSON-RPC on stdin/stdout. Each request is a JSON
object with id (number), method (string), params (object). Each response is
either {id, result} or {id, error: {code, message}}.

Startup emits a single {type: "ready", version, cuaAvailable, cuaVersion,
cuaImportError, cuaIncompatible, pythonVersion} event. cuaIncompatible is true
when cua imports but lacks the API below (newer cua dropped Localhost).

This daemon depends on the cua Python package for sandbox/agent control
when in use. When cua is missing the daemon still starts and reports the
import error in the ready event so the TypeScript side can warn cleanly.
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK
import importlib
import json
import os
import sys
import threading
import traceback
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import replace
from types import ModuleType
from typing import Any, TypeVar


def _import_siblings(*names: str) -> tuple[ModuleType, ...]:
	"""Import the modules shipped next to this file, whether it runs as a script or is loaded by path.

	They load as the pi_cua package, so they import one another relatively without this directory on sys.path.
	"""
	package = ModuleType("pi_cua")
	package.__path__ = [os.path.dirname(os.path.abspath(__file__))]
	sys.modules.setdefault("pi_cua", package)
	return tuple(importlib.import_module(f"pi_cua.{name}") for name in names)


action_batch, ax_api, ax_session, batch_steps, host_background, host_input, host_pointer = _import_siblings(
	"action_batch", "ax_api", "ax_session", "batch_steps", "host_background", "host_input", "host_pointer"
)
input_actions, screen_capture, screen_settle, screen_sources, skylight = _import_siblings(
	"input_actions", "screen_capture", "screen_settle", "screen_sources", "skylight"
)

DAEMON_VERSION = "0.2.0"
T = TypeVar("T")


def _emit(event: dict[str, Any]) -> None:
	sys.stdout.write(json.dumps(event, separators=(",", ":"), ensure_ascii=False))
	sys.stdout.write("\n")
	sys.stdout.flush()


def _log(level: str, message: str) -> None:
	_emit({"type": "log", "level": level, "message": message})


def _target_key(kind: str | None, name: str | None) -> str:
	return f"{kind}:{name or ''}"


REQUIRED_CUA_API = ("Sandbox", "Image", "Localhost")
INSTALL_COMMAND = f"{sys.executable} -m pip install -r {os.path.join(os.path.dirname(os.path.abspath(__file__)), 'requirements.txt')}"


def _load_cua() -> tuple[Any, Any, Any, Any, bool, str | None, str | None, bool]:
	"""Import cua; returns (module, Sandbox, Image, Localhost, available, version, import_error, incompatible)."""
	try:
		cua_module = importlib.import_module("cua")
	except Exception as error:  # noqa: BLE001
		return None, None, None, None, False, None, f"{type(error).__name__}: {error}", False
	version = getattr(cua_module, "__version__", None)
	missing = [name for name in REQUIRED_CUA_API if not hasattr(cua_module, name)]
	if missing:
		installed = f"cua {version}" if version else "the installed cua"
		return (
			None,
			None,
			None,
			None,
			False,
			version,
			f"{installed} is incompatible: it has no {', '.join(missing)}. Install the pinned stack: {INSTALL_COMMAND}",
			True,
		)
	return (
		cua_module,
		getattr(cua_module, "Sandbox"),
		getattr(cua_module, "Image"),
		getattr(cua_module, "Localhost"),
		True,
		version,
		None,
		False,
	)


(
	cua,
	Sandbox,
	Image,
	Localhost,
	_CUA_AVAILABLE,
	_CUA_VERSION,
	_CUA_IMPORT_ERROR,
	_CUA_INCOMPATIBLE,
) = _load_cua()


class CuaUnavailableError(RuntimeError):
	"""Raised when a request requires cua but the package is not importable."""


def _require_cua() -> None:
	if not _CUA_AVAILABLE:
		raise CuaUnavailableError(
			f"cua Python package is not usable: {_CUA_IMPORT_ERROR}. Install the pinned stack: {INSTALL_COMMAND}"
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
		self._ax = ax_session.AxSession(ax_api.load)
		self._clock = screen_settle.MONOTONIC
		self._where = host_pointer.location
		self._background = host_background.BackgroundDesk(self._ax, skylight.load)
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
		look = self._looker(key, target, kind)
		before = await look()
		await action()
		try:
			settled = await screen_settle.settle(look, before, self._clock)
		except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - the action already ran, so it must not be reported as failed
			message = f"{type(error).__name__}: {error}"
			_log("warning", f"Screenshot after the action failed: {message}")
			return {"ok": True, "screenshot_error": message}
		return {"ok": True, "screenshot": self._shown(key, settled)}

	async def handle_click(self, params: dict[str, Any]) -> dict[str, Any]:
		return await self._input("click", params)

	async def handle_move(self, params: dict[str, Any]) -> dict[str, Any]:
		return await self._input("move", params)

	async def handle_drag(self, params: dict[str, Any]) -> dict[str, Any]:
		return await self._input("drag", params)

	async def handle_type(self, params: dict[str, Any]) -> dict[str, Any]:
		return await self._input("type", params)

	async def handle_key(self, params: dict[str, Any]) -> dict[str, Any]:
		return await self._input("key", params)

	async def handle_scroll(self, params: dict[str, Any]) -> dict[str, Any]:
		return await self._input("scroll", params)

	async def handle_ui_tree(self, params: dict[str, Any]) -> dict[str, Any]:
		if params.get("target_kind") != "localhost":
			raise ax_api.AxUnavailableError(
				"The accessibility tree is read from the macOS host in localhost mode; this target has none."
				+ " Use screenshots and pixel actions."
			)
		target = await self._resolve_target(params)
		request = ax_session.TreeRequest.parse(params)
		if request.app is None and request.named_in is not None:
			request = replace(request, app=await asyncio.to_thread(self._ax.named_app, request.named_in))
		front = await self._desk(params).ready_app(request.app)
		geometry = await self._ax_geometry(target)
		snapshot = await asyncio.to_thread(self._ax.read, request.app, geometry, request.limits)
		if front is not None and snapshot.sparse:
			# An app that just came to the front may still be filling in its window, as a web view does once active.
			await self._clock.sleep(ax_session.SPARSE_SETTLE_S)
			snapshot = await asyncio.to_thread(self._ax.read, request.app, geometry, request.limits)
		tree = self._ax.tree(request, snapshot)
		return tree if front is None else {**tree, "front": front}

	async def handle_warm(self, params: dict[str, Any]) -> dict[str, Any]:
		"""Get the host's first accessibility read ready without reading a tree: its connection, the accessibility API
		and the screenshot elements are placed in, which that read would otherwise wait for. A sandbox needs nothing."""
		if params.get("target_kind") == "localhost":
			target = await self._resolve_target(params)
			await asyncio.to_thread(lambda: self._ax.api)
			await self._ax_geometry(target)
		return {"ok": True}

	async def _lending(self, run: Callable[[], Awaitable[T]]) -> tuple[T, str | None]:
		"""Run what may hover, then give back the pointer a hover borrowed, once its screenshot is taken (see
		pointer_loan): the result, and why the pointer went back early if it did."""
		try:
			result = await run()
		finally:
			ended = await asyncio.to_thread(self._background.loan.give_back)
		return result, ended

	async def handle_batch(self, params: dict[str, Any]) -> dict[str, Any]:
		target = await self._resolve_target(params)
		kind = params.get("target_kind")
		key = _target_key(kind, params.get("target_name"))
		app = ax_session.text_param(params.get("app")) or self._ax.app
		device, desk = self._device(params, target, app), self._desk(params)
		plan = batch_steps.parse(
			params, self._input_parser(key, device), on_host=desk is not None, tree_seen=self._ax.revision is not None
		)
		host = action_batch.Host(
			look=self._looker(key, target, kind),
			session=self._ax,
			app=app,
			geometry=lambda: self._ax_geometry(target),
			clock=self._clock,
			device=device,
			desk=desk,
		)
		outcome, ended = await self._lending(lambda: action_batch.run(plan, host))
		result: dict[str, Any] = {"steps": outcome.log, **outcome.errors}
		if outcome.tree is not None:
			result["tree"] = outcome.tree
		if outcome.screen is not None:
			result["screenshot"] = self._shown(key, outcome.screen)
		if outcome.dialog is not None:
			result.update(dialog=outcome.dialog.describe(), dialog_answers=list(outcome.dialog.answers()))
		if outcome.window_change is not None:
			result["window_change"] = round(outcome.window_change, 3)
		if outcome.new_buttons:
			result["new_buttons"] = list(outcome.new_buttons)
		return _after_loan(result, ended)

	async def _input(self, kind: str, params: dict[str, Any]) -> dict[str, Any]:
		target = await self._resolve_target(params)
		key = _target_key(params.get("target_kind"), params.get("target_name"))
		desk = self._desk(params)
		step = self._input_parser(key, self._device(params, target, self._ax.app))(kind, params)
		front = None if desk is None or step.point is None else await desk.ready_at(step.kind, step.point)
		result, ended = await self._lending(lambda: self._act(params, target, step.run))
		result = _after_loan(result, ended)
		return result if front is None else {**result, "front": front}

	def _desk(self, params: Mapping[str, Any]) -> Any:
		"""What comes before input on the macOS host in localhost mode (see host_input); None for a sandbox."""
		if params.get("target_kind") != "localhost":
			return None
		return host_input.HostInput(self._ax, self._clock, background=_in_background(params))

	def _device(self, params: Mapping[str, Any], target: Any, app: str | None) -> Any:
		"""A target's input: on the host in the background, to windows through SkyLight, scoped to the app the request
		acts in (see host_background); on the host in front, presses that wait until the pointer reads where they go;
		a sandbox's as it comes."""
		if params.get("target_kind") != "localhost":
			return input_actions.Device(target)
		if _in_background(params):
			return self._background.device(app)
		return input_actions.Device(target, self._where)

	def _input_parser(self, key: str, device: Any) -> Callable[[str, Mapping[str, Any]], Any]:
		"""Parse input requests for a target into batch input steps, mapping their pixels through its latest screenshot."""

		def parse(kind: str, request: Mapping[str, Any]) -> Any:
			action = input_actions.request(kind, request, lambda x, y: self._screens.to_target(key, x, y))
			return batch_steps.Input(action.kind, action.point, lambda: action.run(device))

		return parse

	def _looker(self, key: str, target: Any, kind: Any) -> Callable[[], Awaitable[Any]]:
		"""Look at a target's screen, with the cells settling compares, without changing how later clicks map."""

		async def look() -> Any:
			frame = await self._screens.peek(key, target, localhost=kind == "localhost")
			return screen_settle.Look(frame, screen_settle.cells_of(frame.data))

		return look

	def _shown(self, key: str, screen: Any) -> dict[str, Any]:
		"""The screenshot result of a look shown to the model, settled or not; later clicks map through it."""
		settled = isinstance(screen, screen_settle.Settled)
		look = screen.look if settled else screen
		self._screens.remember(key, look.frame)
		result = dict(look.frame.to_result())
		if settled:
			result.update(settle=screen.outcome, settle_ms=round(screen.elapsed_ms))
		return result

	async def _ax_geometry(self, target: Any) -> Any:
		"""How element frames map to screenshot pixels: through the latest screenshot, else one taken now."""
		key = _target_key("localhost", None)
		geometry = self._screens.latest(key)
		if geometry is not None:
			return geometry
		try:
			return (await self._screens.capture(key, target, localhost=True)).geometry
		except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - element ids still work without coordinates
			_log("warning", f"No screenshot to place accessibility elements in: {type(error).__name__}: {error}")
			return None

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
				"cuaIncompatible": _CUA_INCOMPATIBLE,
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
		except ax_api.AxUnavailableError as error:
			_emit({"id": request_id, "error": {"code": -32004, "message": str(error)}})
		except (host_input.BackgroundRefusal, skylight.SkylightUnavailableError) as error:
			_emit({"id": request_id, "error": {"code": -32005, "message": str(error)}})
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


def _after_loan(result: dict[str, Any], ended: str | None) -> dict[str, Any]:
	"""A screenshot from a request whose hover gave the pointer back early may not show what the hover showed, so why it
	went back replaces it."""
	if ended is None or "screenshot" not in result:
		return result
	return {**{key: value for key, value in result.items() if key != "screenshot"}, "screenshot_error": ended}


def _in_background(params: Mapping[str, Any]) -> bool:
	"""Whether host input leaves the front app and the pointer to the user: unless the request turns it off."""
	return params.get("background") is not False


def main() -> None:
	asyncio.run(Daemon().run())


if __name__ == "__main__":
	main()

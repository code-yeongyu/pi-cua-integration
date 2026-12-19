"""Model-ready screenshots and the geometry that maps their pixels back to the target.

Every frame fits MODEL_MAX_LONG_EDGE and MODEL_MAX_PIXELS, so no model provider
resizes it again server-side, and carries a Geometry that maps each image pixel
back to the target's own coordinates (screen points on the host).

Localhost frames always show the main display, the one at the global origin
(0, 0): the in-process sources from screen_sources.py are tried fastest first,
and cua's own screenshot is the last resort. A source that fails or takes over
SOURCE_BUDGET_S is passed over for STALL_S, so a capture service that stopped
answering costs its budget once instead of every look of a settle. Sandbox
frames come from cua, as JPEG when the sandbox can encode it.
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK - the daemon runs on asyncio and stays dependency-free aside from cua
import base64
import functools
import importlib
import inspect
import io
import struct
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, ClassVar, Final, Literal, Protocol, TypedDict

from .screen_geometry import Geometry, model_size

JPEG_QUALITY: Final = 80
# On a Mac whose in-process capture stalled, ScreenCaptureKit gave up after 5 s and mss (CGWindowListCreateImage)
# answered after 30 s, while cua's own screenshot (the screencapture tool) took 0.1 s; they take well under 1 s otherwise.
SOURCE_BUDGET_S: Final = 2.0
STALL_S: Final = 60.0

Mime = Literal["image/jpeg", "image/png"]
Log = Callable[[str, str], None]


class CaptureError(RuntimeError):
	"""cua returned a screenshot this module cannot read."""


class ScreenshotResult(TypedDict):
	"""The daemon's screenshot response, decoded by src/cua/client.ts."""

	data_b64: str
	mime: Mime
	width: int
	height: int
	scale_x: float
	scale_y: float
	origin_x: int
	origin_y: int
	source: str
	capture_ms: float
	encode_ms: float


@dataclass(frozen=True, slots=True)
class Frame:
	"""An encoded screenshot, the geometry its pixels cover, and what producing it cost."""

	data: bytes
	mime: Mime
	geometry: Geometry
	source: str
	capture_ms: float
	encode_ms: float

	def to_result(self) -> ScreenshotResult:
		geometry = self.geometry
		return {
			"data_b64": base64.b64encode(self.data).decode("ascii"),
			"mime": self.mime,
			"width": geometry.image_width,
			"height": geometry.image_height,
			"scale_x": geometry.scale_x,
			"scale_y": geometry.scale_y,
			"origin_x": geometry.origin_x,
			"origin_y": geometry.origin_y,
			"source": self.source,
			"capture_ms": round(self.capture_ms, 2),
			"encode_ms": round(self.encode_ms, 2),
		}


class LocalSource(Protocol):
	"""Grabs the host's main display in process (see screen_sources.py)."""

	name: ClassVar[str]

	def grab(self, fit: Callable[[int, int], tuple[int, int]]) -> tuple[Any, tuple[int, int], tuple[int, int]]:
		"""Return the display image sized by fit(span), the display origin, and its span in target points."""
		...


Discover = Callable[[], tuple[Sequence[LocalSource], Sequence[str]]]


class ScreenCapture:
	"""Takes model-ready screenshots and maps model coordinates back through each target's latest one."""

	def __init__(self, log: Log, discover: Discover, now: Callable[[], float] = time.monotonic) -> None:
		self._log = log
		self._discover = discover
		self._now = now
		self._local_sources: Sequence[LocalSource] | None = None
		self._passed_over: dict[str, float] = {}
		self._latest: dict[str, Geometry] = {}
		self._png_only: set[str] = set()

	async def capture(self, key: str, target: Any, *, localhost: bool) -> Frame:
		"""Screenshot a target and remember how its pixels map back for later clicks."""
		frame = await self.peek(key, target, localhost=localhost)
		self.remember(key, frame)
		return frame

	async def peek(self, key: str, target: Any, *, localhost: bool) -> Frame:
		"""Screenshot a target without changing how later clicks map."""
		return await (self._localhost_frame(key, target) if localhost else self._cua_frame(key, target))

	def remember(self, key: str, frame: Frame) -> None:
		"""Map later clicks through this frame: the one the model sees."""
		self._latest[key] = frame.geometry

	def to_target(self, key: str, x: int, y: int) -> tuple[int, int]:
		"""Map model pixel coordinates to target coordinates; unchanged before the first screenshot."""
		geometry = self._latest.get(key)
		return (x, y) if geometry is None else geometry.to_target(x, y)

	def latest(self, key: str) -> Geometry | None:
		"""The geometry later clicks map through, or None before the target's first screenshot."""
		return self._latest.get(key)

	def forget(self, key: str) -> None:
		self._latest.pop(key, None)
		self._png_only.discard(key)

	async def _localhost_frame(self, key: str, target: Any) -> Frame:
		if self._local_sources is None:
			self._local_sources, unavailable = await asyncio.to_thread(self._discover)
			for reason in unavailable:
				self._log("debug", f"In-process screenshots unavailable: {reason}")
		for source in self._local_sources:
			if self._passed_over.get(source.name, 0.0) > self._now():
				continue
			try:
				return await _within(SOURCE_BUDGET_S, lambda: _local_frame(source))
			except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - any backend failure or overrun falls through to the next source
				self._passed_over[source.name] = self._now() + STALL_S
				why = f"took over {SOURCE_BUDGET_S:g} s" if isinstance(error, TimeoutError) else f"failed ({type(error).__name__}: {error})"
				self._log("warning", f"{source.name} screenshot {why}; trying the next source, and this one again in {STALL_S:g} s")
		return await self._cua_frame(key, target)

	async def _cua_frame(self, key: str, target: Any) -> Frame:
		started = time.perf_counter()
		raw = await self._cua_screenshot(key, target)
		return _frame_from_bytes(_screenshot_bytes(raw), _ms_since(started))

	async def _cua_screenshot(self, key: str, target: Any) -> Any:
		if key in self._png_only or not _takes_format(target.screenshot):
			return await target.screenshot()
		try:
			return await target.screenshot(format="jpeg", quality=JPEG_QUALITY)
		except ValueError as error:
			# cua's Sandbox raises ValueError when its server answers in another format.
			self._png_only.add(key)
			self._log("debug", f"Target cannot encode JPEG screenshots ({error}); using its default format.")
			return await target.screenshot()


async def _within(budget_s: float, grab: Callable[[], Frame]) -> Frame:
	"""Grab on a daemon thread and wait at most budget_s for it. A grab that overruns finishes on its own and its frame
	is dropped; being a daemon thread, it never holds up the daemon's exit, as an executor's worker would."""
	loop = asyncio.get_running_loop()
	answer: asyncio.Future[Frame] = loop.create_future()

	def hand_over(settle: Callable[[], None]) -> None:
		if not answer.done():
			settle()

	def work() -> None:
		try:
			frame = grab()
		except Exception as error:  # noqa: BROAD_EXCEPT_OK, BLE001 - handed to the waiting request, which reports it
			settle = functools.partial(answer.set_exception, error)
		else:
			settle = functools.partial(answer.set_result, frame)
		try:
			loop.call_soon_threadsafe(hand_over, settle)
		except RuntimeError:
			return  # the loop closed: the daemon is exiting, and no request waits for this frame

	threading.Thread(target=work, name="screen-source", daemon=True).start()
	return await asyncio.wait_for(answer, budget_s)


def _local_frame(source: LocalSource) -> Frame:
	started = time.perf_counter()
	image, (origin_x, origin_y), (span_width, span_height) = source.grab(model_size)
	geometry = Geometry(origin_x, origin_y, span_width, span_height, *image.size)
	return _jpeg_frame(image, geometry, source.name, _ms_since(started))


def _jpeg_frame(image: Any, geometry: Geometry, source: str, capture_ms: float) -> Frame:
	"""Encode a model-size image as JPEG.

	Pillow's libjpeg-turbo beat ImageIO on an M5 Pro (2.1 ms against 2.5 ms at
	1280x831) and serves every source; 4:4:4 chroma keeps coloured text crisp.
	"""
	started = time.perf_counter()
	buffer = io.BytesIO()
	image.save(buffer, format="JPEG", quality=JPEG_QUALITY, subsampling=0)
	return Frame(buffer.getvalue(), "image/jpeg", geometry, source, capture_ms, _ms_since(started))


def _frame_from_bytes(data: bytes, capture_ms: float) -> Frame:
	"""Pass an image through when it already fits the model, else downscale it to JPEG."""
	mime, width, height = _image_header(data)
	size = model_size(width, height)
	if size == (width, height):
		return Frame(data, mime, Geometry.unscaled(width, height), "cua", capture_ms, 0.0)
	pil = importlib.import_module("PIL.Image")
	started = time.perf_counter()
	image = pil.open(io.BytesIO(data)).convert("RGB").resize(size, pil.Resampling.BOX)
	return _jpeg_frame(image, Geometry(0, 0, width, height, *size), "cua", capture_ms + _ms_since(started))


def _screenshot_bytes(raw: Any) -> bytes:
	"""Normalise the shapes cua versions return from screenshot()."""
	match raw:  # noqa: MATCH_OK - cua returns untyped values; unknown shapes are rejected below
		case bytes() | bytearray() | memoryview():
			return bytes(raw)
		case str():
			return base64.b64decode(raw)
		case {"data": str() as data}:
			return base64.b64decode(data)
		case {"data": data}:
			return bytes(data)
		case _ if hasattr(raw, "save"):
			buffer = io.BytesIO()
			raw.save(buffer, format="PNG")
			return buffer.getvalue()
		case _:
			raise CaptureError(f"Unsupported screenshot return type: {type(raw).__name__}")


def _image_header(data: bytes) -> tuple[Mime, int, int]:
	"""Format and pixel size from PNG or JPEG headers, without decoding."""
	if len(data) >= 24 and data.startswith(b"\x89PNG\r\n\x1a\n") and data[12:16] == b"IHDR":
		width, height = struct.unpack(">II", data[16:24])
		return "image/png", width, height
	if data.startswith(b"\xff\xd8"):
		width, height = _jpeg_size(data)
		return "image/jpeg", width, height
	raise CaptureError("Screenshot bytes are neither PNG nor JPEG.")


def _jpeg_size(data: bytes) -> tuple[int, int]:
	"""Pixel size from the first JPEG frame header (SOFn)."""
	offset = 2
	while offset + 9 <= len(data) and data[offset] == 0xFF:
		marker = data[offset + 1]
		if marker == 0xFF:  # fill byte before a marker
			offset += 1
			continue
		if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
			height, width = struct.unpack(">HH", data[offset + 5 : offset + 9])
			return width, height
		(length,) = struct.unpack(">H", data[offset + 2 : offset + 4])
		offset += 2 + length
	raise CaptureError("JPEG screenshot has no frame header.")


def _takes_format(screenshot: Callable[..., Any]) -> bool:
	"""Whether a cua screenshot method accepts format and quality (Sandbox does, Localhost does not)."""
	try:
		parameters = inspect.signature(screenshot).parameters
	except (TypeError, ValueError):
		return False
	return "format" in parameters and "quality" in parameters


def _ms_since(started: float) -> float:
	return (time.perf_counter() - started) * 1000

"""In-process ways to grab the host's main display, fastest first.

Each source captures the display at the global origin (0, 0), already sized by
the caller's fit function, and reports that display's origin and span in screen
points so the caller can map image pixels back. ScreenCaptureKit needs
pyobjc-framework-ScreenCaptureKit (macOS 14+) and scales on the GPU; mss works
on any OS and resizes on the CPU. Discovery skips a source whose packages are
missing.
"""

from __future__ import annotations

import importlib
import threading
from collections.abc import Callable
from typing import Any, ClassVar, Final

Fit = Callable[[int, int], tuple[int, int]]
Grab = tuple[Any, tuple[int, int], tuple[int, int]]

_CALLBACK_TIMEOUT_S: Final = 5.0


class ScreenSourceError(RuntimeError):
	"""A source could not capture the display."""


class ScreenCaptureKitSource:
	"""ScreenCaptureKit through pyobjc; the GPU scales straight to the requested size."""

	name: ClassVar[str] = "screencapturekit"

	def __init__(self) -> None:
		self._objc = importlib.import_module("objc")
		self._quartz = importlib.import_module("Quartz")
		self._sck = importlib.import_module("ScreenCaptureKit")
		self._pil = importlib.import_module("PIL.Image")
		# Raises AttributeError before macOS 14, so discovery skips this source there.
		self._manager = self._sck.SCScreenshotManager
		self._filter: Any = None
		self._layout: tuple[int, ...] | None = None

	def grab(self, fit: Fit) -> Grab:
		quartz = self._quartz
		display = quartz.CGMainDisplayID()
		bounds = quartz.CGDisplayBounds(display)
		mode = quartz.CGDisplayCopyDisplayMode(display)
		origin = (round(bounds.origin.x), round(bounds.origin.y))
		span = (round(bounds.size.width), round(bounds.size.height))
		# Any display change (mode, arrangement, rotation, main display) yields a new layout and a fresh filter.
		layout = (display, *origin, *span, quartz.CGDisplayModeGetPixelWidth(mode), quartz.CGDisplayModeGetPixelHeight(mode))
		with self._objc.autorelease_pool():
			content_filter = self._filter if layout == self._layout else self._display_filter(display)
			# Trust the cached filter again only once a capture through it succeeds.
			self._layout = None
			image = self._capture(content_filter, fit(*span))
			self._filter, self._layout = content_filter, layout
		return image, origin, span

	def _display_filter(self, display: int) -> Any:
		content, error = _await_callback(
			lambda done: self._sck.SCShareableContent.getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler_(
				False, True, done
			)
		)
		if error is not None:
			raise ScreenSourceError(f"ScreenCaptureKit cannot list displays: {error.localizedDescription()}")
		matches = [candidate for candidate in content.displays() if candidate.displayID() == display]
		if not matches:
			raise ScreenSourceError(f"ScreenCaptureKit does not list display {display}")
		return self._sck.SCContentFilter.alloc().initWithDisplay_excludingWindows_(matches[0], [])

	def _capture(self, content_filter: Any, size: tuple[int, int]) -> Any:
		config = self._sck.SCStreamConfiguration.alloc().init()
		config.setWidth_(size[0])
		config.setHeight_(size[1])
		config.setPixelFormat_(self._quartz.kCVPixelFormatType_32BGRA)
		config.setColorSpaceName_(self._quartz.kCGColorSpaceSRGB)
		config.setShowsCursor_(False)
		# Stretch (by under one pixel) instead of letterboxing, so the image covers the whole display.
		config.setPreservesAspectRatio_(False)
		image, error = _await_callback(
			lambda done: self._manager.captureImageWithFilter_configuration_completionHandler_(content_filter, config, done)
		)
		if error is not None:
			raise ScreenSourceError(f"ScreenCaptureKit capture failed: {error.localizedDescription()}")
		return self._to_rgb(image)

	def _to_rgb(self, image: Any) -> Any:
		quartz = self._quartz
		byte_order = quartz.CGImageGetBitmapInfo(image) & quartz.kCGBitmapByteOrderMask
		if quartz.CGImageGetBitsPerPixel(image) != 32 or byte_order != quartz.kCGBitmapByteOrder32Little:
			raise ScreenSourceError("ScreenCaptureKit returned an unexpected pixel layout")
		pixels = quartz.CGDataProviderCopyData(quartz.CGImageGetDataProvider(image))
		size = (quartz.CGImageGetWidth(image), quartz.CGImageGetHeight(image))
		# 32-bit little-endian is B, G, R, A in memory; BGRX drops alpha while unpacking.
		return self._pil.frombuffer("RGB", size, pixels, "raw", "BGRX", quartz.CGImageGetBytesPerRow(image), 1)


class MssSource:
	"""mss on any OS: grabs the monitor at the global origin and resizes on the CPU."""

	name: ClassVar[str] = "mss"

	def __init__(self) -> None:
		mss = importlib.import_module("mss")
		self._open = getattr(mss, "MSS", None) or mss.mss  # mss 10 renamed the mss() factory to MSS
		self._pil = importlib.import_module("PIL.Image")

	def grab(self, fit: Fit) -> Grab:
		with self._open() as screen:
			monitors = screen.monitors[1:]
			monitor = next((m for m in monitors if (m["left"], m["top"]) == (0, 0)), monitors[0])
			shot = screen.grab(monitor)
		span = (monitor["width"], monitor["height"])
		size = fit(*span)
		image = self._pil.frombuffer("RGB", shot.size, shot.bgra, "raw", "BGRX", 0, 1)
		if image.size != size:
			image = image.resize(size, self._pil.Resampling.BOX)
		return image, (monitor["left"], monitor["top"]), span


def discover_local_sources() -> tuple[list[ScreenCaptureKitSource | MssSource], list[str]]:
	"""The sources this interpreter can run, fastest first, and why the others cannot."""
	sources: list[ScreenCaptureKitSource | MssSource] = []
	unavailable: list[str] = []
	for source_type in (ScreenCaptureKitSource, MssSource):
		try:
			sources.append(source_type())
		except (ImportError, AttributeError) as error:
			unavailable.append(f"{source_type.name}: {type(error).__name__}: {error}")
	return sources, unavailable


def _await_callback(start: Callable[[Callable[..., None]], None]) -> tuple[Any, ...]:
	"""Start an Objective-C call that answers through a completion handler, and wait a bounded time."""
	answered = threading.Event()
	answer: list[Any] = []

	def handler(*values: Any) -> None:
		answer.extend(values)
		answered.set()

	start(handler)
	if not answered.wait(_CALLBACK_TIMEOUT_S):
		raise ScreenSourceError(f"ScreenCaptureKit did not answer within {_CALLBACK_TIMEOUT_S:g} s")
	return tuple(answer)

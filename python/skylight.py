"""WindowServer's private SkyLight SPI through ctypes: input posted to one window of one process, never through the HID
event tap, so the pointer stays where the user left it and no app comes to the front.

A pointer event is stamped with its window (number, owner, and the point inside it) and posted to the owning process;
a click or drag first gets the hover-and-tap prologue apps expect of input to a window that is not in front. A drag
session follows the posted events, but the window server drops where the screen shows the drop point. A key
event is signed for apps that check where background keys come from (see skylight_signing). The focus and make-key
records tell a process which of its windows is key without changing the app in front; there is deliberately no defocus
record, which, posted to an app in the background on macOS 26, wiped a document. CGEventPostToPid is the same entry
point as SLEventPostToPid, so every event is posted once.

This module imports on any OS; load() raises SkylightUnavailableError where the SPI cannot be used.
"""

from __future__ import annotations

import ctypes
import sys
import time
from ctypes import POINTER, Structure, byref, c_bool, c_double, c_int32, c_int64, c_uint8, c_uint16, c_uint32, c_uint64
from ctypes import c_ulong, c_void_p
from dataclasses import dataclass
from typing import Any, Final, Literal

from .c_functions import bind
from .screen_windows import ScreenWindow
from .skylight_signing import KeySigner

Button = Literal["left", "right", "middle"]
Point = tuple[float, float]

MOVED: Final = 5
# Down, up and dragged event types, and the button's number, per button.
BUTTONS: Final[dict[Button, tuple[int, int, int, int]]] = {
	"left": (1, 2, 6, 0),
	"right": (3, 4, 7, 1),
	"middle": (25, 26, 27, 2),
}
# The prologue's taps carry no location.
NOWHERE: Final = (-1.0, -1.0)
# A scroll moves as far as pynput's does in front: one pixel-unit wheel event of 10 pixels per step.
SCROLL_SPEED: Final = 10
# A drag moves in this many steps this far apart; with fewer, a table took the drop a row short of its end.
DRAG_STEPS: Final = 12
DRAG_STEP_S: Final = 0.016
RECORD_LENGTH: Final = 248
LIBRARIES: Final = {
	"cf": "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation",
	"cg": "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics",
	"sky": "/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight",
	"services": "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices",
}


class SkylightUnavailableError(RuntimeError):
	"""Background input cannot run on this host; the message says why and what to use instead."""


@dataclass(frozen=True, slots=True)
class _Stamp:
	"""What a pointer event says besides its type and point: the gesture phase, click state, button number, the click
	group that ties a gesture's events together, and the modifier flags."""

	phase: int
	state: int
	button: int
	group: int
	flags: int


class _Point(Structure):
	_fields_ = [("x", c_double), ("y", c_double)]


class _Psn(Structure):
	_fields_ = [("high", c_uint32), ("low", c_uint32)]


def load() -> Skylight:
	"""The host's SkyLight SPI, or SkylightUnavailableError saying what is missing."""
	if sys.platform != "darwin":
		raise SkylightUnavailableError(f"Background input needs a macOS host; this host runs {sys.platform}.")
	try:
		return Skylight()
	except (OSError, AttributeError) as error:
		raise SkylightUnavailableError(
			f"Background input needs WindowServer's SkyLight framework, which this macOS lacks ({error}); nothing was"
			+ " sent. Set localhost.background to false to send input through the front app instead."
		) from error


class Skylight:
	"""The SPI, resolved once. Every method posts synchronously and may pause between events, so callers run it on a
	worker thread."""

	def __init__(self) -> None:
		cf, cg, sky, services = (ctypes.CDLL(path, mode=ctypes.RTLD_GLOBAL) for path in LIBRARIES.values())
		self._release = bind(cf, "CFRelease", None, c_void_p)
		self._mouse = bind(cg, "CGEventCreateMouseEvent", c_void_p, c_void_p, c_uint32, _Point, c_uint32)
		wheel = (c_void_p, c_uint32, c_uint32, c_int32, c_int32, c_int32)
		self._wheel = bind(cg, "CGEventCreateScrollWheelEvent2", c_void_p, *wheel)
		self._key = bind(cg, "CGEventCreateKeyboardEvent", c_void_p, c_void_p, c_uint16, c_bool)
		self._unicode = bind(cg, "CGEventKeyboardSetUnicodeString", None, c_void_p, c_ulong, POINTER(c_uint16))
		self._locate = bind(cg, "CGEventSetLocation", None, c_void_p, _Point)
		self._flags = bind(cg, "CGEventSetFlags", None, c_void_p, c_uint64)
		self._field = bind(sky, "SLEventSetIntegerValueField", None, c_void_p, c_uint32, c_int64)
		self._place = bind(sky, "CGEventSetWindowLocation", None, c_void_p, _Point)
		self._post = bind(sky, "SLEventPostToPid", None, c_int32, c_void_p)
		self._record = bind(sky, "SLPSPostEventRecordTo", c_int32, POINTER(_Psn), POINTER(c_uint8))
		self._connection = bind(sky, "SLSMainConnectionID", c_uint32)
		self._owner = bind(sky, "SLSGetWindowOwner", c_int32, c_uint32, c_uint32, POINTER(c_uint32))
		self._owner_psn = bind(sky, "SLSGetConnectionPSN", c_int32, c_uint32, POINTER(_Psn))
		try:
			self._process_psn: Any = bind(services, "GetProcessForPID", c_int32, c_int32, POINTER(_Psn))
		except AttributeError:
			self._process_psn = None
		set_field = bind(cg, "CGEventSetIntegerValueField", None, c_void_p, c_uint32, c_int64)
		self._signer = KeySigner.resolve(sky, lambda: self._key(None, 0, True), set_field, self._release)

	def click(self, window: ScreenWindow, at: Point, button: Button, count: int, flags: int) -> None:
		"""Press and release a button count times at a point of the window, after the prologue."""
		group = _group()
		self._prologue(window, at, group)
		down, up, _, number = BUTTONS[button]
		for state in range(1, count + 1):
			stamp = _Stamp(3, state, number, group, flags)
			self._pointer(window, down, at, stamp)
			time.sleep(0.001)
			self._pointer(window, up, at, stamp)
			if state < count:
				time.sleep(0.08)

	def drag(self, window: ScreenWindow, path: tuple[Point, Point], flags: int) -> None:
		"""Press the left button at the path's start after the prologue, move to its end in steps, and release there."""
		(x0, y0), (x1, y1) = path
		group = _group()
		self._prologue(window, (x0, y0), group)
		down, up, dragged, number = BUTTONS["left"]
		stamp = _Stamp(3, 1, number, group, flags)
		self._pointer(window, down, (x0, y0), stamp)
		for step in range(1, DRAG_STEPS + 1):
			time.sleep(DRAG_STEP_S)
			at = (x0 + (x1 - x0) * step / DRAG_STEPS, y0 + (y1 - y0) * step / DRAG_STEPS)
			self._pointer(window, dragged, at, stamp)
		time.sleep(0.05)
		self._pointer(window, up, (x1, y1), stamp)

	def scroll(self, window: ScreenWindow, at: Point, delta: tuple[int, int]) -> None:
		"""Turn the wheels at a point of the window: dy up and dx as pynput turns them in front."""
		group = _group()
		self._pointer(window, MOVED, at, _Stamp(2, 0, 0, group, 0))
		time.sleep(0.015)
		dx, dy = delta
		event = self._wheel(None, 0, 2, dy * SCROLL_SPEED, dx * SCROLL_SPEED, 0)
		self._send(window, event, at, _Stamp(3, 0, 0, group, 0))

	def key(self, pid: int, code: int, down: bool, flags: int) -> None:
		self._send_key(pid, self._key(None, code, down), flags)

	def text(self, pid: int, text: str, gap_s: float) -> None:
		"""Type text into the process's key window, one character's key events at a time."""
		for character in text:
			encoded = character.encode("utf-16-le")
			units = (c_uint16 * (len(encoded) // 2)).from_buffer_copy(encoded)
			for down in (True, False):
				event = self._key(None, 0, down)
				if event:
					self._unicode(event, len(units), units)
				self._send_key(pid, event, 0)
				time.sleep(gap_s)

	def prime(self, pid: int, number: int, *, full: bool) -> bool:
		"""Post the focus record and the make-key pair for a window to its process only; False when one was refused or
		the process could not be named. The full form lets the focus record settle longer."""
		psn = self._psn(pid, number)
		if psn is None:
			return False
		posted = self._record(byref(psn), _record(number, 0x0D, focus=True)) == 0
		time.sleep(0.12 if full else 0.01)
		for kind in (0x01, 0x02):
			posted = self._record(byref(psn), _record(number, kind, focus=False)) == 0 and posted
		return posted

	def _prologue(self, window: ScreenWindow, at: Point, group: int) -> None:
		self._pointer(window, MOVED, at, _Stamp(2, 0, 0, group, 0))
		time.sleep(0.015)
		self._pointer(window, BUTTONS["left"][0], NOWHERE, _Stamp(1, 1, 0, group, 0))
		time.sleep(0.001)
		self._pointer(window, BUTTONS["left"][1], NOWHERE, _Stamp(2, 1, 0, group, 0))
		time.sleep(0.1)

	def _pointer(self, window: ScreenWindow, kind: int, at: Point, stamp: _Stamp) -> None:
		self._send(window, self._mouse(None, kind, _Point(*at), stamp.button), at, stamp)

	def _send(self, window: ScreenWindow, event: int | None, at: Point, stamp: _Stamp) -> None:
		if not event:
			raise OSError("CoreGraphics could not create a pointer event.")
		try:
			self._locate(event, _Point(*at))
			self._flags(event, stamp.flags)
			local = NOWHERE if at == NOWHERE else (at[0] - window.frame[0], at[1] - window.frame[1])
			number = window.number
			fields = ((0, stamp.phase), (1, stamp.state), (3, stamp.button), (7, 3), (40, window.pid), (51, number))
			for field, value in (*fields, (58, stamp.group), (91, number), (92, number)):
				self._field(event, field, value)
			self._place(event, _Point(*local))
			self._post(window.pid, event)
		finally:
			self._release(event)

	def _send_key(self, pid: int, event: int | None, flags: int) -> None:
		if not event:
			raise OSError("CoreGraphics could not create a key event.")
		try:
			self._flags(event, flags)
			if self._signer is None:
				self._post(pid, event)
			else:
				self._signer.post(pid, event, self._post)
		finally:
			self._release(event)

	def _psn(self, pid: int, number: int) -> _Psn | None:
		"""The process serial number of the window's owner: through its connection, else from its pid."""
		owner, psn = c_uint32(0), _Psn()
		if self._owner(self._connection(), number, byref(owner)) == 0 and owner.value:
			if self._owner_psn(owner.value, byref(psn)) == 0:
				return psn
		if self._process_psn is not None and self._process_psn(pid, byref(psn)) == 0:
			return psn
		return None


def _record(number: int, kind: int, *, focus: bool) -> Any:
	"""A 248-byte event record for a window: the focus record (marker 0x01; 0x02 would defocus and is never built), or
	one of the make-key pair."""
	record = (c_uint8 * RECORD_LENGTH)()
	record[0x04] = RECORD_LENGTH
	record[0x08] = kind
	record[0x3C:0x40] = list(number.to_bytes(4, "little"))
	if focus:
		record[0x8A] = 0x01
	else:
		record[0x3A] = 0x10
		record[0x20:0x30] = [0xFF] * 16
	return record


def _group() -> int:
	return time.time_ns() % 1_000_000_000

"""The user's pointer, lent to a hover in the background (localhost.background) and given back.

Apps show hover effects and tooltips only where the real pointer is, so a hover in the background borrows it. The first
hover of a request records where the pointer is (refused while a mouse button is down), and each hover moves it with an
HID mouse-moved event, which neither clicks nor brings an app to the front, then rests there until the hovered process
shows a new window (a tooltip, a menu, a popover) or REST_S is over. The pointer goes back to where it was once the
request is done, its screenshot taken, and at once when the user moves it, another app comes to the front, or it has
been lent for LEND_CAP_S. Each look compares where the pointer is with where the hover put it; input after the pointer
went back early is refused, since what the hover showed went with it.
"""

from __future__ import annotations

import functools
import importlib
import threading
import time
from collections.abc import Callable
from types import ModuleType
from typing import Final, Protocol

from . import host_pointer, screen_windows
from .host_input import BackgroundRefusal

Point = tuple[float, float]

# BenchLab's tooltip showed 1.5 s after the pointer came to rest, so a rest outlasts that.
REST_S: Final = 2.0
SHOWN_S: Final = 0.15
POLL_S: Final = 0.02
# The window server places a posted move a moment later: a hover watches the pointer only once it reads there, and the
# next loan starts only once the pointer reads back home, else it would take the hover's point for where the user left it.
ARRIVE_S: Final = 0.25
ARRIVE_POLL_S: Final = 0.002
LEND_CAP_S: Final = 10.0
NEAR: Final = 1.0

HELD: Final = (
	"A mouse button is down, so the user is using the pointer and a hover would drag what they hold; the pointer did not"
	+ " move and nothing was sent."
)
UNREAD: Final = "The pointer cannot be read on this host, so a hover could not put it back; nothing was sent."
MOVED: Final = (
	"The user moved the pointer while a hover had it, so it went back to where it was and what the hover showed is"
	+ " gone; nothing more was sent. Hover again once the pointer is left alone."
)
FRONT: Final = (
	"Another app came to the front while a hover had the pointer, so it went back to where it was and what the hover"
	+ " showed is gone; nothing more was sent."
)
CAPPED: Final = (
	f"A hover keeps the pointer at most {LEND_CAP_S:g} s, so it went back to where it was and what the hover showed is"
	+ " gone; nothing more was sent."
)


class Pointer(Protocol):
	"""The host as a loan reads and moves it: the pointer, the mouse buttons, the app in front, a process's windows on
	screen, and time."""

	def where(self) -> Point | None: ...

	def move(self, at: Point) -> None: ...

	def held(self) -> bool: ...

	def front(self) -> int | None: ...

	def windows(self, pid: int) -> frozenset[int]: ...

	def now(self) -> float: ...

	def sleep(self, seconds: float) -> None: ...


class PointerLoan:
	"""The pointer lent to the hovers of the request in progress, watched on its own thread while lent."""

	def __init__(self, pointer: Pointer, *, watch: bool = True) -> None:
		self._pointer = pointer
		self._watch = watch
		self._lock = threading.Lock()
		self._stop = threading.Event()
		self._watcher: threading.Thread | None = None
		self._home: Point | None = None
		self._at: Point | None = None
		self._front: int | None = None
		self._since = 0.0
		self._ended: str | None = None

	def open(self) -> None:
		"""Start lending the pointer unless it is lent already; refused while a mouse button is down, when the pointer
		cannot be read, or once the loan ended early."""
		with self._lock:
			self._refuse_ended()
			if self._home is None:
				self._start()

	def lend(self, pid: int, at: Point) -> None:
		"""Rest the pointer at a point of a window of pid until pid shows a new window or REST_S is over. Raises
		BackgroundRefusal, with the pointer back where it was, when the loan cannot start or ends meanwhile."""
		self.open()
		pointer = self._pointer
		with self._lock:
			self._refuse_ended()
			shown = pointer.windows(pid)
			self._at = None
			pointer.move(at)
		self._arrive(at)
		deadline = pointer.now() + REST_S
		while pointer.now() < deadline:
			pointer.sleep(POLL_S)
			self.check()
			if pointer.windows(pid) - shown:
				pointer.sleep(SHOWN_S)
				return

	def check(self) -> None:
		"""Compare where the pointer is with where the hover put it, and refuse once the loan ended early."""
		self._poll()
		with self._lock:
			self._refuse_ended()

	def give_back(self) -> str | None:
		"""End the loan: the pointer goes back to where it was unless it already did. Why it went back early, if it did."""
		self._stop.set()
		watcher, self._watcher = self._watcher, None
		if watcher is not None:
			watcher.join()
		self._poll()
		with self._lock:
			home = self._home if self._ended is None else None
			if home is not None:
				self._pointer.move(home)
			ended = self._ended
			self._home = self._at = self._front = self._ended = None
		if home is not None:
			self._reaches(home)
		return ended

	def _start(self) -> None:
		pointer = self._pointer
		if pointer.held():
			raise BackgroundRefusal(HELD)
		home = pointer.where()
		if home is None:
			raise BackgroundRefusal(UNREAD)
		self._home, self._front, self._since = home, pointer.front(), pointer.now()
		if self._watch:
			self._stop.clear()
			self._watcher = threading.Thread(target=self._watch_loop, name="pointer-loan", daemon=True)
			self._watcher.start()

	def _arrive(self, at: Point) -> None:
		arrived = self._reaches(at)
		with self._lock:
			if not arrived:
				self._end(MOVED)
			self._refuse_ended()
			self._at = at

	def _reaches(self, at: Point) -> bool:
		"""Whether the pointer reads at within ARRIVE_S of a move posted there."""
		pointer = self._pointer
		deadline = pointer.now() + ARRIVE_S
		while not _near(pointer.where(), at):
			if pointer.now() >= deadline:
				return False
			pointer.sleep(ARRIVE_POLL_S)
		return True

	def _watch_loop(self) -> None:
		while not self._stop.wait(POLL_S):
			self._poll()

	def _poll(self) -> None:
		"""One look at what ends a loan early: the pointer away from where the hover put it, another app in front, or
		the cap. A front app that cannot be read now is read again at the next look."""
		pointer = self._pointer
		with self._lock:
			if self._home is None or self._ended is not None:
				return
			front = pointer.front()
			if self._front is None:
				self._front = front
			if self._at is not None and not _near(pointer.where(), self._at):
				self._end(MOVED)
			elif front is not None and front != self._front:
				self._end(FRONT)
			elif pointer.now() - self._since > LEND_CAP_S:
				self._end(CAPPED)

	def _end(self, reason: str) -> None:
		"""With the lock held: end the loan early and put the pointer back."""
		if self._home is not None and self._ended is None:
			self._ended = reason
			self._pointer.move(self._home)

	def _refuse_ended(self) -> None:
		if self._ended is not None:
			raise BackgroundRefusal(self._ended)


class LivePointer:
	"""The host's pointer through Quartz, moved by HID mouse-moved events; the app in front as front reads it."""

	def __init__(self, front: Callable[[], int | None]) -> None:
		self._front = front

	def where(self) -> Point | None:
		return host_pointer.location()

	def move(self, at: Point) -> None:
		quartz = _quartz()
		event = quartz.CGEventCreateMouseEvent(None, quartz.kCGEventMouseMoved, at, quartz.kCGMouseButtonLeft)
		quartz.CGEventPost(quartz.kCGHIDEventTap, event)

	def held(self) -> bool:
		quartz = _quartz()
		state = quartz.kCGEventSourceStateHIDSystemState
		return any(quartz.CGEventSourceButtonState(state, button) for button in range(3))

	def front(self) -> int | None:
		return self._front()

	def windows(self, pid: int) -> frozenset[int]:
		listed = screen_windows.listed(_quartz(), on_screen=True)
		return frozenset(int(info.get("kCGWindowNumber", 0)) for info in listed if int(info["kCGWindowOwnerPID"]) == pid)

	def now(self) -> float:
		return time.monotonic()

	def sleep(self, seconds: float) -> None:
		time.sleep(seconds)


@functools.cache
def _quartz() -> ModuleType:
	return importlib.import_module("Quartz")


def _near(point: Point | None, at: Point) -> bool:
	return point is not None and abs(point[0] - at[0]) <= NEAR and abs(point[1] - at[1]) <= NEAR

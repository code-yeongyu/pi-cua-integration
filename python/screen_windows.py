"""The window server's list of windows, front to back: who owns each one, its layer, its frame and its number.

Owner names, pids, frames and numbers need no screen-recording permission. Quartz comes in as a module from the caller
(ax_api's MacAccessibility on a macOS host), so this module imports on any OS.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

Frame = tuple[float, float, float, float]


@dataclass(frozen=True, slots=True)
class ScreenWindow:
	"""A window on screen: its app, its layer (0 for app windows; menus, the Dock and panels are above), its frame in
	screen points, and its number, which background input is addressed to (see skylight)."""

	pid: int
	owner: str
	layer: int
	frame: Frame
	number: int

	def holds(self, x: float, y: float) -> bool:
		left, top, width, height = self.frame
		return left <= x < left + width and top <= y < top + height


# System processes that keep a transparent window the size of a whole display above every app window (macOS 26: the
# Dock at layer 20, Notification Center at 21). Input passes through it except where they draw, so it covers nothing.
DISPLAY_HOSTS = frozenset({"Dock", "Notification Center", "Window Server"})


def at(quartz: Any, x: float, y: float) -> list[ScreenWindow]:
	"""The visible windows of every layer at a point in screen points, front to back, without the display-sized host
	windows of DISPLAY_HOSTS."""
	displays = display_frames(quartz)
	shown = (window(info) for info in listed(quartz, on_screen=True) if info.get("kCGWindowAlpha", 1) > 0)
	return [each for each in shown if each.holds(x, y) and not host_layer(each, displays)]


def host_layer(each: ScreenWindow, displays: frozenset[Frame]) -> bool:
	return each.layer > 0 and each.owner in DISPLAY_HOSTS and each.frame in displays


def display_frames(quartz: Any) -> frozenset[Frame]:
	"""The frames of the active displays in screen points."""
	_error, ids, _count = quartz.CGGetActiveDisplayList(16, None, None)
	frames = (quartz.CGDisplayBounds(each) for each in ids or ())
	return frozenset((f.origin.x, f.origin.y, f.size.width, f.size.height) for f in frames)


def normal(quartz: Any, *, on_screen: bool) -> list[Any]:
	"""Normal (layer 0) windows, front to back."""
	return [info for info in listed(quartz, on_screen=on_screen) if info.get("kCGWindowLayer") == 0]


def listed(quartz: Any, *, on_screen: bool) -> list[Any]:
	"""Windows of every layer, front to back."""
	which = quartz.kCGWindowListOptionOnScreenOnly if on_screen else quartz.kCGWindowListOptionAll
	infos = quartz.CGWindowListCopyWindowInfo(which | quartz.kCGWindowListExcludeDesktopElements, quartz.kCGNullWindowID)
	return list(infos or [])


def window(info: Any) -> ScreenWindow:
	bounds = info.get("kCGWindowBounds") or {}
	frame = tuple(float(bounds.get(key, 0)) for key in ("X", "Y", "Width", "Height"))
	owner, layer = str(info.get("kCGWindowOwnerName", "")), int(info.get("kCGWindowLayer", 0))
	return ScreenWindow(int(info["kCGWindowOwnerPID"]), owner, layer, (frame[0], frame[1], frame[2], frame[3]), int(info.get("kCGWindowNumber", 0)))

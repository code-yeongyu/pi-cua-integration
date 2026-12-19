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


def at(quartz: Any, x: float, y: float) -> list[ScreenWindow]:
	"""The visible windows of every layer at a point in screen points, front to back."""
	shown = (window(info) for info in listed(quartz, on_screen=True) if info.get("kCGWindowAlpha", 1) > 0)
	return [each for each in shown if each.holds(x, y)]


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

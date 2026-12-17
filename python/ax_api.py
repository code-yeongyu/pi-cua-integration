"""The host's accessibility API through pyobjc: find the window to read, read elements in batches, act on them,
and the window server's view of the desktop: the window under a point and the app in front.

Only a macOS host has one. This module imports on any OS and Python; load() raises AxUnavailableError, saying
what to do, when this interpreter cannot use accessibility.
"""

from __future__ import annotations

import importlib
import sys
from collections.abc import Mapping, Sequence
from contextlib import AbstractContextManager
from dataclasses import dataclass
from typing import Any, Final, Literal, Protocol

# A hung app must not stall the daemon: every accessibility message gives up after this long.
MESSAGING_TIMEOUT_S: Final = 1.0
CANNOT_COMPLETE: Final = -25204
DIALOG_SUBROLES: Final = frozenset({"AXDialog", "AXSystemDialog"})
ATTRIBUTES: Final = (
	"AXRole",
	"AXSubrole",
	"AXRoleDescription",
	"AXTitle",
	"AXDescription",
	"AXValue",
	"AXHelp",
	"AXPlaceholderValue",
	"AXIdentifier",
	"AXEnabled",
	"AXSelected",
	"AXPosition",
	"AXSize",
	"AXChildren",
	"AXTitleUIElement",
	"AXIndex",
)
_APP_ATTRIBUTES: Final = ("AXTitle", "AXFocusedWindow", "AXMainWindow", "AXWindows", "AXChildren", "AXFocusedUIElement")
_REASONS: Final = {
	-25200: "the call failed",
	-25201: "an argument was illegal",
	-25202: "the element no longer exists",
	-25204: "the app did not answer in time",
	-25205: "the element has no such attribute",
	-25206: "the element does not support that action",
	-25208: "the app does not implement it",
	-25211: "accessibility is turned off for this process",
	-25212: "the element has no value",
}


class AxUnavailableError(RuntimeError):
	"""Accessibility cannot run for this target; the message says why and what to use instead."""


class AxCallError(RuntimeError):
	"""An accessibility call the app answered with an error code."""

	def __init__(self, call: str, code: int) -> None:
		super().__init__(f"{call} failed: {_REASONS.get(code, 'error')} (AXError {code}).")
		self.code = code


class AppNotFoundError(ValueError):
	"""No single running app with a window has the requested name."""

	def __init__(self, app: str, names: Sequence[str]) -> None:
		super().__init__(f"No single app with a window matches {app!r}; apps with windows: {', '.join(names[:20])}.")
		self.app = app


class NoWindowError(ValueError):
	"""The app has no window to read (all closed, or only a menu bar)."""

	def __init__(self, app: str) -> None:
		super().__init__(f"{app} has no open window to read.")
		self.app = app


Frame = tuple[float, float, float, float]
WindowKind = Literal["Window", "Sheet", "Dialog"]


@dataclass(frozen=True, slots=True)
class Scope:
	"""The window a tree is read from: its app, the elements to walk (open menus first), and the keyboard focus.

	Focus comes from the app, not from each element: some lists report every row as focused. When the app's focused
	window is a sheet or dialog that asks something first, kind says which and dialog is that element.
	"""

	app: str
	pid: int
	window: str
	roots: tuple[Any, ...]
	focus: Any = None
	kind: WindowKind = "Window"
	dialog: Any = None


@dataclass(frozen=True, slots=True)
class ScreenWindow:
	"""The topmost window at a point: its app, its layer (0 for app windows; menus, the Dock and panels are above)
	and its frame in screen points."""

	pid: int
	owner: str
	layer: int
	frame: Frame


class Api(Protocol):
	"""What reading and acting need from accessibility: MacAccessibility on the host, a fake in tests."""

	def pool(self) -> AbstractContextManager[Any]: ...

	def scope(self, app: str | None) -> Scope: ...

	def apps(self) -> dict[str, int]: ...

	def read(self, element: Any, attributes: Sequence[str] = ATTRIBUTES) -> dict[str, Any]: ...

	def perform(self, element: Any, action: str, timeout_s: float | None = None) -> None: ...

	def set(self, element: Any, attribute: str, value: Any) -> None: ...

	def frontmost(self) -> int: ...

	def window_at(self, x: float, y: float) -> ScreenWindow | None: ...

	def activate(self, pid: int, frame: Frame | None) -> None: ...


def window_kind(values: Mapping[str, Any]) -> WindowKind:
	"""A focused window by its role and subrole: an attached sheet, a dialog window, or an ordinary window."""
	if values.get("AXRole") == "AXSheet":
		return "Sheet"
	return "Dialog" if values.get("AXSubrole") in DIALOG_SUBROLES else "Window"


def load() -> MacAccessibility:
	"""The host's accessibility API, or AxUnavailableError saying what is missing."""
	if sys.platform != "darwin":
		raise AxUnavailableError(f"Accessibility trees need a macOS host; this host runs {sys.platform}.")
	try:
		return MacAccessibility()
	except ImportError as error:
		install = f"{sys.executable} -m pip install pyobjc-framework-ApplicationServices"
		raise AxUnavailableError(
			f"Accessibility needs pyobjc in the daemon's Python: {install} ({type(error).__name__}: {error})."
		) from error


class MacAccessibility:
	"""ApplicationServices' AXUIElement calls, answering plain Python values."""

	def __init__(self) -> None:
		self._ax = importlib.import_module("ApplicationServices")
		self._quartz = importlib.import_module("Quartz")
		self._objc = importlib.import_module("objc")
		self._foundation = importlib.import_module("Foundation")
		if not self._ax.AXIsProcessTrusted():
			settings = "System Settings > Privacy & Security > Accessibility"
			raise AxUnavailableError(
				f"This process may not use accessibility: allow the app that runs pi (your terminal) in {settings}."
			)
		self._system = self._ax.AXUIElementCreateSystemWide()
		# Set on the system-wide element, the timeout covers every element this process messages.
		code = self._ax.AXUIElementSetMessagingTimeout(self._system, MESSAGING_TIMEOUT_S)
		if code != 0:
			raise AxCallError("Setting the accessibility timeout", code)

	def pool(self) -> AbstractContextManager[Any]:
		"""Drain what pyobjc autoreleases on the worker thread the calls run on."""
		return self._objc.autorelease_pool()

	def scope(self, app: str | None) -> Scope:
		"""The focused window of the named app, or of the frontmost app, and that app's open menus."""
		pid = self.frontmost() if app is None else self._pid_named(app)
		values = self.read(self.application(pid), _APP_ATTRIBUTES)
		name = str(values.get("AXTitle") or app or pid)
		windows = [values.get("AXFocusedWindow"), values.get("AXMainWindow"), *values.get("AXWindows", [])]
		window = next((candidate for candidate in windows if candidate is not None), None)
		if window is None:
			raise NoWindowError(name)
		menus = tuple(child for child in values.get("AXChildren", []) if self._role(child) == "AXMenu")
		shown = self.read(window, ("AXTitle", "AXRole", "AXSubrole"))
		kind = window_kind(shown)
		dialog = None if kind == "Window" else window
		return Scope(name, pid, str(shown.get("AXTitle", "")), (*menus, window), values.get("AXFocusedUIElement"), kind, dialog)

	def application(self, pid: int) -> Any:
		"""The app's own element; its AXFrontmost says, and sets, whether the app is in front."""
		return self._ax.AXUIElementCreateApplication(pid)

	def read(self, element: Any, attributes: Sequence[str] = ATTRIBUTES) -> dict[str, Any]:
		"""Read several attributes in one message; an attribute the element lacks is left out."""
		code, values = self._ax.AXUIElementCopyMultipleAttributeValues(element, list(attributes), 0, None)
		if code != 0:
			raise AxCallError("Reading the element", code)
		decoded = ((name, self._decode(value)) for name, value in zip(attributes, values, strict=True))
		return {name: value for name, value in decoded if value is not None}

	def perform(self, element: Any, action: str, timeout_s: float | None = None) -> None:
		"""Run an action; timeout_s shortens the wait for this element's answer below the process-wide one."""
		if timeout_s is not None and (code := self._ax.AXUIElementSetMessagingTimeout(element, timeout_s)) != 0:
			raise AxCallError(f"Setting the timeout for {action}", code)
		code = self._ax.AXUIElementPerformAction(element, action)
		if code != 0:
			raise AxCallError(action, code)

	def set(self, element: Any, attribute: str, value: Any) -> None:
		code = self._ax.AXUIElementSetAttributeValue(element, attribute, value)
		if code != 0:
			raise AxCallError(f"Setting {attribute}", code)

	def frontmost(self) -> int:
		"""The pid of the app in front."""
		code, app = self._ax.AXUIElementCopyAttributeValue(self._system, "AXFocusedApplication", None)
		if code == 0 and app is not None:
			pid_code, pid = self._ax.AXUIElementGetPid(app, None)
			if pid_code == 0:
				return int(pid)
		# The system-wide element sometimes cannot name the focused app (AXError -25204); the owner of the
		# frontmost normal window is the app in front then.
		for window in self._windows(on_screen=True):
			return int(window["kCGWindowOwnerPID"])
		raise AxCallError("Finding the frontmost app", code)

	def window_at(self, x: float, y: float) -> ScreenWindow | None:
		"""The topmost visible window at a point in screen points, of any layer; None over the bare desktop."""
		for info in self._window_list(on_screen=True):
			bounds = info.get("kCGWindowBounds") or {}
			left, top = float(bounds.get("X", 0)), float(bounds.get("Y", 0))
			width, height = float(bounds.get("Width", 0)), float(bounds.get("Height", 0))
			if info.get("kCGWindowAlpha", 1) > 0 and left <= x < left + width and top <= y < top + height:
				owner, layer = str(info.get("kCGWindowOwnerName", "")), int(info.get("kCGWindowLayer", 0))
				return ScreenWindow(int(info["kCGWindowOwnerPID"]), owner, layer, (left, top, width, height))
		return None

	def activate(self, pid: int, frame: Frame | None) -> None:
		"""Bring the app to the front as System Events does, first raising its window with that frame, if any."""
		app = self.application(pid)
		if frame is not None and (window := self._window_framed(app, frame)) is not None:
			self.perform(window, "AXRaise")
		self.set(app, "AXFrontmost", True)

	def apps(self) -> dict[str, int]:
		"""The apps with a normal window, by name with their pids: those on screen front to back, then the rest."""
		owners: dict[str, int] = {}
		for window in self._windows(on_screen=True) + self._windows(on_screen=False):
			owners.setdefault(str(window.get("kCGWindowOwnerName", "")), int(window["kCGWindowOwnerPID"]))
		return owners

	def _decode(self, value: Any) -> Any:
		"""Plain values for points, sizes, strings and lists; None for an error value, which marks a missing one."""
		ax = self._ax
		if isinstance(value, ax.AXValueRef):
			kind = ax.AXValueGetType(value)
			if kind == ax.kAXValueCGPointType:
				point = ax.AXValueGetValue(value, kind, None)[1]
				return (float(point.x), float(point.y))
			if kind == ax.kAXValueCGSizeType:
				size = ax.AXValueGetValue(value, kind, None)[1]
				return (float(size.width), float(size.height))
			return None
		if isinstance(value, self._foundation.NSArray):
			return list(value)
		if isinstance(value, str):
			return str(value)
		return value

	def _role(self, element: Any) -> str:
		try:
			return str(self.read(element, ("AXRole",)).get("AXRole", ""))
		except AxCallError:
			return ""

	def _window_framed(self, app: Any, frame: Frame) -> Any | None:
		"""The app's window that has this frame (within a point), as the window server listed it."""
		for window in self.read(app, ("AXWindows",)).get("AXWindows", []):
			try:
				values = self.read(window, ("AXPosition", "AXSize"))
			except AxCallError:
				continue  # closed while listed
			shown = (*values.get("AXPosition", ()), *values.get("AXSize", ()))
			if len(shown) == 4 and all(abs(a - b) <= 1 for a, b in zip(shown, frame, strict=True)):
				return window
		return None

	def _pid_named(self, app: str) -> int:
		owners = self.apps()
		wanted = app.casefold()
		for matches in (
			{pid for owner, pid in owners.items() if owner.casefold() == wanted},
			{pid for owner, pid in owners.items() if wanted in owner.casefold()},
		):
			if len(matches) == 1:
				return matches.pop()
		raise AppNotFoundError(app, sorted(owners))

	def _windows(self, *, on_screen: bool) -> list[Any]:
		"""Normal (layer 0) windows, front to back."""
		return [info for info in self._window_list(on_screen=on_screen) if info.get("kCGWindowLayer") == 0]

	def _window_list(self, *, on_screen: bool) -> list[Any]:
		"""Windows of every layer, front to back; owner names, pids and frames need no screen-recording permission."""
		quartz = self._quartz
		which = quartz.kCGWindowListOptionOnScreenOnly if on_screen else quartz.kCGWindowListOptionAll
		infos = quartz.CGWindowListCopyWindowInfo(which | quartz.kCGWindowListExcludeDesktopElements, quartz.kCGNullWindowID)
		return list(infos or [])

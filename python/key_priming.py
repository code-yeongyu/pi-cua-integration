"""Making an app's window its key window before background keys go to it, proven by two reads.

macOS posts keys to a process, which hands them to the window it treats as key; unlike pointer events they carry no
window. So before keys go to an app in the background, both its focused window and the window of its focused element
must be the target window. When they are not, the focus and make-key records (short, then settled, twice) and then an
accessibility write try to make it so, each followed by reads, and without that proof nothing is sent.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Final, Literal, Protocol

from .ax_api import Api, AxCallError
from .host_input import BackgroundRefusal
from .input_actions import assert_never
from .skylight import Skylight

Move = Literal["short", "full", "ax"]
MOVES: Final[tuple[Move, ...]] = ("short", "full", "full", "ax")
# After each move, focus is read this often, this many times.
CONFIRM: Final[dict[Move, tuple[float, int]]] = {"short": (0.01, 4), "full": (0.12, 1), "ax": (0.01, 4)}


@dataclass(frozen=True, slots=True)
class KeyTarget:
	"""The window keys go to: its app, by pid and name, and its number."""

	pid: int
	app: str
	number: int


@dataclass(frozen=True, slots=True)
class FocusRead:
	"""One read of an app's keyboard focus: the number of its focused window and of its focused element's window."""

	window: int | None
	element: int | None

	def proves(self, target: int) -> bool:
		return self.window == target and self.element == target


class Ops(Protocol):
	"""What priming reads and posts: on the host, accessibility reads and SkyLight records."""

	def read(self) -> FocusRead | None: ...

	def apply(self, move: Move) -> None: ...

	def wait(self, seconds: float) -> None: ...


def prime(target: int, ops: Ops) -> None:
	"""Make the target window its app's key window, or raise BackgroundRefusal with nothing sent."""
	last = ops.read()
	if last is not None and last.proves(target):
		return
	for move in MOVES:
		ops.apply(move)
		every, reads = CONFIRM[move]
		for _ in range(reads):
			ops.wait(every)
			read = ops.read()
			if read is not None and read.proves(target):
				return
			last = read or last
	seen = "unreadable" if last is None else f"its focused window is {last.window}, its focus is in {last.element}"
	raise BackgroundRefusal(
		f"Window {target} could not be proven its app's key window ({seen}), so keys could reach another of the app's"
		+ " windows; nothing was sent (key_route_unproven). Give a field its text with a set step or cua_ax_act instead,"
		+ " or set localhost.background to false."
	)


@dataclass(frozen=True, slots=True)
class LiveOps:
	"""Priming on the host: the app's focus read through accessibility, the records posted through SkyLight."""

	api: Api
	sky: Skylight
	target: KeyTarget
	sleep: Callable[[float], None]

	def read(self) -> FocusRead | None:
		"""None when the app did not answer."""
		api = self.api
		try:
			values = api.read(api.application(self.target.pid), ("AXFocusedWindow", "AXFocusedUIElement"))
			element = values.get("AXFocusedUIElement")
			shown = {} if element is None else api.read(element, ("AXRole", "AXWindow"))
		except AxCallError:
			return None
		holder = element if shown.get("AXRole") == "AXWindow" else shown.get("AXWindow")
		return FocusRead(self._number(values.get("AXFocusedWindow")), self._number(holder))

	def apply(self, move: Move) -> None:
		match move:
			case "short" | "full":
				self.sky.prime(self.target.pid, self.target.number, full=move == "full")
			case "ax":
				self._make_key()
			case unreachable:
				assert_never(unreachable)

	def wait(self, seconds: float) -> None:
		self.sleep(seconds)

	def _make_key(self) -> None:
		"""Mark the target window main and focused through accessibility: the last move, after the records."""
		api = self.api
		try:
			windows = api.read(api.application(self.target.pid), ("AXWindows",)).get("AXWindows", [])
			window = next((each for each in windows if api.window_number(each) == self.target.number), None)
			for attribute in ("AXMain", "AXFocused") if window is not None else ():
				api.set(window, attribute, True)
		except AxCallError:
			return  # the reads after this move decide

	def _number(self, element: Any) -> int | None:
		return None if element is None else self.api.window_number(element)

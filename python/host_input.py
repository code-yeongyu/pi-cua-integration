"""Input on the macOS host: what happens before it, in the background (the default) and in front.

In the background (localhost.background) the user keeps the front app and the pointer: input goes to windows through
SkyLight without activating anything (see host_background), and a hover is refused, since apps show hover effects only
where the user's own pointer is. In front, input arrives the way a person's does: a click on a window that is not in
front only brings it to the front, an app that is not in front shows no tooltips, and its pop-up menus do not take a
choice reliably. So a click, hover or drag first activates the app whose window is under the pointer, and an
accessibility action the app whose window it acts in, at most once per app in a request. That a press lands where the
pointer was sent is input_actions' concern (see host_pointer).
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK - the daemon runs on asyncio and stays dependency-free aside from cua
from collections.abc import Callable
from typing import Final, TypeVar

from .ax_api import Api, AppNotFoundError, AxCallError, AxUnavailableError, Frame, NoWindowError
from .ax_session import AxSession
from .input_actions import Kind, Point
from .screen_settle import Clock

# A scroll goes to the window under the pointer, in front or not, so it activates nothing.
ACTIVATES: Final[frozenset[Kind]] = frozenset({"click", "move", "drag"})
FRONT_WAIT_S: Final = 1.0
FRONT_POLL_S: Final = 0.02
HOVER_REFUSED: Final = (
	"Nothing was sent: a hover needs the user's own pointer, since apps show hover effects and tooltips only where the"
	+ " real pointer is, and localhost.background leaves it to the user. Act on the element by its cua_ui_tree id"
	+ " instead, or set localhost.background to false to let input take the pointer and the front app."
)

T = TypeVar("T")


class BackgroundRefusal(RuntimeError):
	"""Input that background mode does not send, and why; none of it was sent."""


class HostInput:
	"""One request's input on the host: in front, which apps it already brought to the front."""

	def __init__(self, session: AxSession, clock: Clock, *, background: bool) -> None:
		self._session = session
		self._clock = clock
		self._background = background
		self._pids: set[int] = set()
		self._apps: set[str] = set()

	async def ready_at(self, kind: Kind, point: Point) -> str | None:
		"""Before input at a point: in the background refuse a hover; in front activate the app whose window is under
		the point before a click, hover or drag. A note when an app was brought to the front."""
		if self._background:
			if kind == "move":
				raise BackgroundRefusal(HOVER_REFUSED)
			return None
		if kind not in ACTIVATES:
			return None
		api = self._api()
		if api is None:
			return None
		windows = await self._run(api, lambda host: host.windows_at(*point))
		# Menus, the menu bar, the Dock and panels sit above layer 0 and take a click without their app in front.
		if not windows or windows[0].layer != 0:
			return None
		window = windows[0]
		return await self._front(api, window.pid, window.owner, window.frame)

	async def ready_app(self, app: str | None) -> str | None:
		"""Before an accessibility action: in front activate the named app; with None, the frontmost app's window is
		acted on. In the background nothing happens first."""
		if self._background or app is None or app in self._apps:
			return None
		self._apps.add(app)
		api = self._api()
		if api is None:
			return None
		try:
			scope = await self._run(api, lambda host: host.scope(app))
		except (AxCallError, AppNotFoundError, NoWindowError):
			return None  # the action reads the same window and reports why it cannot
		return await self._front(api, scope.pid, scope.app, None)

	def _api(self) -> Api | None:
		"""The host's accessibility, or None when this daemon cannot use it: input then goes as it comes."""
		try:
			return self._session.api
		except (AxUnavailableError, AxCallError):
			return None

	async def _front(self, api: Api, pid: int, name: str, frame: Frame | None) -> str | None:
		if pid in self._pids:
			return None
		self._pids.add(pid)
		try:
			if await self._run(api, lambda host: host.frontmost()) == pid:
				return None
			await self._run(api, lambda host: host.activate(pid, frame))
			deadline = self._clock.now() + FRONT_WAIT_S
			while await self._run(api, lambda host: host.frontmost()) != pid:
				if self._clock.now() >= deadline:
					return f"{name} did not come to the front within {FRONT_WAIT_S:g} s."
				await self._clock.sleep(FRONT_POLL_S)
		except AxCallError as error:
			return f"{name} could not be brought to the front ({error})."
		return f"Brought {name} to the front first."

	@staticmethod
	async def _run(api: Api, call: Callable[[Api], T]) -> T:
		"""Make accessibility calls on a worker thread, draining what pyobjc autoreleases there."""

		def pooled() -> T:
			with api.pool():
				return call(api)

		return await asyncio.to_thread(pooled)

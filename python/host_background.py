"""Input on the macOS host that leaves the front app and the pointer to the user (localhost.background, the default).

A click, drag or scroll goes through SkyLight to the window at its point (see skylight): the window there of the app
the request acts in (a batch's app, else the latest tree's), even behind another window or on another Space, else the
topmost one. A drag also needs its drop point to show that app's window on screen, since the drop lands there, and so
does a hover, which borrows the user's pointer for its request (see pointer_loan) after telling the window's process it
is focused, as a tooltip needs from an app that is not in front. Typing goes into the focused text element of the app
input last went to through accessibility, as typing would, and keys go to that app's window once it is proven key (see
key_priming). Nothing activates an app, and only a hover moves the pointer. Input that would land in the app in front,
which is the user's, or on something other than an app window, is refused with nothing sent.
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK - the daemon runs on asyncio and stays dependency-free aside from cua
import time
from collections.abc import Callable, Sequence
from typing import Final, TypeVar

from . import input_actions, key_names, key_priming, pointer_loan
from .ax_api import Api, AppNotFoundError, AxCallError, AxUnavailableError
from .ax_session import AxSession
from .host_input import BackgroundRefusal
from .key_priming import KeyTarget
from .screen_windows import ScreenWindow
from .skylight import Button, Skylight

TEXT_ROLES: Final = frozenset({"AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"})
KEY_GAP_S: Final = 0.008
# The focus record reaches the app apart from the pointer's move, so the move waits for it.
PRIME_SETTLE_S: Final = 0.1
T = TypeVar("T")


class BackgroundDesk:
	"""Background input across requests: the SkyLight SPI, loaded on first use, the window input last went to, how it
	waits between keys, and the user's pointer as hovers borrow it."""

	def __init__(
		self,
		session: AxSession,
		load: Callable[[], Skylight],
		sleep: Callable[[float], None] = time.sleep,
		loan: pointer_loan.PointerLoan | None = None,
	) -> None:
		self.session = session
		self.last: ScreenWindow | None = None
		self.sleep = sleep
		self.loan = loan if loan is not None else pointer_loan.PointerLoan(pointer_loan.LivePointer(self._front))
		self._load = load
		self._sky: Skylight | None = None

	@property
	def sky(self) -> Skylight:
		if self._sky is None:
			self._sky = self._load()
		return self._sky

	def device(self, app: str | None) -> input_actions.Device:
		"""A request's input; app is the app it acts in (a batch's app, else the latest tree's), when there is one."""
		return input_actions.Device(BackgroundHost(self, app))

	def _front(self) -> int | None:
		"""The pid of the app in front, or None while accessibility cannot name it."""
		try:
			api = self.session.api
			with api.pool():
				return api.frontmost()
		except (AxUnavailableError, AxCallError):
			return None


class BackgroundHost:
	"""One request's background input, in the shape input_actions drives a cua target with: .mouse and .keyboard.

	It acts at explicit points, with no pointer to move there first, so it has no move: input_actions then does not
	reach for the point, a hover goes to hover, and a drag is one gesture whose drop point is checked before anything is
	sent."""

	def __init__(self, desk: BackgroundDesk, app: str | None) -> None:
		self.mouse = self.keyboard = self
		self._desk = desk
		self._app = app
		self._flags = 0
		self._routed: dict[tuple[int, int], ScreenWindow] = {}
		self._primed: set[int] = set()

	async def hover(self, x: int, y: int) -> None:
		"""Rest the user's pointer on the window at the point for a moment (see pointer_loan), refused with the pointer
		left alone unless the screen shows that window's app there, since the pointer hovers whatever is on top."""
		window = await self._route(x, y)
		where = await asyncio.to_thread(self._covered, window, x, y)
		if where is not None:
			raise BackgroundRefusal(
				f"The point is {where}, not on {window.owner}'s, and a hover shows whatever is on top there, so the pointer"
				+ f" did not move. Set localhost.background to false to bring {window.owner} to the front for it."
			)
		await asyncio.to_thread(self._desk.loan.open)
		if window.number not in self._primed:
			self._primed.add(window.number)
			await asyncio.to_thread(self._prime, window)
		await asyncio.to_thread(self._desk.loan.lend, window.pid, (x, y))

	async def click(self, x: int, y: int) -> None:
		await self._click(x, y, "left", 1)

	async def double_click(self, x: int, y: int) -> None:
		await self._click(x, y, "left", 2)

	async def right_click(self, x: int, y: int) -> None:
		await self._click(x, y, "right", 1)

	async def middle_click(self, x: int, y: int) -> None:
		await self._click(x, y, "middle", 1)

	async def drag(self, x0: int, y0: int, x1: int, y1: int) -> None:
		"""Drag with the left button from the window at the first point to the second, refused with nothing sent when
		the screen does not show that app's window at the second, where the window server would drop."""
		window, flags = await self._route(x0, y0), self._flags
		where = await asyncio.to_thread(self._covered, window, x1, y1)
		if where is not None:
			raise BackgroundRefusal(
				f"The drop point is {where}, not on {window.owner}'s, and a drag drops where the screen shows its end, so"
				+ f" nothing was sent. Set localhost.background to false to bring {window.owner} to the front for it."
			)
		await self._post(lambda sky: sky.drag(window, ((x0, y0), (x1, y1)), flags))

	async def scroll(self, x: int, y: int, dx: int, dy: int) -> None:
		window = await self._route(x, y)
		await self._post(lambda sky: sky.scroll(window, (x, y), (dx, dy)))

	async def key_down(self, key: str) -> None:
		"""Hold a modifier for the clicks that follow; background clicks carry it as a flag, not as a key event."""
		self._flags |= key_names.modifier(key)

	async def key_up(self, key: str) -> None:
		self._flags &= ~key_names.modifier(key)

	async def type(self, text: str) -> None:
		await asyncio.to_thread(self._desk.loan.check)
		target = await asyncio.to_thread(self._key_target)
		if not await asyncio.to_thread(self._insert, target, text):
			await asyncio.to_thread(self._keys, target, lambda sky: sky.text(target.pid, text, KEY_GAP_S))

	async def keypress(self, keys: Sequence[str]) -> None:
		events = key_names.chord(keys)
		await asyncio.to_thread(self._desk.loan.check)
		target = await asyncio.to_thread(self._key_target)
		await asyncio.to_thread(self._keys, target, lambda sky: self._press(sky, target, events))

	async def _click(self, x: int, y: int, button: Button, count: int) -> None:
		window, flags = await self._route(x, y), self._flags
		await self._post(lambda sky: sky.click(window, (x, y), button, count, flags))

	async def _post(self, send: Callable[[Skylight], T]) -> T:
		sky = self._desk.sky
		return await asyncio.to_thread(send, sky)

	def _prime(self, window: ScreenWindow) -> None:
		self._desk.sky.prime(window.pid, window.number, full=False)
		self._desk.sleep(PRIME_SETTLE_S)

	async def _route(self, x: int, y: int) -> ScreenWindow:
		await asyncio.to_thread(self._desk.loan.check)
		window = self._routed.get((x, y)) or await asyncio.to_thread(self._window_at, x, y)
		self._routed[(x, y)] = self._desk.last = window
		return window

	def _window_at(self, x: int, y: int) -> ScreenWindow:
		"""The window input at a point goes to: the request's app's there, else the topmost one."""
		api = self._desk.session.api
		with api.pool():
			windows, front, apps, scope = api.windows_at(x, y), api.frontmost(), set(api.apps().values()), self._scope(api)
			mine = [each for each in windows if each.pid == scope] or self._elsewhere(api, scope, x, y)
		window = mine[0] if mine else windows[0] if windows else None
		if window is None:
			raise BackgroundRefusal("No window is at that point; nothing was sent.")
		if window.pid == front:
			raise BackgroundRefusal(_front_refused(window.owner))
		if window.pid not in apps:
			raise BackgroundRefusal(
				f"That point is on {window.owner}, not on an app's window, and background input goes only to app windows;"
				+ " nothing was sent."
			)
		return window

	def _covered(self, window: ScreenWindow, x: int, y: int) -> str | None:
		"""Where a point is when the screen does not show the window's app there (a tooltip of it counts), else None."""
		api = self._desk.session.api
		with api.pool():
			shown = api.windows_at(x, y)
		if shown and shown[0].pid == window.pid:
			return None
		return "off this screen" if not shown else f"under {shown[0].owner}'s window"

	def _elsewhere(self, api: Api, scope: int | None, x: int, y: int) -> list[ScreenWindow]:
		"""The request's app's windows at the point that the screen does not show, as on another Space while the user
		works in a full-screen app: by accessibility, its focused and main window (which it names on any Space, where
		its window list is empty) and the windows it lists, by the number the window server knows them by."""
		if scope is None:
			return []
		found: dict[int, ScreenWindow] = {}
		try:
			values = api.read(api.application(scope), ("AXFocusedWindow", "AXMainWindow", "AXWindows"))
			listed = [values.get("AXFocusedWindow"), values.get("AXMainWindow"), *values.get("AXWindows", [])]
			for element in (each for each in listed if each is not None):
				shown = api.read(element, ("AXPosition", "AXSize"))
				frame, number = (*shown.get("AXPosition", ()), *shown.get("AXSize", ())), api.window_number(element)
				if len(frame) == 4 and number is not None:
					framed = (frame[0], frame[1], frame[2], frame[3])
					found.setdefault(number, ScreenWindow(scope, self._app or str(scope), 0, framed, number))
		except AxCallError:
			return []
		return [each for each in found.values() if each.holds(x, y)]

	def _scope(self, api: Api) -> int | None:
		if self._app is None:
			return None
		try:
			return api.pid(self._app)
		except AppNotFoundError:
			return None

	def _key_target(self) -> KeyTarget:
		"""The window keys go to: the request's app's (the window input last went to in it, else its focused window),
		else the window input last went to."""
		api, last = self._desk.session.api, self._desk.last
		with api.pool():
			front, scope = api.frontmost(), self._scope(api)
			pid = scope if scope is not None else None if last is None else last.pid
			if pid is None:
				raise BackgroundRefusal(
					"Keys in the background go to the app input last went to, and there is none yet: read the app with"
					+ " cua_ui_tree and its app, or click into its window, first. Nothing was sent."
				)
			name = self._app if scope is not None and self._app else last.owner if last else str(pid)
			if pid == front:
				raise BackgroundRefusal(_front_refused(name))
			if last is not None and last.pid == pid:
				return KeyTarget(pid, name, last.number)
			try:
				focused = api.read(api.application(pid), ("AXFocusedWindow",)).get("AXFocusedWindow")
			except AxCallError as error:
				raise BackgroundRefusal(f"{name}'s focused window could not be read ({error}); nothing was sent.") from error
			number = None if focused is None else api.window_number(focused)
		if number is None:
			raise BackgroundRefusal(f"{name} has no window that takes keys; nothing was sent.")
		return KeyTarget(pid, name, number)

	def _insert(self, target: KeyTarget, text: str) -> bool:
		"""Put the text in at the caret of the target window's focused text element through accessibility, as typing
		would; False when the window has no focused text element or it does not take text this way."""
		api = self._desk.session.api
		with api.pool():
			try:
				focused = api.read(api.application(target.pid), ("AXFocusedUIElement",)).get("AXFocusedUIElement")
				shown = {} if focused is None else api.read(focused, ("AXRole", "AXWindow"))
				window = shown.get("AXWindow")
				if shown.get("AXRole") not in TEXT_ROLES or window is None or api.window_number(window) != target.number:
					return False
				api.set(focused, "AXSelectedText", text)
			except AxCallError:
				return False
		return True

	def _keys(self, target: KeyTarget, send: Callable[[Skylight], None]) -> None:
		"""Send keys once the target window is proven its app's key window; refused, with nothing sent, without that."""
		sky, api = self._desk.sky, self._desk.session.api
		with api.pool():
			key_priming.prime(target.number, key_priming.LiveOps(api, sky, target, self._desk.sleep))
			send(sky)

	def _press(self, sky: Skylight, target: KeyTarget, events: Sequence[key_names.KeyEvent]) -> None:
		for event in events:
			sky.key(target.pid, event.code, event.down, event.flags)
			self._desk.sleep(KEY_GAP_S)


def _front_refused(app: str) -> str:
	return (
		f"{app} is the app in front, which localhost.background leaves to the user, so nothing was sent to it. Act in"
		+ " another app's window, or set localhost.background to false to work in the front app."
	)

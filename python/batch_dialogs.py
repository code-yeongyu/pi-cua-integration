"""Dialogs that come up while a batch runs: a sheet or alert its steps did not plan for stops the batch, unless
on_dialog names the button that answers it.

After a step that acts on the app, the batch gives the app GRACE_MS to show a dialog, then looks at the app's focused
window. A sheet or dialog that was not open before is planned for when the next step names an element in it.
Otherwise on_dialog presses the first of its button names the dialog offers, waits for the dialog to close and the
batch goes on; without a rule or a matching button the dialog stays open and the batch stops before the next step.
A dialog already open when the batch starts is answered the same way, but one no rule answers does not stop it.
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK - the daemon runs on asyncio and stays dependency-free aside from cua
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Final

from . import ax_tree
from .ax_api import AppNotFoundError, AxCallError, AxUnavailableError, NoWindowError, Scope
from .ax_session import AxSession
from .screen_settle import Clock

GRACE_MS: Final = 60
CLOSE_WAIT_MS: Final = 2000
CLOSE_POLL_MS: Final = 50
MAX_ANSWERS: Final = 8
MAX_NAMES: Final = 8
# A macOS permission request offers exactly two buttons: "Don't Allow", and "Allow" or "OK".
DENY: Final = "don't allow"
PERMISSION_PAIRS: Final = (frozenset({DENY, "allow"}), frozenset({DENY, "ok"}))
# Looking can meet no accessibility, an app that quit or closed its window, or one too busy to answer. None of them
# shows a dialog, and a step that needs the window reports the reason itself.
_UNSEEN: Final = (AxUnavailableError, AxCallError, AppNotFoundError, NoWindowError)


@dataclass(frozen=True, slots=True)
class Rule:
	"""on_dialog: names of buttons that answer an unplanned dialog; the first one the dialog offers is pressed."""

	press: tuple[str, ...]

	@classmethod
	def parse(cls, raw: Any) -> Rule | None:
		if raw is None:
			return None
		press = raw.get("press") if isinstance(raw, Mapping) and set(raw) == {"press"} else None
		names = [press] if isinstance(press, str) else press
		if not isinstance(names, list) or not 1 <= len(names) <= MAX_NAMES:
			raise ValueError(f'on_dialog must be {{"press": a button name or a list of 1 to {MAX_NAMES} of them}}.')
		if not all(isinstance(name, str) and name.strip() for name in names):
			raise ValueError("on_dialog button names must be non-empty strings.")
		return cls(tuple(names))


@dataclass(frozen=True, slots=True)
class Dialog:
	"""A sheet or dialog as a batch reports it: its kind, what it asks, and its buttons."""

	element: Any
	kind: str
	message: str
	buttons: tuple[ax_tree.Node, ...]

	def named(self) -> str:
		asks = f" {ax_tree.quote(self.message)}" if self.message else ""
		return f"a {self.kind.lower()}{asks}"

	def describe(self) -> str:
		offers = ", ".join(ax_tree.quote(button.name) for button in self.buttons if button.name)
		return self.named() + (f" with the buttons {offers}" if offers else "")

	def answers(self) -> tuple[str, ...]:
		"""The button names on_dialog could answer it with: of a permission request only the one that denies it, which a
		careful batch names before the request comes up; of any other dialog every button it offers."""
		names = tuple(button.name for button in self.buttons if button.name and "disabled" not in button.flags)
		if len(names) == 2 and frozenset(map(ax_tree.fold, names)) in PERMISSION_PAIRS:
			return tuple(name for name in names if ax_tree.fold(name) == DENY)
		return names


class Watch:
	"""The dialogs one batch has met. Those open at its start or planned for are known; others are answered or open."""

	def __init__(self, session: AxSession, app: str | None, rule: Rule | None, clock: Clock) -> None:
		self._session = session
		self._app = app
		self._rule = rule
		self._clock = clock
		self._known: list[Any] = []
		self._answers = 0
		self._answered: list[str] = []
		self.open: Dialog | None = None

	async def start(self, planned: ax_tree.Selector | None) -> bool:
		"""Answer the dialog open at the start as look does, planned for when the first step names an element in it; one
		the rule does not answer is known instead of open. False when this host's accessibility cannot be read at all."""
		try:
			scope = await asyncio.to_thread(self._session.peek, self._app)
		except AxUnavailableError:
			return False
		except _UNSEEN:
			return True
		if scope.dialog is not None and self._rule is None:
			self._known.append(scope.dialog)
		elif scope.dialog is not None and (left := await self.look(planned)) is not None:
			self._known.append(left.element)
			self.open = None
		return True

	async def after_step(self, planned: ax_tree.Selector | None) -> Dialog | None:
		"""Once the app had GRACE_MS to show a dialog the last step opened, handle it as look does."""
		await self._clock.sleep(GRACE_MS / 1000)
		return await self.look(planned)

	async def look(self, planned: ax_tree.Selector | None) -> Dialog | None:
		"""Answer new dialogs until none is left or one shows an element planned names; the dialog left open."""
		while (scope := await self._peek()) is not None and scope.dialog is not None and scope.dialog not in self._known:
			if planned is not None and await self._find(planned):
				self._known.append(scope.dialog)
				return None
			dialog = await self._read(scope)
			button = self._choice(dialog)
			if button is None or not await self._answer(dialog, button):
				self.open = dialog
				return dialog
		return None

	def take(self) -> list[str]:
		"""What was answered since the last call, for the step that led to it."""
		answered, self._answered = self._answered, []
		return answered

	def _choice(self, dialog: Dialog) -> ax_tree.Node | None:
		"""The first button the rule names that the dialog offers: by its exact name, else the one name containing it."""
		usable = [button for button in dialog.buttons if "disabled" not in button.flags]
		for wanted in () if self._rule is None else self._rule.press:
			exact = [button for button in usable if ax_tree.fold(button.name) == ax_tree.fold(wanted)]
			chosen = exact or [button for button in usable if ax_tree.fold(wanted) in ax_tree.fold(button.name)]
			if len(chosen) == 1:
				return chosen[0]
		return None

	async def _answer(self, dialog: Dialog, button: ax_tree.Node) -> bool:
		"""Press the button and wait for the dialog to close; whether it closed."""
		if self._answers >= MAX_ANSWERS:
			return False
		self._answers += 1
		self._known.append(dialog.element)
		pressed = f"{ax_tree.quote(button.name)} in {dialog.named()}"
		try:
			await asyncio.to_thread(self._press, button.element)
		except AxCallError as error:
			self._answered.append(f"pressing {pressed} failed ({error})")
			return False
		deadline = self._clock.now() + CLOSE_WAIT_MS / 1000
		while (scope := await self._peek()) is not None and scope.dialog == dialog.element:
			if self._clock.now() >= deadline:
				self._answered.append(f"pressed {pressed}, but it stayed open")
				return False
			await self._clock.sleep(CLOSE_POLL_MS / 1000)
		self._answered.append(f"answered {dialog.named()} with {ax_tree.quote(button.name)}")
		return True

	async def _read(self, scope: Scope) -> Dialog:
		nodes = await self._find(ax_tree.Selector())
		message = next((node.name for node in nodes if node.role in ax_tree.TEXT_ROLES and node.name), "")
		buttons = tuple(node for node in nodes if node.role == "AXButton")
		return Dialog(scope.dialog, scope.kind, message, buttons)

	def _press(self, element: Any) -> None:
		api = self._session.api
		with api.pool():
			api.perform(element, "AXPress")

	async def _peek(self) -> Scope | None:
		try:
			return await asyncio.to_thread(self._session.peek, self._app)
		except _UNSEEN:
			return None

	async def _find(self, selector: ax_tree.Selector) -> list[ax_tree.Node]:
		try:
			return await asyncio.to_thread(self._session.find, selector, self._app)
		except _UNSEEN:
			return []

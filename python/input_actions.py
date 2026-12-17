"""Pointer and keyboard input on a cua target: a sandbox or the host.

Points are in the target's own coordinates; the daemon maps screenshot pixels
before calling in. cua versions differ in which mouse and keyboard methods they
offer, so each action uses the methods the target has.
"""

from __future__ import annotations

import inspect
from collections.abc import Sequence
from typing import Any, Literal, NoReturn

Button = Literal["left", "right", "middle"]
Point = tuple[int, int]


class TargetInputError(RuntimeError):
	"""The target lacks the mouse or keyboard support an action needs."""

	def __init__(self, missing: str) -> None:
		super().__init__(f"Target has no {missing}")
		self.missing = missing


class KeyChordError(ValueError):
	"""A key chord that names no key."""

	def __init__(self, chord: str) -> None:
		super().__init__(f"Key chord must contain at least one key, got {chord!r}.")
		self.chord = chord


class UnknownButtonError(ValueError):
	"""A mouse button other than left, right or middle."""

	def __init__(self, button: str) -> None:
		super().__init__(f"Unknown mouse button {button!r}; use left, right or middle.")
		self.button = button


def parse_button(value: str) -> Button:
	if value in ("left", "right", "middle"):
		return value
	raise UnknownButtonError(value)


def split_chord(chord: str) -> list[str]:
	"""The keys of a chord such as 'ctrl+shift+t', modifiers first."""
	keys = [key.strip() for key in chord.split("+") if key.strip()]
	if not keys:
		raise KeyChordError(chord)
	return keys


async def click(target: Any, point: Point, button: Button, clicks: int) -> None:
	"""Click a button once or more at a point; a left double click is one native double click."""
	mouse = _mouse(target)
	x, y = point
	if button == "left" and clicks == 2 and hasattr(mouse, "double_click"):
		await _maybe_await(mouse.double_click(x, y))
		return
	for _ in range(clicks):
		match button:
			case "left":
				await _maybe_await(mouse.click(x, y) if hasattr(mouse, "click") else mouse.left_click(x, y))
			case "right":
				await _maybe_await(
					mouse.right_click(x, y) if hasattr(mouse, "right_click") else mouse.click(x, y, button="right")
				)
			case "middle":
				await _maybe_await(
					mouse.middle_click(x, y) if hasattr(mouse, "middle_click") else mouse.click(x, y, button="middle")
				)
			case unreachable:
				assert_never(unreachable)


async def scroll(target: Any, point: Point, scroll_x: int, scroll_y: int) -> None:
	mouse = _mouse(target)
	if not hasattr(mouse, "scroll"):
		raise TargetInputError(".mouse.scroll method")
	await _maybe_await(mouse.scroll(*point, scroll_x, scroll_y))


async def type_text(target: Any, text: str) -> None:
	await _maybe_await(_keyboard(target).type(text))


async def press(target: Any, chords: Sequence[str]) -> None:
	"""Press each chord in order; every chord is checked before any key goes down."""
	keyboard = _keyboard(target)
	for keys in [split_chord(chord) for chord in chords]:
		if hasattr(keyboard, "keypress"):
			await _maybe_await(keyboard.keypress(keys))
		elif hasattr(keyboard, "hotkey"):
			await _maybe_await(keyboard.hotkey(keys))
		elif hasattr(keyboard, "press") and len(keys) == 1:
			await _maybe_await(keyboard.press(keys[0]))
		else:
			raise TargetInputError(f"keyboard method that can press {'+'.join(keys)!r}")


def _mouse(target: Any) -> Any:
	mouse = getattr(target, "mouse", None)
	if mouse is None:
		raise TargetInputError(".mouse interface")
	return mouse


def _keyboard(target: Any) -> Any:
	keyboard = getattr(target, "keyboard", None)
	if keyboard is None:
		raise TargetInputError(".keyboard interface")
	return keyboard


def assert_never(value: NoReturn) -> NoReturn:
	"""typing.assert_never needs Python 3.11; the daemon still starts on older interpreters to report them."""
	raise AssertionError(f"Unhandled value: {value!r}")


async def _maybe_await(value: Any) -> Any:
	"""cua's Sandbox methods are coroutines; some older targets answer synchronously."""
	if inspect.isawaitable(value):
		return await value
	return value

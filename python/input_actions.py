"""Pointer and keyboard input on a cua target: a sandbox or the host.

Points are in the target's own coordinates; the daemon maps screenshot pixels
before calling in. cua versions differ in which mouse and keyboard methods they
offer, so each action uses the methods the target has.
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK - the daemon runs on asyncio and stays dependency-free aside from cua
import inspect
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final, Literal, NoReturn

Button = Literal["left", "right", "middle"]
Point = tuple[int, int]
ToTarget = Callable[[int, int], Point]

# Apps start a drag only after seeing the pointer move with the button held, so a drag moves in
# steps and pauses after the press and before the release.
DRAG_STEPS: Final = 10
DRAG_STEP_S: Final = 0.015
DRAG_HOLD_S: Final = 0.05


@dataclass(frozen=True, slots=True)
class Click:
	"""A click request: where, which button, how many times, and the keys held meanwhile."""

	point: Point
	button: Button
	clicks: int
	modifiers: tuple[str, ...] = ()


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


def request(kind: str, params: Mapping[str, Any], to_target: ToTarget) -> Callable[[Any], Awaitable[None]]:
	"""Parse one input request (a tool call or a batch step) into an action to run on a target.

	Pixels are mapped through to_target and chords are split here, so a bad coordinate or chord fails before
	anything runs.
	"""

	def point(x: str, y: str) -> Point:
		return to_target(int(params[x]), int(params[y]))

	match kind:
		case "click":
			modifiers = tuple(str(key) for key in params.get("modifiers") or ())
			button = parse_button(str(params.get("button", "left")))
			clicked = Click(point("x", "y"), button, int(params.get("clicks", 1)), modifiers)
			return lambda target: click(target, clicked)
		case "move":
			moved = point("x", "y")
			return lambda target: move(target, moved)
		case "drag":
			start, end = point("from_x", "from_y"), point("to_x", "to_y")
			return lambda target: drag(target, start, end)
		case "type":
			text = str(params["text"])
			return lambda target: type_text(target, text)
		case "key":
			keys = params["keys"]
			chords = [split_chord(str(chord)) for chord in (keys if isinstance(keys, list) else [keys])]
			return lambda target: press(target, chords)
		case "scroll":
			at = point("x", "y")
			delta = (int(params.get("scroll_x", params.get("dx", 0))), int(params.get("scroll_y", params.get("dy", 0))))
			return lambda target: scroll(target, at, delta)
		case _:
			raise ValueError(f"Unknown input action {kind!r}.")


async def click(target: Any, request: Click) -> None:
	"""Click, holding the request's modifier keys down until the click is done."""
	mouse = _mouse(target)
	if not request.modifiers:
		await _click(mouse, request)
		return
	keyboard = _keyboard(target)
	if not (hasattr(keyboard, "key_down") and hasattr(keyboard, "key_up")):
		raise TargetInputError("keyboard key_down/key_up methods to hold modifier keys")
	held: list[str] = []
	try:
		for key in request.modifiers:
			await _maybe_await(keyboard.key_down(key))
			held.append(key)
		await _click(mouse, request)
	finally:
		for key in reversed(held):
			await _maybe_await(keyboard.key_up(key))


async def move(target: Any, point: Point) -> None:
	"""Move the pointer without pressing a button, so hover effects show."""
	mouse = _mouse(target)
	if not hasattr(mouse, "move"):
		raise TargetInputError(".mouse.move method")
	await _maybe_await(mouse.move(*point))


async def drag(target: Any, start: Point, end: Point) -> None:
	"""Press the left button at start, move to end in steps, and release there."""
	mouse = _mouse(target)
	if not all(hasattr(mouse, name) for name in ("mouse_down", "move", "mouse_up")):
		if not hasattr(mouse, "drag"):
			raise TargetInputError(".mouse.drag method or mouse_down/move/mouse_up methods")
		await _maybe_await(mouse.drag(*start, *end))
		return
	await _maybe_await(mouse.mouse_down(*start))
	try:
		await asyncio.sleep(DRAG_HOLD_S)
		for point in _path(start, end):
			await _maybe_await(mouse.move(*point))
			await asyncio.sleep(DRAG_STEP_S)
		await asyncio.sleep(DRAG_HOLD_S)
	finally:
		await _maybe_await(mouse.mouse_up(*end))


async def _click(mouse: Any, request: Click) -> None:
	"""Click a button once or more; a left double click is one native double click."""
	x, y = request.point
	if request.button == "left" and request.clicks == 2 and hasattr(mouse, "double_click"):
		await _maybe_await(mouse.double_click(x, y))
		return
	for _ in range(request.clicks):
		match request.button:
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


async def scroll(target: Any, point: Point, delta: Point) -> None:
	mouse = _mouse(target)
	if not hasattr(mouse, "scroll"):
		raise TargetInputError(".mouse.scroll method")
	await _maybe_await(mouse.scroll(*point, *delta))


async def type_text(target: Any, text: str) -> None:
	await _maybe_await(_keyboard(target).type(text))


async def press(target: Any, chords: Sequence[Sequence[str]]) -> None:
	"""Press each chord's keys together, one chord after another."""
	keyboard = _keyboard(target)
	for keys in [list(chord) for chord in chords]:
		if hasattr(keyboard, "keypress"):
			await _maybe_await(keyboard.keypress(keys))
		elif hasattr(keyboard, "hotkey"):
			await _maybe_await(keyboard.hotkey(keys))
		elif hasattr(keyboard, "press") and len(keys) == 1:
			await _maybe_await(keyboard.press(keys[0]))
		else:
			raise TargetInputError(f"keyboard method that can press {'+'.join(keys)!r}")


def _path(start: Point, end: Point) -> list[Point]:
	"""DRAG_STEPS evenly spaced points after start; the last one is end."""
	(x0, y0), (x1, y1) = start, end
	return [
		(x0 + (x1 - x0) * step // DRAG_STEPS, y0 + (y1 - y0) * step // DRAG_STEPS) for step in range(1, DRAG_STEPS + 1)
	]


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

"""Pointer and keyboard input on a cua target: a sandbox or the host.

Points are in the target's own coordinates; the daemon maps screenshot pixels
before calling in. cua versions differ in which mouse and keyboard methods they
offer, so each action uses the methods the target has.

cua presses where its input backend reads the pointer at that moment, and on the
host that reading trails a move posted just before (pynput sets the position,
then reads it back to build the press). So a press first sends the pointer to its
point and, where the pointer can be read, waits until it reads there.
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK - the daemon runs on asyncio and stays dependency-free aside from cua
import inspect
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final, Literal, NoReturn

Button = Literal["left", "right", "middle"]
Kind = Literal["click", "move", "drag", "type", "key", "scroll"]
Point = tuple[int, int]
ToTarget = Callable[[int, int], Point]
Where = Callable[[], tuple[float, float] | None]

# A press waits at most this long for the pointer to read where it was sent, looking this often.
ARRIVE_CAP_S: Final = 0.1
ARRIVE_POLL_S: Final = 0.002


@dataclass(frozen=True, slots=True)
class Pace:
	"""How a drag moves: how long the button is held still, in how many steps it moves, and the pause before release.

	Apps start a drag only after the pointer moves with the button held, and a drop target takes the place the
	pointer rests on, so a drag holds still after the press and before the release.
	"""

	hold_s: float
	steps: int
	step_s: float
	dwell_s: float


BRISK: Final = Pace(hold_s=0.03, steps=5, step_s=0.01, dwell_s=0.04)
CAREFUL: Final = Pace(hold_s=0.1, steps=10, step_s=0.015, dwell_s=0.1)


@dataclass(frozen=True, slots=True)
class Device:
	"""A target to send input to, and where its pointer is when that can be read (on the host), else None."""

	target: Any
	where: Where | None = None


Action = Callable[[Device], Awaitable[None]]


@dataclass(frozen=True, slots=True)
class Click:
	"""A click request: where, which button, how many times, and the keys held meanwhile."""

	point: Point
	button: Button
	clicks: int
	modifiers: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Drag:
	"""A drag request: press at start, move to end at a pace, and release there."""

	start: Point
	end: Point
	pace: Pace = BRISK


@dataclass(frozen=True, slots=True)
class InputAction:
	"""A parsed input request: its kind, the target point the pointer acts at first (None for text and keys), and
	how to run it on a device."""

	kind: Kind
	point: Point | None
	run: Action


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


# Punctuation keys by their spelled-out names, as in 'asterisk' or 'cmd+plus', given as the character they type.
SPELLED: Final[dict[str, str]] = {
	"asterisk": "*",
	"star": "*",
	"plus": "+",
	"minus": "-",
	"hyphen": "-",
	"dash": "-",
	"equal": "=",
	"equals": "=",
	"comma": ",",
	"period": ".",
	"dot": ".",
	"slash": "/",
	"backslash": "\\",
	"semicolon": ";",
	"colon": ":",
	"apostrophe": "'",
	"quote": "'",
	"grave": "`",
	"backtick": "`",
	"underscore": "_",
	"exclamation": "!",
	"at": "@",
	"hash": "#",
	"dollar": "$",
	"percent": "%",
	"caret": "^",
	"ampersand": "&",
	"question": "?",
	"bracketleft": "[",
	"bracketright": "]",
	"braceleft": "{",
	"braceright": "}",
	"parenleft": "(",
	"parenright": ")",
	"less": "<",
	"greater": ">",
	"tilde": "~",
	"bar": "|",
	"pipe": "|",
}


def split_chord(chord: str) -> list[str]:
	"""The keys of a chord such as 'ctrl+shift+t', modifiers first; a key spelled out (asterisk) is its character."""
	keys = [SPELLED.get(key.strip().lower(), key.strip()) for key in chord.split("+") if key.strip()]
	if not keys:
		raise KeyChordError(chord)
	return keys


def request(kind: str, params: Mapping[str, Any], to_target: ToTarget) -> InputAction:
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
			return InputAction("click", clicked.point, lambda device: click(device, clicked))
		case "move":
			moved = point("x", "y")
			return InputAction("move", moved, lambda device: move(device, moved))
		case "drag":
			dragged = Drag(point("from_x", "from_y"), point("to_x", "to_y"))
			return InputAction("drag", dragged.start, lambda device: drag(device, dragged))
		case "type":
			text = str(params["text"])
			return InputAction("type", None, lambda device: type_text(device, text))
		case "key":
			keys = params["keys"]
			chords = [split_chord(str(chord)) for chord in (keys if isinstance(keys, list) else [keys])]
			return InputAction("key", None, lambda device: press(device, chords))
		case "scroll":
			at = point("x", "y")
			delta = (int(params.get("scroll_x", params.get("dx", 0))), int(params.get("scroll_y", params.get("dy", 0))))
			return InputAction("scroll", at, lambda device: scroll(device, at, delta))
		case _:
			raise ValueError(f"Unknown input action {kind!r}.")


async def click(device: Device, request: Click) -> None:
	"""Click once the pointer is there, holding the request's modifier keys down until the click is done."""
	mouse = _mouse(device.target)
	await _reach(device, mouse, request.point)
	if not request.modifiers:
		await _click(mouse, request)
		return
	keyboard = _keyboard(device.target)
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


async def move(device: Device, point: Point) -> None:
	"""Move the pointer without pressing a button, so hover effects show; a target that lends the pointer only to a
	hover (the host in the background) hovers there instead."""
	mouse = _mouse(device.target)
	if hasattr(mouse, "hover"):
		await _maybe_await(mouse.hover(*point))
		return
	if not hasattr(mouse, "move"):
		raise TargetInputError(".mouse.move method")
	await _maybe_await(mouse.move(*point))


async def drag(device: Device, request: Drag) -> None:
	"""Press the left button at start, move to end in steps, and release there."""
	mouse = _mouse(device.target)
	start, end, pace = request.start, request.end, request.pace
	await _reach(device, mouse, start)
	if not all(hasattr(mouse, name) for name in ("mouse_down", "move", "mouse_up")):
		if not hasattr(mouse, "drag"):
			raise TargetInputError(".mouse.drag method or mouse_down/move/mouse_up methods")
		await _maybe_await(mouse.drag(*start, *end))
		return
	await _maybe_await(mouse.mouse_down(*start))
	try:
		await asyncio.sleep(pace.hold_s)
		for step, point in enumerate(_path(start, end, pace.steps)):
			if step:
				await asyncio.sleep(pace.step_s)
			await _maybe_await(mouse.move(*point))
		# The release, like the press, goes where the pointer reads, so the last step must land first.
		await _arrive(device, end)
		await asyncio.sleep(pace.dwell_s)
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


async def scroll(device: Device, point: Point, delta: Point) -> None:
	"""Scroll at point; the wheel turns wherever the pointer is, so it goes there first."""
	mouse = _mouse(device.target)
	if not hasattr(mouse, "scroll"):
		raise TargetInputError(".mouse.scroll method")
	await _reach(device, mouse, point)
	await _maybe_await(mouse.scroll(*point, *delta))


async def type_text(device: Device, text: str) -> None:
	await _maybe_await(_keyboard(device.target).type(text))


async def press(device: Device, chords: Sequence[Sequence[str]]) -> None:
	"""Press each chord's keys together, one chord after another."""
	keyboard = _keyboard(device.target)
	for keys in [list(chord) for chord in chords]:
		if hasattr(keyboard, "keypress"):
			await _maybe_await(keyboard.keypress(keys))
		elif hasattr(keyboard, "hotkey"):
			await _maybe_await(keyboard.hotkey(keys))
		elif hasattr(keyboard, "press") and len(keys) == 1:
			await _maybe_await(keyboard.press(keys[0]))
		else:
			raise TargetInputError(f"keyboard method that can press {'+'.join(keys)!r}")


async def _reach(device: Device, mouse: Any, point: Point) -> None:
	"""Send the pointer to point unless it reads there, then wait until it does, so a press made next lands on it."""
	if not hasattr(mouse, "move") or _reads(device, point):
		return
	await _maybe_await(mouse.move(*point))
	await _arrive(device, point)


async def _arrive(device: Device, point: Point) -> None:
	"""Wait at most ARRIVE_CAP_S until the pointer reads point; a pointer that cannot be read is not waited for."""
	deadline = time.monotonic() + ARRIVE_CAP_S
	while _reads(device, point) is False and time.monotonic() < deadline:
		await asyncio.sleep(ARRIVE_POLL_S)


def _reads(device: Device, point: Point) -> bool | None:
	"""Whether the pointer reads within a point of point, or None when it cannot be read."""
	at = None if device.where is None else device.where()
	if at is None:
		return None
	return abs(at[0] - point[0]) < 1 and abs(at[1] - point[1]) < 1


def _path(start: Point, end: Point, steps: int) -> list[Point]:
	"""steps evenly spaced points after start; the last one is end."""
	(x0, y0), (x1, y1) = start, end
	return [(x0 + (x1 - x0) * step // steps, y0 + (y1 - y0) * step // steps) for step in range(1, steps + 1)]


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

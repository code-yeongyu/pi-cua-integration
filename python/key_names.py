"""Key names as cua_auto takes them (enter, esc, cmd, f5, or one character) turned into the macOS virtual key codes and
modifier flags that background keys are posted with (see host_background). Characters are keys of the US layout."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Final

SHIFT: Final = 0x20000
CONTROL: Final = 0x40000
OPTION: Final = 0x80000
COMMAND: Final = 0x100000
MODIFIERS: Final[dict[str, tuple[int, int]]] = {
	**dict.fromkeys(("shift", "shift_l"), (56, SHIFT)),
	"shift_r": (60, SHIFT),
	**dict.fromkeys(("ctrl", "control", "ctrl_l"), (59, CONTROL)),
	"ctrl_r": (62, CONTROL),
	**dict.fromkeys(("alt", "option", "alt_l", "option_l"), (58, OPTION)),
	**dict.fromkeys(("alt_r", "option_r"), (61, OPTION)),
	**dict.fromkeys(("cmd", "command", "meta", "super", "win", "cmd_l"), (55, COMMAND)),
	"cmd_r": (54, COMMAND),
}
FUNCTION_CODES: Final = (122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80, 90)
NAMED: Final[dict[str, int]] = {
	**dict.fromkeys(("enter", "return"), 36),
	**dict.fromkeys(("esc", "escape"), 53),
	"space": 49,
	"tab": 48,
	"backspace": 51,
	"delete": 117,
	"home": 115,
	"end": 119,
	**dict.fromkeys(("pageup", "page_up"), 116),
	**dict.fromkeys(("pagedown", "page_down"), 121),
	"up": 126,
	"down": 125,
	"left": 123,
	"right": 124,
	**dict.fromkeys(("capslock", "caps_lock"), 57),
	**{f"f{number}": code for number, code in enumerate(FUNCTION_CODES, start=1)},
}
CHARACTERS: Final[dict[str, int]] = {
	**{character: code for code, character in enumerate("asdfhgzxcv")},
	**{character: code for code, character in enumerate("bqweryt123465=97-80]ou[ip", start=11)},
	**{character: code for code, character in enumerate("lj'k;\\,/nm.", start=37)},
	"`": 50,
}
# A shifted character of the US layout, and the character on the same key.
SHIFTED: Final = dict(zip('!@#$%^&*()_+{}|:"<>?~', "1234567890-=[]\\;',./`", strict=True))


class UnknownKeyError(ValueError):
	"""A key name that has no key on a Mac."""

	def __init__(self, name: str) -> None:
		super().__init__(f"Unknown key {name!r}; use a name like enter, esc, tab, cmd, f5 or a single character.")
		self.name = name


@dataclass(frozen=True, slots=True)
class KeyEvent:
	"""One key going down or up, with the modifier flags that are down at that moment."""

	code: int
	down: bool
	flags: int


def modifier(name: str) -> int:
	"""The flag a modifier key sets while it is down."""
	found = MODIFIERS.get(name.strip().lower())
	if found is None:
		raise UnknownKeyError(name)
	return found[1]


def chord(keys: Sequence[str]) -> list[KeyEvent]:
	"""A chord's key events: its keys down in order, then up in reverse, each with the modifiers down at that moment
	(and shift for a character typed with it)."""
	pressed = [_key(name) for name in keys]
	events: list[KeyEvent] = []
	flags = 0
	for code, flag, shift in pressed:
		flags |= flag
		events.append(KeyEvent(code, True, flags | shift))
	for code, flag, shift in reversed(pressed):
		flags &= ~flag
		events.append(KeyEvent(code, False, flags | shift))
	return events


def _key(name: str) -> tuple[int, int, int]:
	"""A key's code, the flag it sets while down, and the shift its character needs."""
	lowered = name.strip().lower()
	if lowered in MODIFIERS:
		code, flag = MODIFIERS[lowered]
		return code, flag, 0
	if lowered in NAMED:
		return NAMED[lowered], 0, 0
	if name in CHARACTERS:
		return CHARACTERS[name], 0, 0
	if len(name) == 1 and name.isupper() and name.lower() in CHARACTERS:
		return CHARACTERS[name.lower()], 0, SHIFT
	if name in SHIFTED:
		return CHARACTERS[SHIFTED[name]], 0, SHIFT
	raise UnknownKeyError(name)

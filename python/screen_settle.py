"""Wait after an input action until the screen shows its result and holds still.

The daemon looks at the screen right before an action, then from FIRST_LOOK_MS
after it every LOOK_INTERVAL_MS, and compares the looks on a grey thumbnail with
one cell per CELL x CELL image pixels. A cell has changed when its brightness
moves by more than CELL_NOISE, so JPEG noise and faint animation never count.

The screen has settled once it differs from before the action in cells that held
still since the previous look, while at most STILL_CELLS cells moved (a caret,
spinner or clock elsewhere). Until the screen shows a change the daemon keeps
looking, so a slow app is not reported unchanged early. No look starts after
SETTLE_CAP_MS.
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK - the daemon runs on asyncio and stays dependency-free aside from cua
import importlib
import io
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Final, Generic, Literal, Protocol, TypeVar

FIRST_LOOK_MS: Final = 40
LOOK_INTERVAL_MS: Final = 60
SETTLE_CAP_MS: Final = 600
CELL: Final = 8
CELL_NOISE: Final = 8
STILL_CELLS: Final = 16

Outcome = Literal["settled", "unchanged", "changing"]
FrameT = TypeVar("FrameT")


class Clock(Protocol):
	"""Monotonic seconds, and a way to wait."""

	def now(self) -> float: ...

	async def sleep(self, seconds: float) -> None: ...


class _MonotonicClock:
	def now(self) -> float:
		return time.monotonic()

	async def sleep(self, seconds: float) -> None:
		await asyncio.sleep(seconds)


MONOTONIC: Final = _MonotonicClock()


@dataclass(frozen=True, slots=True)
class Look(Generic[FrameT]):
	"""A screenshot taken while settling, with the grey cells it is compared by."""

	frame: FrameT
	cells: bytes


@dataclass(frozen=True, slots=True)
class Area:
	"""Pixels of a screenshot: a box (left, top, right, bottom) in a screenshot of size (width, height)."""

	box: tuple[int, int, int, int]
	size: tuple[int, int]

	def cells(self, count: int) -> frozenset[int] | None:
		"""The cells of the grey thumbnail the box covers, or None when a thumbnail of count cells is not of a screenshot
		this size."""
		columns, rows = -(-self.size[0] // CELL), -(-self.size[1] // CELL)
		if columns * rows != count:
			return None
		left, top, right, bottom = self.box
		return frozenset(
			row * columns + column
			for row in range(top // CELL, -(-bottom // CELL))
			for column in range(left // CELL, -(-right // CELL))
		)


@dataclass(frozen=True, slots=True)
class Settled(Generic[FrameT]):
	"""The last look, how the screen ended up, and how long after the action that was."""

	look: Look[FrameT]
	outcome: Outcome
	elapsed_ms: float


def cells_of(image: bytes) -> bytes:
	"""The grey thumbnail of an encoded screenshot, one byte per CELL x CELL pixels."""
	pil = importlib.import_module("PIL.Image")
	with pil.open(io.BytesIO(image)) as decoded:
		size = (-(-decoded.width // CELL), -(-decoded.height // CELL))
		# A JPEG decodes straight to 1/8 scale; other formats decode in full and are averaged down.
		decoded.draft("L", size)
		return decoded.convert("L").resize(size, pil.Resampling.BOX).tobytes()


async def settle(
	look: Callable[[], Awaitable[Look[FrameT]]],
	before: Look[FrameT],
	clock: Clock = MONOTONIC,
	cap_ms: int = SETTLE_CAP_MS,
) -> Settled[FrameT]:
	"""Look at the screen after an action until its change holds still, or until the cap."""
	started = clock.now()
	cap = started + cap_ms / 1000
	await clock.sleep(FIRST_LOOK_MS / 1000)
	looked_at = clock.now()
	latest = await look()
	# A look slower than the interval starts the next one late, and that one must still start within the cap.
	while (next_look := max(looked_at + LOOK_INTERVAL_MS / 1000, clock.now())) <= cap:
		await clock.sleep(next_look - clock.now())
		looked_at = clock.now()
		previous, latest = latest, await look()
		moving = _changed(previous.cells, latest.cells)
		if len(moving) <= STILL_CELLS and _changed(before.cells, latest.cells) - moving:
			return Settled(latest, "settled", (clock.now() - started) * 1000)
	outcome: Outcome = "changing" if _changed(before.cells, latest.cells) else "unchanged"
	return Settled(latest, outcome, (clock.now() - started) * 1000)


async def steady(
	look: Callable[[], Awaitable[Look[FrameT]]], clock: Clock = MONOTONIC, cap_ms: int = SETTLE_CAP_MS
) -> Look[FrameT]:
	"""Look until two looks LOOK_INTERVAL_MS apart differ in at most STILL_CELLS cells, or until the cap; the last."""
	cap = clock.now() + cap_ms / 1000
	latest = await look()
	while clock.now() + LOOK_INTERVAL_MS / 1000 <= cap:
		await clock.sleep(LOOK_INTERVAL_MS / 1000)
		previous, latest = latest, await look()
		if len(_changed(previous.cells, latest.cells)) <= STILL_CELLS:
			break
	return latest


def changed_share(before: bytes, after: bytes, area: Area | None = None) -> float:
	"""The share of cells whose brightness moved by more than CELL_NOISE from one look to another: of an area's cells,
	else of the whole screen's (also when the looks are not of a screenshot the area's size)."""
	moved = _changed(before, after)
	inside = None if area is None else area.cells(len(after))
	if not inside:
		return min(1.0, len(moved) / max(1, len(after)))
	return len(moved & inside) / len(inside)


def _changed(a: bytes, b: bytes) -> set[int]:
	"""The cells whose brightness moved by more than CELL_NOISE; all of them when the screen was resized."""
	if len(a) != len(b):
		return set(range(max(len(a), len(b))))
	if a == b:
		return set()
	return {cell for cell, (x, y) in enumerate(zip(a, b, strict=True)) if abs(x - y) > CELL_NOISE}

"""Drag a list's rows into an order, one row at a time, reading the list again after every drop.

A table or outline puts a dropped row in the gap nearest the pointer: a little inside the top of a row puts it
above that row, a little inside the bottom of the last row puts it at the end. Each move is planned from the order
the list shows at that moment, so a drop that lands elsewhere is put right by the next one, and a drag that changes
nothing is tried once more, slower, before the step fails.
"""

from __future__ import annotations

import asyncio  # noqa: ANYIO_OK - the daemon runs on asyncio and stays dependency-free aside from cua
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final, Protocol

from . import ax_tree, input_actions, screen_settle
from .ax_api import Api, AxCallError
from .ax_session import AxSession, element_target
from .ax_tree import ElementError

MAX_ROWS: Final = 200
# A drop goes this share of a row's height inside the top of the row below the gap, or inside the last row's bottom:
# the part of a row every list reads as "between these rows", whether it splits rows by halves or by quarters.
DROP_INSET: Final = 0.125
# After a drop the list is read this often until its order changes, then until two reads agree.
READ_EVERY_S: Final = 0.04
CHANGE_WAIT_S: Final = 1.0
STILL_WAIT_S: Final = 0.5
FRONT_WAIT_S: Final = 1.0
_LIST_ATTRIBUTES: Final = ("AXRows", "AXVisibleRows", "AXChildren")

Span = tuple[float, float]


class OrderMissed(RuntimeError):
	"""The list did not reach the order; the message says what it shows."""


class Hands(Protocol):
	"""What a reorder runs against: the host's accessibility, the app it reads, the input device, and time."""

	@property
	def session(self) -> AxSession: ...

	@property
	def app(self) -> str | None: ...

	@property
	def device(self) -> input_actions.Device: ...

	@property
	def clock(self) -> screen_settle.Clock: ...


@dataclass(frozen=True, slots=True)
class ReorderRequest:
	"""A list, by id from the latest tree or by name and role, and the names of its rows from top to bottom."""

	target: str | ax_tree.Selector
	order: tuple[str, ...]

	@classmethod
	def parse(cls, params: Mapping[str, Any]) -> ReorderRequest:
		order = params.get("order")
		names = order if isinstance(order, list) else []
		if not 1 <= len(names) <= MAX_ROWS or not all(isinstance(name, str) and name.strip() for name in names):
			raise ValueError(f"order must list 1 to {MAX_ROWS} row names, top to bottom.")
		return cls(element_target(params), tuple(" ".join(name.split()) for name in names))


@dataclass(frozen=True, slots=True)
class _Rows:
	"""A list's rows as read now, top to bottom, the indexes of those on screen, and the x range the list shows in."""

	nodes: tuple[ax_tree.Node, ...]
	shown: frozenset[int]
	span: Span | None

	@property
	def names(self) -> tuple[str, ...]:
		return tuple(node.name for node in self.nodes)

	@property
	def layout(self) -> tuple[tuple[str, ax_tree.Frame | None], ...]:
		return tuple((node.name, node.frame) for node in self.nodes)

	def points(self, index: int, gap: int) -> tuple[input_actions.Point, input_actions.Point]:
		"""Where to press on row index, and where to release it so the list puts it in gap (len(nodes): the end)."""
		mover = self._frame(index)
		x = self._x(mover)
		grab = (x, round(mover[1] + mover[3] / 2))
		if gap < len(self.nodes):
			_, top, _, height = self._frame(gap)
			return grab, (x, round(top + height * DROP_INSET))
		_, top, _, height = self._frame(len(self.nodes) - 1)
		return grab, (x, round(top + height * (1 - DROP_INSET)))

	def _frame(self, index: int) -> ax_tree.Frame:
		node = self.nodes[index]
		if node.frame is None or index not in self.shown:
			raise ElementError(f"{ax_tree.label(node)} is not on screen; scroll the list until it shows, then reorder.")
		return node.frame

	def _x(self, frame: ax_tree.Frame) -> int:
		left, right = frame[0], frame[0] + frame[2]
		if self.span is not None:
			left, right = max(left, self.span[0]), min(right, self.span[1])
		return round((left + right) / 2)


async def reorder(hands: Hands, request: ReorderRequest) -> str:
	"""Drag the list's rows into the requested order; say how many drags it took and what the list reads."""
	api = hands.session.api
	container, span = await asyncio.to_thread(_list_of, hands.session, request.target, hands.app)
	shown = ax_tree.label(container)
	rows = await asyncio.to_thread(_read, api, container.element, span)
	wanted = _wanted(rows.names, request.order, shown)
	if rows.names == wanted:
		return f"{shown} already reads {', '.join(wanted)}."
	note = await _to_front(hands)
	pace, drags, misses = input_actions.BRISK, 0, 0
	while (move := plan_move(rows.names, wanted)) is not None:
		if drags >= 2 * len(wanted):
			raise OrderMissed(f"{shown} still reads {', '.join(rows.names)} after {drags} drags.")
		start, end = rows.points(*move)
		await input_actions.drag(hands.device, input_actions.Drag(start, end, pace))
		drags += 1
		dropped = await _after_drop(hands, container.element, rows)
		if dropped is None:
			misses += 1
			if misses == 2:
				moved = ax_tree.quote(rows.names[move[0]])
				raise OrderMissed(f"Dragging {moved} changed nothing in {shown}, twice; it reads {', '.join(rows.names)}.")
			pace = input_actions.CAREFUL
			continue
		rows, misses = dropped, 0
	return f"Reordered {shown} in {drags} drag{'' if drags == 1 else 's'}; it reads {', '.join(wanted)}.{note}"


def plan_move(names: Sequence[str], wanted: Sequence[str]) -> tuple[int, int] | None:
	"""The next drag toward wanted: (row to move, gap to drop it in, counted before it moves), or None when in order.

	The rows of a longest run already in wanted order stay; the first other row in wanted order goes right below the
	row it follows in wanted, or to the top. Every move lengthens that run by one, so n rows take n minus its length.
	"""
	if tuple(names) == tuple(wanted):
		return None
	rank = {name: position for position, name in enumerate(wanted)}
	staying = _longest_rising([rank[name] for name in names])
	position, name = next((position, name) for position, name in enumerate(wanted) if names.index(name) not in staying)
	gap = 0 if position == 0 else names.index(wanted[position - 1]) + 1
	return names.index(name), gap


def _longest_rising(ranks: Sequence[int]) -> set[int]:
	"""The indexes of one longest run of ranks rising from left to right, not necessarily next to each other."""
	length = [1] * len(ranks)
	before = [-1] * len(ranks)
	for index, rank in enumerate(ranks):
		for earlier in range(index):
			if ranks[earlier] < rank and length[earlier] + 1 > length[index]:
				length[index], before[index] = length[earlier] + 1, earlier
	kept: set[int] = set()
	index = max(range(len(ranks)), key=length.__getitem__)
	while index >= 0:
		kept.add(index)
		index = before[index]
	return kept


def _wanted(names: tuple[str, ...], order: Sequence[str], shown: str) -> tuple[str, ...]:
	"""The whole order to reach: the requested rows in that order, then the other rows as they are now."""
	if len(set(names)) < len(names):
		raise ElementError(f"Rows of {shown} share a name, so they cannot be told apart by name; drag them with cua_drag.")
	picked = [_row_named(names, name, shown) for name in order]
	if len(set(picked)) < len(picked):
		raise ElementError(f"The order names a row of {shown} more than once: {', '.join(order)}.")
	return (*picked, *(name for name in names if name not in picked))


def _row_named(names: Sequence[str], name: str, shown: str) -> str:
	"""The row a requested name means: the one with that name, else with that first cell, else the one containing it."""
	wanted = name.casefold()
	for matches in (
		[row for row in names if row.casefold() == wanted],
		[row for row in names if row.split(" | ")[0].casefold() == wanted],
		[row for row in names if wanted in row.casefold()],
	):
		if len(matches) == 1:
			return matches[0]
	rows = ", ".join(ax_tree.quote(row) for row in names[:20])
	raise ElementError(f"No single row of {shown} is named {ax_tree.quote(name)}; its rows are {rows}.")


def _list_of(session: AxSession, target: str | ax_tree.Selector, app: str | None) -> tuple[ax_tree.Node, Span | None]:
	"""The list a reorder names (the element, or the list a named row sits in) and the x range it shows in."""
	node = session.resolve(target, app)
	api = session.api
	with api.pool():
		if node.role in ax_tree.ROW_ROLES and (parent := api.read(node.element, ("AXParent",)).get("AXParent")):
			node = ax_tree.describe(api, parent)
		if node.role not in ax_tree.LIST_ROLES:
			raise ElementError(f"{ax_tree.label(node)} is not a table, outline or list; use the list's id from cua_ui_tree.")
		return node, _span(api, node.element)


def _span(api: Api, element: Any) -> Span | None:
	"""The x range a list shows in: its scroll area's, which a wide table overflows; None outside a scroll area."""
	parent = api.read(element, ("AXParent",)).get("AXParent")
	if parent is None:
		return None
	values = api.read(parent, ("AXRole", "AXPosition", "AXSize"))
	position, size = values.get("AXPosition"), values.get("AXSize")
	if values.get("AXRole") != "AXScrollArea" or position is None or size is None:
		return None
	return position[0], position[0] + size[0]


def _read(api: Api, container: Any, span: Span | None) -> _Rows:
	"""The list's rows top to bottom, named and placed as cua_ui_tree lists them."""
	with api.pool():
		values = api.read(container, _LIST_ATTRIBUTES)
		rows = values.get("AXRows")
		if rows is None:
			children = (ax_tree.describe(api, child) for child in values.get("AXChildren", []))
			nodes = tuple(node for node in children if node.role in ax_tree.ROW_ROLES)
		else:
			nodes = tuple(ax_tree.describe(api, row) for row in rows[: MAX_ROWS + 1])
		if len(nodes) > MAX_ROWS:
			raise ElementError(f"The list has more than {MAX_ROWS} rows; drag its rows with cua_drag.")
		visible = values.get("AXVisibleRows")
		on_screen = None if visible is None else set(visible)
		shown = frozenset(index for index, node in enumerate(nodes) if on_screen is None or node.element in on_screen)
	return _Rows(nodes, shown, span)


async def _after_drop(hands: Hands, container: Any, before: _Rows) -> _Rows | None:
	"""The rows once a drop has changed their order and they hold still, or None when the order did not change."""
	clock, api = hands.clock, hands.session.api
	deadline = clock.now() + CHANGE_WAIT_S
	latest: _Rows | None = None
	while latest is None or latest.names == before.names:
		if clock.now() >= deadline:
			return None
		await clock.sleep(READ_EVERY_S)
		latest = await _poll(api, container, before.span)
	still_until = clock.now() + STILL_WAIT_S
	while clock.now() < still_until:
		await clock.sleep(READ_EVERY_S)
		again = await _poll(api, container, before.span)
		if again is not None and again.layout == latest.layout:
			return again
		latest = again or latest
	return latest


async def _poll(api: Api, container: Any, span: Span | None) -> _Rows | None:
	"""The rows now, or None while the list is being rebuilt and a row it named is gone before it could be read."""
	try:
		return await asyncio.to_thread(_read, api, container, span)
	except AxCallError:
		return None


async def _to_front(hands: Hands) -> str:
	"""Bring the list's app to the front unless it is there, so the first press drags instead of activating it.

	Answers a note for the step's detail when the app could not be brought to the front; the drags still run.
	"""
	api, clock = hands.session.api, hands.clock
	application, front = await asyncio.to_thread(_front_state, api, hands.app)
	if front:
		return ""
	try:
		await asyncio.to_thread(_bring_front, api, application)
	except AxCallError as error:
		return f" Its app could not be brought to the front first ({error})."
	deadline = clock.now() + FRONT_WAIT_S
	while not (await asyncio.to_thread(_front_state, api, hands.app))[1] and clock.now() < deadline:
		await clock.sleep(READ_EVERY_S)
	return ""


def _front_state(api: Api, app: str | None) -> tuple[Any, bool]:
	with api.pool():
		application = api.application(api.scope(app).pid)
		return application, api.read(application, ("AXFrontmost",)).get("AXFrontmost") is True


def _bring_front(api: Api, application: Any) -> None:
	with api.pool():
		api.set(application, "AXFrontmost", True)

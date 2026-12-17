"""Which of a window's elements a snapshot reads: breadth first from the window, within a budget, the focus first.

Each element's attributes come in one batched message, within a node, depth, per-container and time budget, so a
huge list or a slow app cannot stall a snapshot. The walk heads for the keyboard focus first, and in the list that
holds it reads the rows on screen before the rest, so a crowded window still shows the rows a model works on; a
row's name comes from its cells either way. A table names every row, also those scrolled away; only the rows on
screen are read.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from typing import Any, Final

from . import ax_tree
from .ax_api import AxCallError

# In the focused list, elements this many levels down (its rows) are read before the rest of the window.
LEAD_DEPTH: Final = 1
# The focus is placed under the window through its parents, at most this many levels up.
FOCUS_DEPTH: Final = 40
# A listed group or web area with nothing in it may still be filling in, as a web view in a window that was not active.
HOLLOW_ROLES: Final = frozenset({"AXGroup", "AXWebArea", "AXScrollArea"})
_ROW_ATTRIBUTES: Final = ("AXRows", "AXVisibleRows")


@dataclass(frozen=True, slots=True)
class Limits:
	"""How much of a window one walk reads."""

	nodes: int = 250
	depth: int = 40
	children: int = 60
	seconds: float = 3.0


@dataclass(frozen=True, slots=True)
class Walk:
	"""The listed elements in tree order, how many elements were read, what the walk left out, and how many listed
	groups or web areas had nothing in them."""

	nodes: tuple[ax_tree.Node, ...]
	visited: int
	notes: tuple[str, ...]
	hollow: int = 0


@dataclass(frozen=True, slots=True)
class _Pending:
	"""An element to read, where it sits, and down to which depth the focused list it is in is read first."""

	element: Any
	path: tuple[int, ...]
	lead_to: int = 0


def walk(
	reader: ax_tree.Reader, roots: Sequence[Any], limits: Limits, now: Callable[[], float], focus: Any = None
) -> Walk:
	"""Read the elements under roots within limits, the way to the focus first, and list those worth a line."""
	deadline = now() + limits.seconds
	toward = _above(reader, focus, roots)
	lead: deque[_Pending] = deque()
	queue = deque(_Pending(root, (index,)) for index, root in enumerate(roots))
	nodes: list[ax_tree.Node] = []
	row_texts: dict[tuple[int, ...], frozenset[str]] = {}
	visited = unreadable = trimmed = hollow = 0
	notes: list[str] = []
	while lead or queue:
		if visited >= limits.nodes or now() >= deadline:
			reason = f"{limits.nodes}-element" if visited >= limits.nodes else f"{limits.seconds:g} s"
			notes.append(f"stopped at the {reason} limit with {len(lead) + len(queue)} or more elements unread")
			break
		pending = (lead or queue).popleft()
		visited += 1
		try:
			values = reader.read(pending.element)
		except AxCallError:
			unreadable += 1
			continue
		focused = focus is not None and pending.element == focus
		node = ax_tree.to_node(reader, pending.element, values, pending.path, focused=focused)
		if node.role in ax_tree.ROW_ROLES:
			node = replace(node, index=node.index or pending.path[-1] + 1)
			row_texts[node.path] = frozenset(node.name.split(" | "))
		listed = ax_tree.listed(node) and not _repeats_row(node, row_texts)
		if listed:
			nodes.append(node)
		if len(pending.path) >= limits.depth:
			continue
		children = _children(reader, node, values)
		if listed and not children and node.role in HOLLOW_ROLES:
			hollow += 1
		trimmed += max(0, len(children) - limits.children)
		heads_list = node.role in ax_tree.LIST_ROLES and pending.element in toward
		lead_to = pending.lead_to or (len(pending.path) + LEAD_DEPTH if heads_list else 0)
		for index, child in enumerate(children[: limits.children]):
			path = (*pending.path, index)
			first = len(path) <= lead_to or child in toward
			(lead if first else queue).append(_Pending(child, path, lead_to))
	if trimmed:
		notes.append(f"skipped {trimmed} children past the first {limits.children} of long containers")
	if unreadable:
		notes.append(f"{unreadable} elements could not be read")
	nodes.sort(key=lambda node: node.path)
	return Walk(tuple(nodes), visited, tuple(notes), hollow)


def _above(reader: ax_tree.Reader, focus: Any, roots: Sequence[Any]) -> frozenset[Any]:
	"""The focus and the elements above it up to a root, or nothing when it is not under one."""
	if focus is None:
		return frozenset()
	chain = [focus]
	for _ in range(FOCUS_DEPTH):
		if chain[-1] in roots:
			return frozenset(chain)
		try:
			parent = reader.read(chain[-1], ("AXParent",)).get("AXParent")
		except AxCallError:
			return frozenset()
		if parent is None:
			return frozenset()
		chain.append(parent)
	return frozenset()


def _children(reader: ax_tree.Reader, node: ax_tree.Node, values: dict[str, Any]) -> list[Any]:
	"""An element's children to read; a list's rows on screen come first and its rows scrolled away are left out."""
	children = list(values.get("AXChildren", []))
	if node.role not in ax_tree.LIST_ROLES:
		return children
	try:
		rows = reader.read(node.element, _ROW_ATTRIBUTES)
	except AxCallError:
		return children
	shown = list(rows.get("AXVisibleRows", []))
	if not shown:
		return children
	on_screen = set(shown)
	away = set(rows.get("AXRows", [])) - on_screen
	return [*shown, *(child for child in children if child not in on_screen and child not in away)]


def _repeats_row(node: ax_tree.Node, row_texts: dict[tuple[int, ...], frozenset[str]]) -> bool:
	"""Whether a text only repeats the name of a row it sits in."""
	return node.role in ax_tree.TEXT_ROLES and any(
		node.name in row_texts.get(node.path[:cut], frozenset()) for cut in range(1, len(node.path))
	)

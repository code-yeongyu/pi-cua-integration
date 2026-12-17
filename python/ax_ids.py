"""Element ids across reads: which id a listed element gets, and which element of a later read an id names.

An element keeps its id from one read to the next: found again as itself, or, once its app rebuilt it, as the
element that took its place, in the same app and window with the same identity. Only an element seen for the first
time gets a new id. So a sheet that hides the window for a while, a save that rebuilds its views or a list put in a
new order leaves the ids a model already holds naming what they named.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Final

from . import ax_tree
from .ax_api import Scope

# The ids of the elements most recently listed this many times are kept, so a window a sheet hid keeps its ids.
KEPT: Final = 4000

Identity = tuple[Any, ...]


@dataclass(frozen=True, slots=True)
class Listed:
	"""What an id was last listed as: its element, the identity an element rebuilt in its place has, and the role and
	name it must still have to be acted on."""

	element: Any
	identity: Identity
	role: str
	name: str


class Ids:
	"""The ids given so far, least recently listed first, and the ones the latest read listed."""

	def __init__(self) -> None:
		self._known: dict[str, Listed] = {}
		self._next = 1
		self.latest: frozenset[str] = frozenset()

	def get(self, element_id: str) -> Listed | None:
		return self._known.get(element_id)

	def publish(self, scope: Scope, nodes: Sequence[ax_tree.Node]) -> dict[str, ax_tree.Node]:
		"""Give each element of a read its id, which the latest tree then lists: the id it had, else the id of the
		element it was rebuilt from, else a new one. An element found as itself keeps its id before any rebuilt one
		claims it, and an id never passes to an element its own element is still listed beside."""
		nodes = unique(nodes)
		keys = identities(scope, nodes)
		by_element = {listed.element: element_id for element_id, listed in self._known.items()}
		by_identity = {listed.identity: element_id for element_id, listed in self._known.items()}
		ids = [by_element.get(node.element) for node in nodes]
		taken = {element_id for element_id in ids if element_id is not None}
		for index, key in enumerate(keys):
			rebuilt = by_identity.get(key)
			if ids[index] is None and rebuilt is not None and rebuilt not in taken:
				ids[index] = rebuilt
				taken.add(rebuilt)
		published: dict[str, ax_tree.Node] = {}
		for node, key, element_id in zip(nodes, keys, ids, strict=True):
			if element_id is None:
				element_id = f"e{self._next}"
				self._next += 1
			self._known.pop(element_id, None)
			self._known[element_id] = Listed(node.element, key, node.role, node.name)
			published[element_id] = node
		for element_id in list(self._known)[: max(0, len(self._known) - KEPT)]:
			del self._known[element_id]
		self.latest = frozenset(published)
		return published


def locate(listed: Listed, scope: Scope, nodes: Sequence[ax_tree.Node], *, itself: bool = False) -> ax_tree.Node | None:
	"""The element of a read that an id names: the one it was listed as; unless itself, else the one rebuilt in its
	place. A read's identities differ from each other, so at most one element has the identity an id was listed with."""
	nodes = unique(nodes)
	same = next((node for node in nodes if node.element == listed.element), None)
	if same is not None or itself:
		return same
	keys = identities(scope, nodes)
	return next((node for node, key in zip(nodes, keys, strict=True) if key == listed.identity), None)


def identities(scope: Scope, nodes: Sequence[ax_tree.Node]) -> list[Identity]:
	"""Who each element of a read is when its app rebuilds it, within its app and window: its role and the id its app
	gave it, when no other element of the read has that id; else its role, its own title or description, and its
	place under the window. A row or a text has no title of its own, so a list's first row keeps its id when the list
	is put in a new order, and a check of it reads the row now first."""
	shared = {identifier for identifier, count in Counter(node.identifier for node in nodes).items() if count > 1}
	return [
		(scope.pid, scope.roots[node.path[0]], node.role, node.identifier)
		if node.identifier and node.identifier not in shared
		else (scope.pid, scope.roots[node.path[0]], node.role, node.title, node.path[1:])
		for node in nodes
	]


def unique(nodes: Sequence[ax_tree.Node]) -> list[ax_tree.Node]:
	"""The nodes with each element once, where it is first listed."""
	first: dict[Any, ax_tree.Node] = {}
	for node in nodes:
		first.setdefault(node.element, node)
	return list(first.values())

"""Stable element ids, revisions and the text of the host's accessibility trees.

cua_ui_tree lists elements as [eN] lines. Elements compare equal across reads, so an id keeps naming the same
element from one snapshot to the next: a later snapshot can answer with only the lines that changed, and an
action can check that an element still has the role and name it was listed with before acting on it.
"""

from __future__ import annotations

import re
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Final

from . import ax_tree, ax_walk
from .ax_api import Api, AxCallError, Scope
from .ax_tree import ElementError
from .screen_geometry import Geometry

HISTORY: Final = 8
MAX_NODES: Final = 2000
# A read of fewer elements than this, or with an empty group, looks unfinished right after its app came to the front.
SPARSE_NODES: Final = 10
SPARSE_SETTLE_S: Final = 0.25


@dataclass(frozen=True, slots=True)
class TreeRequest:
	"""A cua_ui_tree call: whose window, which lines, and how much of it to read. Without app, named_in (a task's
	prompt) picks the one app with a window that it names; else the frontmost app's window is read."""

	app: str | None
	query: str | None
	since: int | None
	limits: ax_walk.Limits
	named_in: str | None

	@classmethod
	def parse(cls, params: Mapping[str, Any]) -> TreeRequest:
		since, max_nodes = params.get("since"), params.get("max_nodes")
		if max_nodes is not None and not 1 <= int(max_nodes) <= MAX_NODES:
			raise ValueError(f"max_nodes must be between 1 and {MAX_NODES}, got {max_nodes}.")
		return cls(
			app=text_param(params.get("app")),
			query=text_param(params.get("query")),
			since=None if since is None else int(since),
			limits=ax_walk.Limits() if max_nodes is None else ax_walk.Limits(nodes=int(max_nodes)),
			named_in=text_param(params.get("named_in")),
		)


@dataclass(frozen=True, slots=True)
class Snapshot:
	"""One read of a window: where it came from, its listed elements and their lines by id, what was left out."""

	scope: Scope
	nodes: dict[str, ax_tree.Node]
	lines: dict[str, str]
	notes: tuple[str, ...]
	placed: bool
	hollow: int = 0

	@property
	def sparse(self) -> bool:
		"""Whether the read looks unfinished: few elements, or a listed group or web area with nothing in it."""
		return len(self.nodes) < SPARSE_NODES or self.hollow > 0


@dataclass(frozen=True, slots=True)
class _Listed:
	"""What an id was listed as: its element, and the role and name it must still have to be acted on."""

	element: Any
	role: str
	name: str


class AxSession:
	"""The host's accessibility state across calls: element ids, recent revisions, and the app last read."""

	def __init__(self, load: Callable[[], Api], now: Callable[[], float] = time.monotonic) -> None:
		self._load = load
		self._now = now
		self._api: Api | None = None
		self._ids: dict[Any, str] = {}
		self._listed: dict[str, _Listed] = {}
		self._history: dict[int, dict[str, str]] = {}
		self._revision = 0
		self._next_id = 1
		self.app: str | None = None

	@property
	def api(self) -> Api:
		if self._api is None:
			self._api = self._load()
		return self._api

	@property
	def revision(self) -> int | None:
		"""The latest revision a model was shown, or None before the first tree."""
		return self._revision or None

	@property
	def latest(self) -> dict[str, str] | None:
		return self._history.get(self._revision)

	def tree(self, request: TreeRequest, snapshot: Snapshot) -> dict[str, Any]:
		"""Answer cua_ui_tree with a read of its window; later actions and batch steps read the same app's window."""
		self.app = request.app
		return self.answer(snapshot, since=request.since, query=request.query)

	def read(self, app: str | None, geometry: Geometry | None, limits: ax_walk.Limits = ax_walk.Limits()) -> Snapshot:
		"""Read the app's window now (the frontmost app's when None) and give its elements ids."""
		api = self.api
		with api.pool():
			scope = api.scope(app)
			walk = ax_walk.walk(api, scope.roots, limits, self._now, scope.focus)
		nodes = self._publish(walk.nodes)
		place = _placer(geometry)
		lines = {element_id: ax_tree.line(node, element_id, place) for element_id, node in nodes.items()}
		return Snapshot(scope, nodes, lines, walk.notes, geometry is not None, walk.hollow)

	def answer(self, snapshot: Snapshot, *, since: int | None, query: str | None = None) -> dict[str, Any]:
		"""Make a snapshot the latest revision, and describe it: every line, or the lines changed since a revision."""
		base = None if since is None else self._history.get(since)
		revision = self._remember(snapshot.lines)
		nodes, lines, scope = snapshot.nodes, snapshot.lines, snapshot.scope

		def wanted(element_id: str) -> bool:
			return query is None or ax_tree.mentions(nodes[element_id], query)

		where = f"{scope.kind} {ax_tree.quote(scope.window)}" if scope.window else scope.kind
		head = f"{where} of {scope.app} (pid {scope.pid}), revision {revision}: {len(lines)} elements"
		if query is not None:
			head += f", {sum(map(wanted, lines))} matching {ax_tree.quote(query)}"
		if base is None:
			body = [line for element_id, line in lines.items() if wanted(element_id)]
			if since is not None:
				head += f"; revision {since} is no longer kept, so all of them follow"
		else:
			body, counts = _changes(base, lines, wanted, query)
			head += f"; {counts} since revision {since}"
		notes = []
		if snapshot.notes:
			notes.append(f"Not every element was read: {'; '.join(snapshot.notes)}. Pass maxNodes (up to {MAX_NODES}).")
		if not snapshot.placed:
			notes.append("Coordinates are missing: no screenshot of the host could be taken.")
		return {"text": "\n".join([f"{head}.", *notes, *body]), "revision": revision}

	def resolve(self, target: str | ax_tree.Selector, app: str | None) -> ax_tree.Node:
		"""The element an action means, read now: a listed id that still has its role and name, or the one match."""
		api = self.api
		with api.pool():
			match target:
				case str() as element_id:
					return self._listed_node(api, element_id)
				case ax_tree.Selector() as selector:
					return self._only_match(api, selector, app)

	def find(self, selector: ax_tree.Selector, app: str | None, element_id: str | None = None) -> list[ax_tree.Node]:
		"""The elements of the app's window (the frontmost app's when None) that a selector matches, read now; with an
		id, only the element the latest tree listed as it."""
		listed = None if element_id is None else self._listed.get(element_id)
		if element_id is not None and listed is None:
			raise ElementError(f"{element_id} is not in the latest cua_ui_tree; call cua_ui_tree again.")
		api = self.api
		with api.pool():
			found = self._find(api, selector, app)
		return found if listed is None else [node for node in found if node.element == listed.element]

	def peek(self, app: str | None) -> Scope:
		"""Which window of the app (the frontmost app's when None) has the focus now, without reading its elements."""
		api = self.api
		with api.pool():
			return api.scope(app)

	def named_app(self, text: str) -> str | None:
		"""The one app with a window whose name the text has as a word of its own, case and all, as BenchLab in
		"BenchLab is open"; None when it names none or several."""
		api = self.api
		with api.pool():
			apps = api.apps()
		named = [app for app in apps if app and re.search(rf"(?<![^\W_]){re.escape(app)}(?![^\W_])", text)]
		return named[0] if len(named) == 1 else None

	def _find(self, api: Api, selector: ax_tree.Selector, app: str | None) -> list[ax_tree.Node]:
		scope = api.scope(app)
		walk = ax_walk.walk(api, scope.roots, ax_walk.Limits(), self._now, scope.focus)
		return [node for node in walk.nodes if selector.matches(node)]

	def _publish(self, nodes: tuple[ax_tree.Node, ...]) -> dict[str, ax_tree.Node]:
		"""Give each listed element its id: the one it had last time, else a new one; ids are never reused."""
		ids: dict[Any, str] = {}
		listed: dict[str, ax_tree.Node] = {}
		for node in nodes:
			if node.element in ids:
				continue
			element_id = self._ids.get(node.element)
			if element_id is None:
				element_id = f"e{self._next_id}"
				self._next_id += 1
			ids[node.element] = element_id
			listed[element_id] = node
		self._ids = ids
		self._listed = {element_id: _Listed(node.element, node.role, node.name) for element_id, node in listed.items()}
		return listed

	def _remember(self, lines: dict[str, str]) -> int:
		"""The revision of these lines: the current one when nothing changed, else a new one."""
		if self._history.get(self._revision) != lines:
			self._revision += 1
			self._history[self._revision] = lines
			self._history.pop(self._revision - HISTORY, None)
		return self._revision

	def _listed_node(self, api: Api, element_id: str) -> ax_tree.Node:
		listed = self._listed.get(element_id)
		if listed is None:
			raise ElementError(f"{element_id} is not in the latest cua_ui_tree; call cua_ui_tree again.")
		was = f"{listed.role} {ax_tree.quote(listed.name)}" if listed.name else listed.role
		try:
			node = ax_tree.describe(api, listed.element)
		except AxCallError as error:
			raise ElementError(f"{element_id} ({was}) cannot be read any more ({error}); call cua_ui_tree again.") from error
		if (node.role, node.name) != (listed.role, listed.name):
			raise ElementError(f"{element_id} was {was} but is now {ax_tree.label(node)}; call cua_ui_tree again.")
		return node

	def _only_match(self, api: Api, selector: ax_tree.Selector, app: str | None) -> ax_tree.Node:
		"""The one element a selector means; an exact name match wins over names that only contain it."""
		found = self._find(api, selector, app)
		exact = [node for node in found if selector.name is not None and ax_tree.fold(node.name) == ax_tree.fold(selector.name)]
		chosen = exact if len(exact) == 1 else found
		if len(chosen) == 1:
			return chosen[0]
		if not chosen:
			raise ElementError(f"No element matches {selector.describe()}.")
		shown = ", ".join(ax_tree.label(node) for node in chosen[:5])
		raise ElementError(f"{len(chosen)} elements match {selector.describe()} ({shown}); name one exactly or use its id.")


def text_param(value: Any) -> str | None:
	return value if isinstance(value, str) and value.strip() else None


def element_target(params: Mapping[str, Any]) -> str | ax_tree.Selector:
	"""The element a step names: an id from the latest tree, or a name and/or role resolved when the step runs."""
	element_id = text_param(params.get("id"))
	selector = ax_tree.Selector(name=text_param(params.get("name")), role=text_param(params.get("role")))
	if (element_id is None) == (selector == ax_tree.Selector()):
		raise ValueError("Name the element either by id or by name and/or role.")
	return element_id or selector


def _changes(
	base: dict[str, str], lines: dict[str, str], wanted: Callable[[str], bool], query: str | None
) -> tuple[list[str], str]:
	"""Lines new (+) or changed (~) since base in tree order, then lines gone (-); and how many of each."""
	new = [element_id for element_id in lines if element_id not in base]
	changed = [element_id for element_id in lines if element_id in base and base[element_id] != lines[element_id]]
	gone = [element_id for element_id in base if element_id not in lines]
	marks = {**dict.fromkeys(new, "+"), **dict.fromkeys(changed, "~")}
	body = [f"{marks[element_id]} {line}" for element_id, line in lines.items() if element_id in marks and wanted(element_id)]
	body += [f"- {base[element_id]}" for element_id in gone if query is None or query.casefold() in base[element_id].casefold()]
	counts = f"{len(changed)} changed, {len(new)} new, {len(gone)} gone" if marks or gone else "no change"
	return body, counts


def _placer(geometry: Geometry | None) -> Callable[[ax_tree.Frame | None], str]:
	"""Where an element shows in the latest screenshot: its centre pixel and its size in pixels."""

	def place(frame: ax_tree.Frame | None) -> str:
		if geometry is None:
			return ""
		centre = None if frame is None else geometry.to_image(frame[0] + frame[2] / 2, frame[1] + frame[3] / 2)
		if frame is None or centre is None:
			return "offscreen"
		width = max(1, round(frame[2] / geometry.scale_x))
		height = max(1, round(frame[3] / geometry.scale_y))
		return f"@{centre[0]},{centre[1]} {width}x{height}"

	return place

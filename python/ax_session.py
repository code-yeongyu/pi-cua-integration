"""Stable element ids, revisions and the text of the host's accessibility trees.

cua_ui_tree lists elements as [eN] lines. An id keeps naming the same element from one snapshot to the next, also
once its app rebuilt it or a sheet hid it for a while (see ax_ids): a later snapshot can answer with only the lines
that changed, and an action can check that an element still has the role and name it was listed with before acting
on it.
"""

from __future__ import annotations

import re
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, Final

from . import ax_ids, ax_tree, ax_walk
from .ax_api import Api, AxCallError, Frame, Scope
from .ax_tree import ElementError
from .screen_geometry import Geometry

HISTORY: Final = 8
MAX_NODES: Final = 2000
# A read of fewer elements than this, or with an empty group, looks unfinished right after its app came to the front.
SPARSE_NODES: Final = 10
SPARSE_SETTLE_S: Final = 0.25
WINDOW_CHROME: Final = frozenset({"AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton"})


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
	# The lines whose text was clipped, with that text whole: a query's matches show these.
	whole: dict[str, str] = field(default_factory=dict)

	@property
	def sparse(self) -> bool:
		"""Whether the read looks unfinished: few elements, or a listed group or web area with nothing in it."""
		return len(self.nodes) < SPARSE_NODES or self.hollow > 0


class AxSession:
	"""The host's accessibility state across calls: element ids, recent revisions, and the app last read."""

	def __init__(self, load: Callable[[], Api], now: Callable[[], float] = time.monotonic) -> None:
		self._load = load
		self._now = now
		self._api: Api | None = None
		self._ids = ax_ids.Ids()
		self._history: dict[int, dict[str, str]] = {}
		self._revision = 0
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

	@property
	def listed(self) -> frozenset[str]:
		"""Every id a kept revision lists: the elements a model was shown lately, also those a sheet hid since."""
		return frozenset(element_id for lines in self._history.values() for element_id in lines)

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
		nodes = self._ids.publish(scope, walk.nodes)
		place = _placer(geometry)
		lines = {element_id: ax_tree.line(node, element_id, place) for element_id, node in nodes.items()}
		whole = {
			element_id: full
			for element_id, node in nodes.items()
			if (full := ax_tree.line(node, element_id, place, ax_tree.FULL_TEXT_LIMIT)) != lines[element_id]
		}
		return Snapshot(scope, nodes, lines, walk.notes, geometry is not None, walk.hollow, whole)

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
			show = lines if query is None else {**lines, **snapshot.whole}
			body = [show[element_id] for element_id in lines if wanted(element_id)]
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
		if query is None and any(element_id in snapshot.whole for element_id in lines if wanted(element_id)):
			notes.append("A text ending in ... is longer: pass query with a word from it to read it whole.")
		return {"text": "\n".join([f"{head}.", *notes, *body]), "revision": revision, "sparse": snapshot.sparse}

	def resolve(self, target: str | ax_tree.Selector, app: str | None, action: str | None = None) -> ax_tree.Node:
		"""The element an action means, read now: the one an id names if it still has its role and name, or the one
		match (of several, the one that takes the action, as a field beside its label takes a value)."""
		api = self.api
		with api.pool():
			match target:
				case str() as element_id:
					return self._listed_node(api, element_id, app)
				case ax_tree.Selector() as selector:
					return self._only_match(api, selector, app, action)

	def find(
		self, selector: ax_tree.Selector, app: str | None, element_id: str | None = None, *, itself: bool = False
	) -> list[ax_tree.Node]:
		"""The elements of the app's window (the frontmost app's when None) that a selector matches, read now; with an
		id, only the element it names: the one it was listed as or, unless itself, the one rebuilt in its place."""
		listed = None if element_id is None else self._listed(element_id)
		api = self.api
		with api.pool():
			scope, nodes = self._walk(api, app)
		if listed is not None:
			found = ax_ids.locate(listed, scope, nodes, itself=itself)
			nodes = () if found is None else (found,)
		return [node for node in nodes if selector.matches(node)]

	def peek(self, app: str | None) -> Scope:
		"""Which window of the app (the frontmost app's when None) has the focus now, without reading its elements."""
		api = self.api
		with api.pool():
			return api.scope(app)

	def window_frame(self, app: str | None) -> Frame | None:
		"""Where the focused window of the app (the frontmost app's when None) is, in target points."""
		api = self.api
		with api.pool():
			values = api.read(api.scope(app).roots[-1], ("AXPosition", "AXSize"))
		position, size = values.get("AXPosition"), values.get("AXSize")
		return None if position is None or size is None else (*position, *size)

	def named_app(self, text: str) -> str | None:
		"""The one app with a window whose name the text has as a word of its own, case and all, as BenchLab in
		"BenchLab is open"; None when it names none or several."""
		api = self.api
		with api.pool():
			apps = api.apps()
		named = [app for app in apps if app and re.search(rf"(?<![^\W_]){re.escape(app)}(?![^\W_])", text)]
		return named[0] if len(named) == 1 else None

	def _walk(self, api: Api, app: str | None) -> tuple[Scope, tuple[ax_tree.Node, ...]]:
		scope = api.scope(app)
		return scope, ax_walk.walk(api, scope.roots, ax_walk.Limits(), self._now, scope.focus).nodes

	def _listed(self, element_id: str) -> ax_ids.Listed:
		listed = self._ids.get(element_id)
		if listed is None:
			raise ElementError(f"{element_id} is not in the latest accessibility tree; read the tree again.")
		return listed

	def _remember(self, lines: dict[str, str]) -> int:
		"""The revision of these lines: the current one when nothing changed, else a new one."""
		if self._history.get(self._revision) != lines:
			self._revision += 1
			self._history[self._revision] = lines
			self._history.pop(self._revision - HISTORY, None)
		return self._revision

	def _listed_node(self, api: Api, element_id: str, app: str | None) -> ax_tree.Node:
		"""While the latest tree lists an id, its element read as it is; once that cannot be read or another tree came
		since, the element of the window now that the id names (see ax_ids.locate)."""
		listed = self._listed(element_id)
		was = f"{listed.role} {ax_tree.quote(listed.name)}" if listed.name else listed.role
		unread: AxCallError | None = None
		node = None
		if element_id in self._ids.latest:
			try:
				node = ax_tree.describe(api, listed.element)
			except AxCallError as error:
				unread = error
		if node is None:
			node = ax_ids.locate(listed, *self._walk(api, app))
		if node is None and unread is not None:
			raise ElementError(f"{element_id} ({was}) cannot be read any more ({unread}); read the tree again.") from unread
		if node is None:
			raise ElementError(f"{element_id} is not in the latest accessibility tree; read the tree again.")
		if (node.role, node.name) != (listed.role, listed.name):
			raise ElementError(f"{element_id} was {was} but is now {ax_tree.label(node)}; read the tree again.")
		return node

	def _only_match(
		self, api: Api, selector: ax_tree.Selector, app: str | None, action: str | None = None
	) -> ax_tree.Node:
		"""The one element a selector means; an exact name match wins over names that only contain it."""
		name = selector.name
		# A window's own close, minimize and zoom buttons answer to a name only when it is theirs exactly: `press
		# button "Close"` means the app's Close, and pressing the window's close button by a loose match shuts the window.
		nodes = [
			node
			for node in self._walk(api, app)[1]
			if node.subrole not in WINDOW_CHROME or name is None or ax_tree.fold(node.name) == ax_tree.fold(name)
		]
		found = [node for node in nodes if selector.matches(node)]
		if not found and name is not None and ax_tree.fold(selector.role or "").removeprefix("ax") == "button":
			# What looks like a button on screen may be listed as another pressable role (a mail row as a checkbox).
			named = ax_tree.Selector(name=name, value=selector.value)
			found = [node for node in nodes if named.matches(node) and "press" in node.actions]
		exact = [node for node in found if selector.name is not None and ax_tree.fold(node.name) == ax_tree.fold(selector.name)]
		chosen = exact if len(exact) == 1 else found
		taking = [node for node in chosen if action in node.actions]
		if len(chosen) > 1 and len(taking) == 1:
			return taking[0]
		if len(chosen) == 1:
			return chosen[0]
		if not chosen:
			raise ElementError(f"No element matches {selector.describe()}.")
		shown = ", ".join(ax_tree.label(node) for node in chosen[:5])
		raise ElementError(f"{len(chosen)} elements match {selector.describe()} ({shown}); name one exactly or use its id.")


def text_param(value: Any) -> str | None:
	return value if isinstance(value, str) and value.strip() else None


def element_target(params: Mapping[str, Any]) -> str | ax_tree.Selector:
	"""The element a step names: an id from a tree, or a name and/or role resolved when the step runs."""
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

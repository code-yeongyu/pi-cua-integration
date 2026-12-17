#!/usr/bin/env python3
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "pillow",
#   "pyobjc-framework-ApplicationServices; sys_platform == 'darwin'",
#   "pyobjc-framework-ScreenCaptureKit; sys_platform == 'darwin'",
# ]
# ///
# ─── How to run ───
# With the interpreter that runs the pi-cua daemon (it needs pyobjc and the Accessibility permission):
#   ~/.omo/cua-venv/bin/python scripts/bench-ui-tree.py [--app Finder] [--max-nodes 250] [--iterations 33]
# It reads the accessibility tree and takes one screenshot; it never presses, types, moves the pointer or brings an
# app to the front (it reads as localhost.background does).
"""Time cua_ui_tree end to end through Daemon.handle_ui_tree, read-only."""

from __future__ import annotations

import argparse
import asyncio  # noqa: ANYIO_OK - drives the daemon's asyncio handlers
import importlib.util
import statistics
import time
from pathlib import Path
from types import ModuleType
from typing import Any

DAEMON_PATH = Path(__file__).resolve().parent.parent / "python" / "daemon.py"


def load_daemon() -> ModuleType:
	spec = importlib.util.spec_from_file_location("pi_cua_daemon", DAEMON_PATH)
	assert spec is not None and spec.loader is not None
	module = importlib.util.module_from_spec(spec)
	spec.loader.exec_module(module)
	return module


def summary(label: str, samples: list[float]) -> str:
	ordered = sorted(samples)
	p90 = ordered[min(len(ordered) - 1, int(len(ordered) * 0.9))]
	return f"{label}  median {statistics.median(ordered):7.2f}  p90 {p90:7.2f}  min {ordered[0]:7.2f}"


async def timed(daemon: Any, params: dict[str, Any]) -> tuple[dict[str, Any], float]:
	started = time.perf_counter()
	result = await daemon.handle_ui_tree(params)
	return result, (time.perf_counter() - started) * 1000


async def bench(app: str | None, max_nodes: int | None, iterations: int) -> None:
	module = load_daemon()

	class ReadOnlyDaemon(module.Daemon):
		async def _resolve_target(self, params: dict[str, Any]) -> Any:
			# Accessibility needs no cua target, and the screenshot comes from the in-process sources.
			return object()

	daemon = ReadOnlyDaemon()
	params: dict[str, Any] = {"target_kind": "localhost", "app": app, "max_nodes": max_nodes, "background": True}
	tree, cold_ms = await timed(daemon, params)
	full: list[float] = []
	unchanged: list[float] = []
	for _ in range(iterations):
		tree, elapsed = await timed(daemon, params)
		full.append(elapsed)
		_, elapsed = await timed(daemon, {**params, "since": tree["revision"]})
		unchanged.append(elapsed)
	lines = tree["text"].split("\n")
	print(lines[0])
	print(f"text     {len(tree['text'])} characters in {len(lines)} lines (about {len(tree['text']) // 4} tokens)")
	print(f"cold     first tree {cold_ms:.1f} ms (pyobjc import, first screenshot, first read)")
	print(f"warm     {iterations} reads each, ms:")
	print(summary("full     ", full))
	print(summary("unchanged", unchanged))


def main() -> None:
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument("--app", help="read this app's window instead of the frontmost one")
	parser.add_argument("--max-nodes", type=int, help="elements to read (cua_ui_tree's maxNodes, default 250)")
	parser.add_argument("--iterations", type=int, default=33)
	arguments = parser.parse_args()
	asyncio.run(bench(arguments.app, arguments.max_nodes, arguments.iterations))


if __name__ == "__main__":
	main()

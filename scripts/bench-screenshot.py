#!/usr/bin/env python3
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "cua",
#   "mss",
#   "pyobjc-framework-ScreenCaptureKit; sys_platform == 'darwin'",
# ]
# ///
# ─── How to run ───
# With the interpreter that runs the pi-cua daemon (it needs cua and the capture backends):
#   ~/.omo/cua-venv/bin/python scripts/bench-screenshot.py [--iterations 33]
# Or let uv build an environment from the metadata above:
#   uv run scripts/bench-screenshot.py
# It only captures the screen; it never moves the mouse or presses keys.
"""Time localhost screenshots end to end through Daemon.handle_screenshot."""

from __future__ import annotations

import argparse
import asyncio  # noqa: ANYIO_OK - drives the daemon's asyncio handlers
import base64
import importlib.util
import resource
import statistics
import sys
import time
from pathlib import Path
from types import ModuleType

DAEMON_PATH = Path(__file__).resolve().parent.parent / "python" / "daemon.py"
# ru_maxrss is bytes on macOS and KiB on Linux.
RSS_UNIT = 1 if sys.platform == "darwin" else 1024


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


async def bench(iterations: int) -> None:
	daemon = load_daemon().Daemon()
	params = {"target_kind": "localhost"}
	started = time.perf_counter()
	shot = await daemon.handle_screenshot(params)
	cold_ms = (time.perf_counter() - started) * 1000
	rss_before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
	captures: list[float] = []
	encodes: list[float] = []
	totals: list[float] = []
	for _ in range(iterations):
		started = time.perf_counter()
		shot = await daemon.handle_screenshot(params)
		totals.append((time.perf_counter() - started) * 1000)
		captures.append(shot["capture_ms"])
		encodes.append(shot["encode_ms"])
	rss_growth_mb = (resource.getrusage(resource.RUSAGE_SELF).ru_maxrss - rss_before) * RSS_UNIT / 1e6
	await daemon.handle_shutdown({})
	size_kb = len(base64.b64decode(shot["data_b64"])) / 1000
	print(f"source   {shot['source']}")
	print(f"image    {shot['width']}x{shot['height']} {shot['mime']}, {size_kb:.1f} KB")
	print(f"mapping  {shot['scale_x']:.4f} x {shot['scale_y']:.4f} points per pixel, origin ({shot['origin_x']}, {shot['origin_y']})")
	print(f"cold     first screenshot {cold_ms:.1f} ms (imports, display lookup, first frame)")
	print(f"warm     {iterations} screenshots, ms:")
	print(summary("capture", captures))
	print(summary("encode ", encodes))
	print(summary("total  ", totals))
	print(f"max RSS  +{rss_growth_mb:.1f} MB over the warm runs")


def main() -> None:
	parser = argparse.ArgumentParser(description=__doc__)
	parser.add_argument("--iterations", type=int, default=33)
	asyncio.run(bench(parser.parse_args().iterations))


if __name__ == "__main__":
	main()

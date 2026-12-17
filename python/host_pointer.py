"""Where the host's pointer is, read the way cua's input backend reads it right before a press.

cua_auto moves the pointer and then presses where pynput reads it back (NSEvent.mouseLocation). The window server
applies a posted move a moment later, so a press sent right after a move can land where the pointer was before.
Input on the host therefore waits until this reads the point a press is meant for.
"""

from __future__ import annotations

import functools
import importlib
import sys
from types import ModuleType

Location = tuple[float, float]


def location() -> Location | None:
	"""The pointer in global screen points (origin at the main display's top left), or None where it cannot be read."""
	modules = _modules()
	if modules is None:
		return None
	appkit, quartz = modules
	point = appkit.NSEvent.mouseLocation()
	# Cocoa counts y up from the bottom of the main display; pynput flips it the same way.
	return float(point.x), float(quartz.CGDisplayPixelsHigh(0)) - float(point.y)


@functools.cache
def _modules() -> tuple[ModuleType, ModuleType] | None:
	"""AppKit and Quartz, imported once; None off macOS or without pyobjc, where nothing waits for the pointer."""
	if sys.platform != "darwin":
		return None
	try:
		return importlib.import_module("AppKit"), importlib.import_module("Quartz")
	except ImportError:
		return None

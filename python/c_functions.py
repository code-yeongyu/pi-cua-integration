"""C functions through ctypes, each bound with its exact signature so no call passes or returns the wrong width."""

from __future__ import annotations

import ctypes
from typing import Any


def bind(library: ctypes.CDLL, name: str, result: Any, *arguments: Any) -> Any:
	"""The library's function of that name; AttributeError when the library lacks it."""
	function = library[name]
	function.restype, function.argtypes = result, list(arguments)
	return function

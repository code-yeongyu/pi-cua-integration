"""Signing background key events: on macOS 15 and later, apps such as Chromium take keys posted to them in the
background only when the event carries an SLSEventAuthenticationMessage made from the event's own record.

__CGEvent keeps that record's address at a private offset (24 from macOS 15 to 27). Before any event is signed, the
offset is proven once: the record at it must hold a random value set in a test event, read with vm_read_overwrite,
which reports an unmapped address instead of faulting. Without the proof or the factory, keys go out unsigned.
"""

from __future__ import annotations

import ctypes
import os
from collections.abc import Callable
from ctypes import POINTER, byref, c_bool, c_char_p, c_int32, c_int64, c_uint32, c_uint64, c_void_p
from typing import Any, Final

from .c_functions import bind

OFFSETS: Final = (24, 32, 16)
USER_DATA_FIELD: Final = 42
RECORD_SCAN: Final = 160

Post = Callable[[int, int], None]


class KeySigner:
	"""The macOS 15+ message factory and the proven offset of an event's record."""

	@classmethod
	def resolve(cls, sky: ctypes.CDLL, new_event: Callable[[], Any], set_field: Any, release: Any) -> KeySigner | None:
		"""A signer when this macOS has the factory and a test event's record is where it should be; else None."""
		try:
			signer = cls(sky, ctypes.CDLL("/usr/lib/libobjc.A.dylib"), ctypes.CDLL("/usr/lib/libSystem.B.dylib"))
		except (OSError, AttributeError, ValueError):
			return None
		event = new_event()
		if not event:
			return None
		try:
			return signer if signer._prove(event, set_field) else None
		finally:
			release(event)

	def __init__(self, sky: ctypes.CDLL, objc: ctypes.CDLL, system: ctypes.CDLL) -> None:
		self._attach = bind(sky, "SLEventSetAuthenticationMessage", None, c_void_p, c_void_p)
		self._class = bind(objc, "objc_getClass", c_void_p, c_char_p)(b"SLSEventAuthenticationMessage")
		self._selector = bind(objc, "sel_registerName", c_void_p, c_char_p)(b"messageWithEventRecord:pid:version:")
		responds = bind(objc, "class_respondsToSelector", c_bool, c_void_p, c_void_p)
		# The factory is a class method, so the metaclass answers for it; the class itself answers for instances.
		meta = bind(objc, "objc_getMetaClass", c_void_p, c_char_p)(b"SLSEventAuthenticationMessage")
		if not self._class or not self._selector or not meta or not responds(meta, self._selector):
			raise AttributeError("SLSEventAuthenticationMessage has no messageWithEventRecord:pid:version: here")
		factory = ctypes.CFUNCTYPE(c_void_p, c_void_p, c_void_p, c_void_p, c_int32, c_uint32)
		self._message = factory(("objc_msgSend", objc))
		self._push = bind(objc, "objc_autoreleasePoolPush", c_void_p)
		self._pop = bind(objc, "objc_autoreleasePoolPop", None, c_void_p)
		self._task = c_uint32.in_dll(system, "mach_task_self_").value
		self._read = bind(system, "vm_read_overwrite", c_int32, c_uint32, c_uint64, c_uint64, c_uint64, POINTER(c_uint64))
		self._offset = OFFSETS[0]

	def post(self, pid: int, event: int, post: Post) -> None:
		"""Attach the message made from the event's record and post the event, while a pool keeps the message alive."""
		pool = self._push()
		try:
			record = self._pointer_at(event + self._offset)
			message = self._message(self._class, self._selector, record, pid, 0) if record else None
			if message:
				self._attach(event, message)
			post(pid, event)
		finally:
			self._pop(pool)

	def _prove(self, event: int, set_field: Any) -> bool:
		sentinel = int.from_bytes(os.urandom(8), "little") >> 1
		set_field(event, USER_DATA_FIELD, c_int64(sentinel))
		wanted = sentinel.to_bytes(8, "little")
		for offset in OFFSETS:
			record = self._pointer_at(event + offset)
			if record and wanted in (self._bytes_at(record, RECORD_SCAN) or b""):
				self._offset = offset
				return True
		return False

	def _pointer_at(self, address: int) -> int:
		data = self._bytes_at(address, 8)
		return 0 if data is None else int.from_bytes(data, "little")

	def _bytes_at(self, address: int, size: int) -> bytes | None:
		"""size bytes of this process's memory at address, or None where it is not mapped."""
		buffer = ctypes.create_string_buffer(size)
		read = c_uint64(0)
		if self._read(self._task, address, size, ctypes.addressof(buffer), byref(read)) != 0 or read.value != size:
			return None
		return buffer.raw

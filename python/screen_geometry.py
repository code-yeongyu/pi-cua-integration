"""How a screenshot's pixels map back to the target's own coordinates (screen points on the host)."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Final

MODEL_MAX_LONG_EDGE: Final = 1280
MODEL_MAX_PIXELS: Final = 1_150_000


class CoordinateOutOfRangeError(ValueError):
	"""A model coordinate outside the screenshot it has to come from."""

	def __init__(self, x: int, y: int, width: int, height: int) -> None:
		super().__init__(
			f"({x}, {y}) is outside the latest {width}x{height} screenshot; use pixel coordinates from that image."
		)
		self.x = x
		self.y = y
		self.width = width
		self.height = height


def model_size(width: int, height: int) -> tuple[int, int]:
	"""Largest same-aspect size within the model limits; never upscales."""
	# Integer division pins the long edge to the limit exactly (float math can land on 1279).
	long_edge = max(width, height, MODEL_MAX_LONG_EDGE)
	fit_width = max(1, width * MODEL_MAX_LONG_EDGE // long_edge)
	fit_height = max(1, height * MODEL_MAX_LONG_EDGE // long_edge)
	pixels = fit_width * fit_height
	if pixels <= MODEL_MAX_PIXELS:
		return fit_width, fit_height
	shrink = math.sqrt(MODEL_MAX_PIXELS / pixels)
	return max(1, int(fit_width * shrink)), max(1, int(fit_height * shrink))


@dataclass(frozen=True, slots=True)
class Geometry:
	"""The rectangle of target points a screenshot covers, and the image size covering it."""

	origin_x: int
	origin_y: int
	span_width: int
	span_height: int
	image_width: int
	image_height: int

	@classmethod
	def unscaled(cls, width: int, height: int) -> Geometry:
		"""An image whose pixels are the target's own coordinates."""
		return cls(0, 0, width, height, width, height)

	@property
	def scale_x(self) -> float:
		"""Target points per image pixel, horizontally."""
		return self.span_width / self.image_width

	@property
	def scale_y(self) -> float:
		"""Target points per image pixel, vertically."""
		return self.span_height / self.image_height

	def to_target(self, x: int, y: int) -> tuple[int, int]:
		"""Map an image pixel to the target point whose cell holds the pixel's centre.

		Exact integer arithmetic, so the point is less than one point from that
		centre and never leaves the captured rectangle, whatever the scale or origin.
		"""
		if not (0 <= x < self.image_width and 0 <= y < self.image_height):
			raise CoordinateOutOfRangeError(x, y, self.image_width, self.image_height)
		return (
			self.origin_x + (2 * x + 1) * self.span_width // (2 * self.image_width),
			self.origin_y + (2 * y + 1) * self.span_height // (2 * self.image_height),
		)

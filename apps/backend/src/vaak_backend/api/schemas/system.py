"""Liveness, readiness and optional managed-service capability contracts."""

from typing import Literal

from .common import APIModel
from .wallet import Price


class Live(APIModel):
    """Acknowledge that the API process is serving requests."""

    status: Literal["ok"]


class Ready(APIModel):
    """Acknowledge database connectivity and the expected schema revision."""

    status: Literal["ready"]


class Capabilities(APIModel):
    """Advertise pilot availability and fixed pricing without provider secrets."""

    login_enabled: bool
    managed_enabled: bool
    payments_enabled: Literal[False]
    price: Price
    max_duration_ms: int
    model: str

"""Public prepaid credit values; internal ledger entries never leave the service."""

from typing import Literal

from .common import APIModel


class Price(APIModel):
    """Describe the server-owned USD pack and its millisecond credit."""

    id: str
    amount_minor: int
    currency: Literal["USD"]
    credit_ms: int


class WalletBalance(APIModel):
    """Expose balance and in-flight holds separately to prevent overspending."""

    balance_ms: int
    reserved_ms: int
    available_ms: int
    batch_eligible: bool
    live_eligible: bool
    price: Price

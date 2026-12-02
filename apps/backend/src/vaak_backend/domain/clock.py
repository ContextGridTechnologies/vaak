"""UTC timestamps shared by expiration and financial transactions."""

from datetime import UTC, datetime


def now():
    """Return an aware UTC timestamp for persisted expiration comparisons."""
    return datetime.now(UTC)

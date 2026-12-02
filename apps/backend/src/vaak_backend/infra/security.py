"""One-way hashing for opaque session and OAuth secrets."""

import hashlib


def digest(value: str) -> str:
    """Hash opaque bearer secrets before persistence; raw secrets only leave once."""
    return hashlib.sha256(value.encode()).hexdigest()

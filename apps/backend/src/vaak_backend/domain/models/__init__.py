"""Import all tables into the shared registry before migrations or metadata checks."""

from .base import metadata as metadata
from .billing import events as events
from .billing import orders as orders
from .identity import attempts as attempts
from .identity import sessions as sessions
from .identity import users as users
from .transcription import requests as requests
from .wallet import entries as entries
from .wallet import wallets as wallets

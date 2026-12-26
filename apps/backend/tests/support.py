"""Guard test connections and keep developer settings out of the suite."""

import os
from unittest.mock import patch

from sqlalchemy.engine import make_url

from vaak_backend.infra.config import Settings


def isolate_settings(test):
    # Alembic also constructs Settings() inside its migration thread.
    test.enterContext(patch.dict(Settings.model_config, env_file=None))
    test.enterContext(patch.dict(os.environ))
    for key in list(os.environ):
        if key.lower() in Settings.model_fields:
            del os.environ[key]


def disposable_database(*, changes_roles=False):
    database = make_url(os.environ["TEST_DATABASE_URL"])
    if (
        database.drivername != "postgresql+asyncpg"
        or database.host not in ("localhost", "127.0.0.1", "::1")
        or not (database.database or "").endswith("_test")
        or database.query
    ):
        raise RuntimeError("Use a local PostgreSQL *_test database without URL query parameters")
    if changes_roles and os.getenv("VAAK_TEST_DISPOSABLE_CLUSTER") != "1":
        raise RuntimeError(
            "Migration tests reset cluster-wide role passwords. "
            "Set VAAK_TEST_DISPOSABLE_CLUSTER=1 only on an isolated disposable cluster."
        )
    return database

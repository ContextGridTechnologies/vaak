"""One SQLAlchemy metadata registry for runtime tables and Alembic comparison."""

import sqlalchemy as sa

metadata = sa.MetaData()
timestamp = sa.DateTime(timezone=True)

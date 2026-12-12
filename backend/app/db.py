"""Conexión a MongoDB (Motor). Se puede sustituir por mongomock en los tests."""
from __future__ import annotations

from motor.motor_asyncio import AsyncIOMotorClient, AsyncIOMotorDatabase

from .config import settings

_client: AsyncIOMotorClient | None = None
_db: AsyncIOMotorDatabase | None = None


def get_db() -> AsyncIOMotorDatabase:
    global _client, _db
    if _db is None:
        _client = AsyncIOMotorClient(settings.mongo_url)
        _db = _client[settings.db_name]
    return _db


def set_db(db) -> None:
    """Permite inyectar otra base de datos (tests)."""
    global _db
    _db = db


async def ensure_indexes() -> None:
    db = get_db()
    await db.games.create_index("url", unique=True)
    await db.guides_index.create_index("slug")
    await db.guides_index.create_index("norm")


def close() -> None:
    global _client, _db
    if _client is not None:
        _client.close()
    _client = None
    _db = None

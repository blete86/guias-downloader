"""Índice de guías de eliteguias (+1300) guardado en MongoDB y búsqueda."""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone

from ..config import settings
from ..db import get_db
from ..http import fetch_bytes
from ..scrapers import eliteguias
from ..utils import normalize

log = logging.getLogger(__name__)
_lock = asyncio.Lock()
_refreshing = False


async def build_index() -> int:
    """Descarga las 27 páginas por letra y reemplaza el índice."""
    urls = eliteguias.letter_page_urls()
    sem = asyncio.Semaphore(6)

    async def one(url: str) -> list[dict]:
        async with sem:
            try:
                return eliteguias.parse_letter_page(await fetch_bytes(url), url)
            except Exception as exc:
                log.warning("No se pudo leer %s: %s", url, exc)
                return []

    pages = await asyncio.gather(*(one(u) for u in urls))
    entries = {e["url"]: e for page in pages for e in page}
    if not entries:
        raise RuntimeError("El índice de eliteguias está vacío o no se pudo descargar")
    db = get_db()
    now = datetime.now(timezone.utc).isoformat()
    await db.guides_index.delete_many({})
    await db.guides_index.insert_many([{**e, "indexed_at": now} for e in entries.values()])
    await db.meta.update_one({"_id": "guides_index"},
                             {"$set": {"updated_at": now, "count": len(entries)}}, upsert=True)
    log.info("Índice de guías actualizado: %d guías", len(entries))
    return len(entries)


async def ensure_index() -> None:
    """Construye el índice si no existe; si está caducado lo refresca en segundo plano."""
    global _refreshing
    db = get_db()
    if not await db.guides_index.count_documents({}, limit=1):
        async with _lock:
            if not await db.guides_index.count_documents({}, limit=1):
                await build_index()
        return
    meta = await db.meta.find_one({"_id": "guides_index"}) or {}
    updated = meta.get("updated_at")
    stale = True
    if updated:
        age = datetime.now(timezone.utc) - datetime.fromisoformat(updated)
        stale = age >= timedelta(hours=settings.index_ttl_hours)
    if stale and not _refreshing:
        _refreshing = True
        asyncio.create_task(_safe_build())


async def _safe_build() -> None:
    global _refreshing
    try:
        await build_index()
    except Exception as exc:
        log.warning("Refresco del índice fallido: %s", exc)
    finally:
        _refreshing = False


async def search(q: str, limit: int | None = None) -> list[dict]:
    term = normalize(q)
    if not term:
        return []
    await ensure_index()
    words = term.split()
    db = get_db()
    cursor = db.guides_index.find({}, {"_id": 0, "name": 1, "url": 1, "slug": 1, "norm": 1})
    matches = []
    async for doc in cursor:
        norm = doc.get("norm") or normalize(doc["name"])
        if all(w in norm for w in words):
            matches.append(doc)
    # Orden alfabético, como en la app original.
    matches.sort(key=lambda d: d["name"].lower())
    limit = limit or settings.search_limit
    return [{"name": d["name"], "url": d["url"], "slug": d["slug"]} for d in matches[:limit]]

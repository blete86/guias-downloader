"""Ficha de juego: datos de eliteguias + Metacritic + HowLongToBeat + YouTube, con caché en MongoDB."""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone

from ..db import get_db
from ..http import fetch_bytes
from ..scrapers import eliteguias
from ..scrapers.hltb import fetch_hltb
from ..scrapers.metacritic import fetch_metacritic
from ..scrapers.youtube import fetch_youtube

log = logging.getLogger(__name__)


class InvalidGuideUrl(ValueError):
    pass


async def _screenshots(sections: list[dict]) -> list[str]:
    """Imágenes de la primera sección alojada en eliteguias (máx. 8)."""
    for group in sections:
        for item in group["items"]:
            if "eliteguias.com" in item["url"]:
                try:
                    html = await fetch_bytes(item["url"])
                    return eliteguias.parse_section_images(html, item["url"])
                except Exception as exc:
                    log.warning("Sin capturas para %s: %s", item["url"], exc)
                    return []
    return []


async def scrape_game(url: str) -> dict:
    html = await fetch_bytes(url)
    game = eliteguias.parse_game_page(html, url)
    title = game["title"] or game["slug"].replace("-", " ")
    shots, meta, hltb, yt = await asyncio.gather(
        _screenshots(game["sections"]),
        fetch_metacritic(title),
        fetch_hltb(title),
        fetch_youtube(title),
    )
    game.update(meta)
    game.update(yt)
    game["hltb"] = hltb
    game["screenshots"] = shots
    game["cached_at"] = datetime.now(timezone.utc).isoformat()
    return game


async def get_game(url: str, refresh: bool = False) -> dict:
    url = (url or "").strip()
    if not eliteguias.is_guide_url(url):
        raise InvalidGuideUrl("La URL debe ser una guía de eliteguias.com")
    db = get_db()
    if not refresh:
        cached = await db.games.find_one({"url": url}, {"_id": 0})
        if cached:
            return cached
    game = await scrape_game(url)
    await db.games.replace_one({"url": url}, game, upsert=True)
    game.pop("_id", None)
    return game

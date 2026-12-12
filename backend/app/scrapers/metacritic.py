"""Nota de Metacritic a partir del título del juego.

La app original devuelve `metacritic_link` con la forma
https://www.metacritic.com/game/<slug>/ y `metacritic_score` (entero o null).
"""
from __future__ import annotations

import json
import logging
import re

from bs4 import BeautifulSoup

from ..http import get_client

log = logging.getLogger(__name__)


def metacritic_slug(title: str) -> str:
    import unicodedata

    t = unicodedata.normalize("NFKD", title or "")
    t = "".join(c for c in t if not unicodedata.combining(c)).lower()
    t = t.replace("&", "and").replace("'", "").replace("’", "")
    t = re.sub(r"[^a-z0-9]+", "-", t).strip("-")
    return t


def metacritic_url(title: str) -> str:
    return f"https://www.metacritic.com/game/{metacritic_slug(title)}/"


def parse_score(html: str) -> int | None:
    soup = BeautifulSoup(html, "lxml")
    for script in soup.find_all("script", type="application/ld+json"):
        try:
            data = json.loads(script.string or "")
        except (json.JSONDecodeError, TypeError):
            continue
        items = data if isinstance(data, list) else [data]
        for item in items:
            rating = (item or {}).get("aggregateRating") if isinstance(item, dict) else None
            if rating and rating.get("ratingValue") is not None:
                try:
                    return int(round(float(rating["ratingValue"])))
                except (TypeError, ValueError):
                    pass
    m = re.search(r'"ratingValue"\s*:\s*"?(\d{1,3})', html)
    return int(m.group(1)) if m else None


async def fetch_metacritic(title: str) -> dict:
    url = metacritic_url(title)
    try:
        resp = await get_client().get(url)
        if resp.status_code != 200:
            return {"metacritic_score": None, "metacritic_link": None}
        return {"metacritic_score": parse_score(resp.text), "metacritic_link": url}
    except Exception as exc:  # red, bloqueo, etc.
        log.warning("Metacritic falló para %s: %s", title, exc)
        return {"metacritic_score": None, "metacritic_link": None}

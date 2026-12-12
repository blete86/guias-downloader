"""Duraciones de HowLongToBeat (librería howlongtobeatpy).

Formato devuelto por la app original:
    {"main": 60.1, "main_extra": 101.4, "completionist": 136.2, "name": "Elden Ring"}
o null cuando no hay datos ("Duraciones no disponibles para este juego.").
"""
from __future__ import annotations

import logging

log = logging.getLogger(__name__)


def _hours(value) -> float | None:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    return round(v, 1) if v > 0 else None


async def fetch_hltb(title: str) -> dict | None:
    try:
        from howlongtobeatpy import HowLongToBeat

        results = await HowLongToBeat().async_search(title)
    except Exception as exc:
        log.warning("HLTB falló para %s: %s", title, exc)
        return None
    if not results:
        return None
    best = max(results, key=lambda r: getattr(r, "similarity", 0))
    if getattr(best, "similarity", 1) < 0.5:
        return None
    data = {
        "main": _hours(getattr(best, "main_story", None)),
        "main_extra": _hours(getattr(best, "main_extra", None)),
        "completionist": _hours(getattr(best, "completionist", None)),
        "name": getattr(best, "game_name", title),
    }
    if not any(data[k] for k in ("main", "main_extra", "completionist")):
        return None
    return data

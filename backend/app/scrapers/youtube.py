"""Tráiler en español: primer vídeo de la búsqueda de YouTube.

La app original devuelve `youtube_embed` (https://www.youtube.com/embed/<id>) y
`youtube_link` (página de resultados de búsqueda).
"""
from __future__ import annotations

import logging
import re
from urllib.parse import quote_plus

from ..http import get_client

log = logging.getLogger(__name__)
VIDEO_ID_RE = re.compile(r'"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"')


def search_url(title: str) -> str:
    return "https://www.youtube.com/results?search_query=" + quote_plus(f"{title} trailer español")


def first_video_id(html: str) -> str | None:
    m = VIDEO_ID_RE.search(html or "")
    return m.group(1) if m else None


async def fetch_youtube(title: str) -> dict:
    link = search_url(title)
    try:
        resp = await get_client().get(link)
        vid = first_video_id(resp.text) if resp.status_code == 200 else None
    except Exception as exc:
        log.warning("YouTube falló para %s: %s", title, exc)
        vid = None
    return {
        "youtube_embed": f"https://www.youtube.com/embed/{vid}" if vid else None,
        "youtube_link": link,
    }

"""Cliente HTTP compartido para descargar páginas externas."""
from __future__ import annotations

import httpx

from .config import settings

_client: httpx.AsyncClient | None = None


def get_client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(
            timeout=settings.http_timeout,
            follow_redirects=True,
            headers={
                "User-Agent": settings.user_agent,
                "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
            },
        )
    return _client


def set_client(client: httpx.AsyncClient) -> None:
    global _client
    _client = client


async def fetch_bytes(url: str) -> bytes:
    resp = await get_client().get(url)
    resp.raise_for_status()
    return resp.content


async def fetch_text(url: str, **kwargs) -> str:
    resp = await get_client().get(url, **kwargs)
    resp.raise_for_status()
    return resp.text


async def close() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
    _client = None

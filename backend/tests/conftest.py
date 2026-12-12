from __future__ import annotations

import sys
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
FIX = Path(__file__).parent / "fixtures"

# PNG de 1x1 px para las imágenes de las guías.
PIXEL = bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
    "1f15c4890000000d49444154789c6360f8cfc0f01f0005000200a7f5e0"
    "6a0000000049454e44ae426082"
)


def fake_routes(request: httpx.Request) -> httpx.Response:
    url = str(request.url)
    if url.endswith("/guias/j/guias_j.php"):
        return httpx.Response(200, content=(FIX / "letter_j.html").read_bytes())
    if "/guias/" in url and url.endswith(".php") and "/guias_" in url:
        return httpx.Response(200, content=b"<html><body><div id='guias'></div></body></html>")
    if url.endswith("/juego-de-prueba.php"):
        return httpx.Response(200, content=(FIX / "guide.html").read_bytes())
    if "juego-de-prueba-p" in url or url.endswith("_trucos.php") or "ejemplo-externo" in url:
        return httpx.Response(200, content=(FIX / "section.html").read_bytes())
    if "metacritic.com/game/juego-de-prueba/" in url:
        return httpx.Response(
            200,
            text='<script type="application/ld+json">{"@type":"VideoGame",'
            '"aggregateRating":{"@type":"AggregateRating","ratingValue":88}}</script>',
        )
    if "youtube.com/results" in url:
        return httpx.Response(200, text='var ytInitialData = {"videoId":"abcdefghijk"};')
    if "/img/" in url:
        return httpx.Response(200, content=PIXEL, headers={"content-type": "image/png"})
    return httpx.Response(404)


@pytest.fixture()
def client(monkeypatch):
    from mongomock_motor import AsyncMongoMockClient
    from fastapi.testclient import TestClient

    import server
    from app import db, http
    from app.pdf import render
    from app.services import games

    db.set_db(AsyncMongoMockClient()["test"])
    http.set_client(httpx.AsyncClient(transport=httpx.MockTransport(fake_routes)))

    async def fake_hltb(title):
        return {"main": 10.04, "main_extra": 15.5, "completionist": 30.0, "name": title}

    monkeypatch.setattr(games, "fetch_hltb", fake_hltb)
    monkeypatch.setattr(server, "_assert_public_url", lambda url: None)

    # Sin red en los tests: WeasyPrint solo puede leer data: (las imágenes remotas se omiten).
    from weasyprint.urls import URLFetcher

    monkeypatch.setattr(render, "make_url_fetcher", lambda: URLFetcher(allowed_protocols=["data"]))

    with TestClient(server.app) as c:
        yield c
    http.set_client(None)  # type: ignore[arg-type]
    db.set_db(None)

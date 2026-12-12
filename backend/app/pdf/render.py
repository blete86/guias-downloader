"""Conversión de una sección de guía en PDF (WeasyPrint).

La app original genera PDF 1.7 con imágenes interpoladas y fuente DejaVu Sans,
lo que coincide con la salida de WeasyPrint. El aspecto observado: página
blanca, título "Guía <juego>" y subtítulo de la sección en azul, texto
justificado, notas en recuadro azul claro con borde izquierdo e imágenes
centradas de 360 px.
"""
from __future__ import annotations

import html as html_lib
import logging
from pathlib import Path
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup
from starlette.concurrency import run_in_threadpool

from ..config import settings
from ..http import fetch_bytes

log = logging.getLogger(__name__)
CSS = (Path(__file__).with_name("template.css")).read_text(encoding="utf-8")

REMOVE_TAGS = ["script", "style", "noscript", "iframe", "ins", "form", "button", "input",
               "select", "textarea", "svg", "video", "audio", "object", "embed", "nav",
               "header", "footer", "aside"]
AD_HINTS = ("adsbygoogle", "publi", "banner-ad", "advert", "cookie")


def _clean(root, base_url: str) -> None:
    for tag in root.find_all(REMOVE_TAGS):
        tag.decompose()
    for tag in root.find_all(True):
        if getattr(tag, "decomposed", False) or tag.attrs is None:
            continue
        ident = " ".join(tag.get("class") or []) + " " + (tag.get("id") or "")
        if any(h in ident.lower() for h in AD_HINTS):
            tag.decompose()
            continue
        for attr in list(tag.attrs):
            if attr.startswith("on") or attr == "style":
                del tag.attrs[attr]
        if tag.name == "img":
            src = tag.get("data-src") or tag.get("data-lazy-src") or tag.get("src")
            if src:
                tag["src"] = urljoin(base_url, src)
            tag.attrs.pop("srcset", None)
            tag.attrs.pop("loading", None)
        elif tag.name == "a" and tag.get("href"):
            tag["href"] = urljoin(base_url, tag["href"])


def extract_content(page_html: bytes | str, url: str) -> tuple[str, str]:
    """Devuelve (título, html limpio) del contenido principal de la página."""
    soup = BeautifulSoup(page_html, "lxml")
    host = urlparse(url).netloc
    if "eliteguias.com" in host:
        root = soup.select_one("#guias")
    else:
        root = (soup.select_one("article") or soup.select_one("main")
                or soup.select_one("#content") or soup.select_one(".content"))
    if root is None:
        root = soup.body or soup
    title = soup.title.get_text(" ", strip=True) if soup.title else url
    _clean(root, url)
    inner = "".join(str(c) for c in root.contents)
    if "eliteguias.com" not in host:
        inner = f"<h1>{html_lib.escape(title)}</h1>" + inner
    return title, inner


def build_document(name: str, content_html: str, source_url: str) -> str:
    return (
        "<!DOCTYPE html><html lang='es'><head><meta charset='utf-8'>"
        f"<title>{html_lib.escape(name)}</title><style>{CSS}</style></head>"
        f"<body><div class='guia'>{content_html}</div></body></html>"
    )


def make_url_fetcher():
    """Descargador de imágenes para WeasyPrint con el mismo User-Agent que el resto de peticiones."""
    try:  # WeasyPrint >= 66
        from weasyprint.urls import URLFetcher

        return URLFetcher(timeout=15, http_headers={"User-Agent": settings.user_agent})
    except ImportError:  # versiones antiguas: función que devuelve un dict
        from weasyprint import default_url_fetcher

        def legacy(url, timeout=15, ssl_context=None):
            return default_url_fetcher(url, timeout=timeout, ssl_context=ssl_context)

        return legacy


def html_to_pdf(document: str, base_url: str) -> bytes:
    from weasyprint import HTML

    return HTML(string=document, base_url=base_url, url_fetcher=make_url_fetcher()).write_pdf()


async def render_section_pdf(url: str, name: str) -> bytes:
    page = await fetch_bytes(url)
    _, content = extract_content(page, url)
    document = build_document(name, content, url)
    return await run_in_threadpool(html_to_pdf, document, url)

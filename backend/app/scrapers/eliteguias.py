"""Lectura de eliteguias.com.

Estructura observada en la auditoría (diciembre 2026):

* Índice de guías: /guias/guias.php enlaza a 27 páginas por letra
  (/guias/0/guias_0.php, /guias/a/guias_a.php ... /guias/z/guias_z.php).
  Cada guía aparece como <a class="list" href="er/elden-ring.php"> dentro de #guias.
* Página principal de una guía (/guias/e/er/elden-ring.php):
  - <h1><a class="gtit">Guía Elden Ring</a></h1> dentro de div#guias
  - primera <img> de #guias = banner (/img/guias/<slug>.jpg)
  - <p class="gtext"> con <b>Plataforma</b>: ..., <b>Desarrollador</b>: ...,
    <b>Distribuidor</b>: ..., <b>Lanzamiento</b>: ...
  - menú lateral div#derg: bloques div#derg2 con <span class="gmenu_tit">Grupo</span>
    seguidos de un <div><ul><li> con <span class="gmenu_tit2"> (subtítulos) y
    <a class="gmenu_sub">-Sección</a>. Algunas entradas apuntan a webs externas
    (Guiasnintendo, IGN, GameFAQs).
* Página de sección (/guias/e/er/elden-ring-p1.php): div#guias con h1 (guía),
  h2.gtit2 (sección), p.gtext, imágenes /img/juegos/<slug>/... y div#quote (notas).
"""
from __future__ import annotations

import re
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup, NavigableString, Tag

from ..config import settings
from ..utils import normalize, safe_filename

LETTERS = ["0"] + [chr(c) for c in range(ord("a"), ord("z") + 1)]
GUIDE_URL_RE = re.compile(r"^https?://(www\.)?eliteguias\.com/guias/[a-z0-9]/[^/]+/[^/]+\.php$")


def soup_of(html: bytes | str) -> BeautifulSoup:
    return BeautifulSoup(html, "lxml")


def letter_page_urls(base: str | None = None) -> list[str]:
    base = (base or settings.eliteguias_base).rstrip("/")
    return [f"{base}/guias/{l}/guias_{l}.php" for l in LETTERS]


def slug_from_url(url: str) -> str:
    path = urlparse(url).path
    return path.rsplit("/", 1)[-1].removesuffix(".php")


def is_guide_url(url: str) -> bool:
    return bool(GUIDE_URL_RE.match(url or ""))


# --------------------------------------------------------------------- índice
def parse_letter_page(html: bytes | str, page_url: str) -> list[dict]:
    soup = soup_of(html)
    root = soup.select_one("#guias") or soup
    out: dict[str, dict] = {}
    for a in root.select("a.list[href]"):
        url = urljoin(page_url, a["href"].strip())
        name = a.get_text(" ", strip=True)
        if not name or not url.endswith(".php"):
            continue
        out[url] = {"name": name, "url": url, "slug": slug_from_url(url), "norm": normalize(name)}
    return list(out.values())


# --------------------------------------------------------------- ficha juego
def _clean_title(text: str) -> str:
    return re.sub(r"^\s*gu[ií]a\s+", "", text or "", flags=re.I).strip()


def _label_values(root: Tag) -> dict[str, str]:
    values: dict[str, str] = {}
    for b in root.select("p.gtext b, p.gtext strong"):
        label = normalize(b.get_text(" ", strip=True))
        parts: list[str] = []
        for sib in b.next_siblings:
            if isinstance(sib, Tag) and sib.name in ("b", "strong", "br"):
                break
            parts.append(sib if isinstance(sib, NavigableString) else sib.get_text(" "))
        value = re.sub(r"\s+", " ", "".join(parts)).strip().lstrip(":").strip()
        if label and value and label not in values:
            values[label] = value
    return values


def parse_sections(soup: BeautifulSoup, page_url: str) -> list[dict]:
    menu = soup.select_one("#derg") or soup
    groups: list[dict] = []
    current: dict | None = None
    index = 0
    seen: set[str] = set()
    for el in menu.find_all(True):
        classes = el.get("class") or []
        if "gmenu_tit" in classes:
            current = {"group": el.get_text(" ", strip=True) or "Guía", "items": []}
            groups.append(current)
        elif el.name == "a" and "gmenu_sub" in classes and el.get("href"):
            url = urljoin(page_url, el["href"].strip())
            if url in seen:
                continue
            seen.add(url)
            name = el.get_text(" ", strip=True).lstrip("-–· ").strip()
            if current is None:
                current = {"group": "Guía", "items": []}
                groups.append(current)
            index += 1
            current["items"].append(
                {
                    "index": index,
                    "name": name,
                    "url": url,
                    "filename": safe_filename(f"{index} - {name}"),
                }
            )
    return [g for g in groups if g["items"]]


def parse_game_page(html: bytes | str, url: str) -> dict:
    soup = soup_of(html)
    root = soup.select_one("#guias") or soup.body or soup
    h1 = root.find("h1")
    title = _clean_title(h1.get_text(" ", strip=True) if h1 else "")
    if not title and soup.title:
        title = _clean_title(soup.title.get_text(strip=True))
    labels = _label_values(root)
    slug = slug_from_url(url)
    base = f"{urlparse(url).scheme}://{urlparse(url).netloc}"

    banner = None
    img = root.find("img", src=True)
    if img:
        banner = urljoin(url, img["src"])

    return {
        "url": url,
        "slug": slug,
        "title": title,
        "platform": labels.get("plataforma"),
        "developer": labels.get("desarrollador"),
        "publisher": labels.get("distribuidor"),
        "release": labels.get("lanzamiento"),
        "banner": banner,
        "cover": f"{base}/img/portada/{slug}.jpg",
        "sections": parse_sections(soup, url),
    }


# ------------------------------------------------------------------ secciones
def parse_section_images(html: bytes | str, url: str, limit: int = 8) -> list[str]:
    soup = soup_of(html)
    root = soup.select_one("#guias") or soup
    out: list[str] = []
    for img in root.find_all("img", src=True):
        src = urljoin(url, img["src"])
        if "/img/juegos/" in src and src not in out:
            out.append(src)
        if len(out) >= limit:
            break
    return out

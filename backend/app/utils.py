from __future__ import annotations

import re
import unicodedata


def normalize(text: str) -> str:
    """Minúsculas sin acentos ni signos, para búsquedas."""
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"[^a-z0-9]+", " ", text.lower())
    return text.strip()


def slugify(text: str) -> str:
    return normalize(text).replace(" ", "-")


_BAD_FILENAME = re.compile(r'[\\/:*?"<>|\x00-\x1f]+')


def safe_filename(name: str, max_len: int = 150) -> str:
    """Nombre de archivo válido en Windows/macOS/Linux conservando acentos."""
    cleaned = _BAD_FILENAME.sub(" ", name or "").strip(" .")
    cleaned = re.sub(r"\s+", " ", cleaned)
    return (cleaned or "seccion")[:max_len].rstrip(" .")

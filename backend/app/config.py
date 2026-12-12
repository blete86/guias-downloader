"""Configuración leída de variables de entorno (ver backend/.env.example)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

ROOT_DIR = Path(__file__).resolve().parent.parent
load_dotenv(ROOT_DIR / ".env")


def _list(value: str) -> list[str]:
    return [v.strip() for v in value.split(",") if v.strip()]


@dataclass(frozen=True)
class Settings:
    mongo_url: str = os.environ.get("MONGO_URL", "mongodb://localhost:27017")
    db_name: str = os.environ.get("DB_NAME", "eliteguias_downloader")
    cors_origins: list[str] = field(
        default_factory=lambda: _list(os.environ.get("CORS_ORIGINS", "*"))
    )
    eliteguias_base: str = os.environ.get("ELITEGUIAS_BASE", "https://www.eliteguias.com")
    # Horas que se considera válido el índice de guías antes de volver a descargarlo.
    index_ttl_hours: int = int(os.environ.get("INDEX_TTL_HOURS", "168"))
    http_timeout: float = float(os.environ.get("HTTP_TIMEOUT", "25"))
    user_agent: str = os.environ.get(
        "HTTP_USER_AGENT",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    )
    zip_workdir: str = os.environ.get("ZIP_WORKDIR", "/tmp/eliteguias-zips")
    zip_concurrency: int = int(os.environ.get("ZIP_CONCURRENCY", "3"))
    zip_ttl_minutes: int = int(os.environ.get("ZIP_TTL_MINUTES", "60"))
    search_limit: int = int(os.environ.get("SEARCH_LIMIT", "30"))


settings = Settings()

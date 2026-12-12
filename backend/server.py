"""EliteGuías Downloader — API (reconstrucción independiente de Emergent).

Ejecutar:  uvicorn server:app --host 0.0.0.0 --port 8001
Todas las rutas cuelgan de /api, igual que en la aplicación original.
"""
from __future__ import annotations

import ipaddress
import logging
import socket
from contextlib import asynccontextmanager
from urllib.parse import quote, urlparse

from fastapi import APIRouter, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field

from app import db, http
from app.config import settings
from app.pdf.render import render_section_pdf
from app.services import games, search, zipjobs
from app.utils import safe_filename

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("eliteguias")


@asynccontextmanager
async def lifespan(_: FastAPI):
    try:
        await db.ensure_indexes()
    except Exception as exc:  # la API arranca aunque Mongo tarde en estar listo
        log.warning("No se pudieron crear índices de MongoDB: %s", exc)
    yield
    await http.close()
    db.close()


app = FastAPI(title="EliteGuías Downloader API", version="1.0.0", lifespan=lifespan)
api = APIRouter(prefix="/api")


def _content_disposition(kind: str, filename: str) -> str:
    ascii_name = filename.encode("ascii", "ignore").decode() or "archivo"
    ascii_name = ascii_name.replace('"', "")
    return f"{kind}; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(filename)}"


def _assert_public_url(url: str) -> None:
    """Evita que /api/pdf se use para leer servicios internos (SSRF)."""
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise HTTPException(400, "URL no válida")
    try:
        infos = socket.getaddrinfo(parsed.hostname, None)
    except socket.gaierror:
        raise HTTPException(400, "No se puede resolver el dominio")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
            raise HTTPException(400, "Dirección no permitida")


@api.get("/")
async def root():
    return {"message": "EliteGuías Downloader API"}


@api.get("/search")
async def search_guides(q: str = Query("", max_length=120)):
    try:
        return {"results": await search.search(q)}
    except RuntimeError as exc:
        raise HTTPException(502, str(exc))


@api.get("/game")
async def game_detail(url: str, refresh: bool = False):
    try:
        return await games.get_game(url, refresh=refresh)
    except games.InvalidGuideUrl as exc:
        raise HTTPException(400, str(exc))
    except Exception as exc:
        log.exception("Error obteniendo %s", url)
        raise HTTPException(502, f"No se pudo leer la guía: {exc}")


@api.get("/pdf")
async def section_pdf(url: str, name: str = "seccion", inline: bool = False):
    _assert_public_url(url)
    filename = f"{safe_filename(name)}.pdf"
    try:
        data = await render_section_pdf(url, filename[:-4])
    except Exception as exc:
        log.exception("Error generando PDF de %s", url)
        raise HTTPException(502, f"No se pudo generar el PDF: {exc}")
    kind = "inline" if inline else "attachment"
    return Response(
        content=data,
        media_type="application/pdf",
        headers={"Content-Disposition": _content_disposition(kind, filename)},
    )


class ZipItem(BaseModel):
    url: str
    name: str


class ZipRequest(BaseModel):
    items: list[ZipItem] = Field(min_length=1, max_length=1000)
    title: str | None = None


@api.post("/pdf/zip/start")
async def zip_start(body: ZipRequest):
    for item in body.items:
        _assert_public_url(item.url)
    job = zipjobs.start_job([i.model_dump() for i in body.items], body.title)
    return {"job_id": job.id}


@api.get("/pdf/zip/status/{job_id}")
async def zip_status(job_id: str):
    job = zipjobs.get_job(job_id)
    if not job:
        raise HTTPException(404, "Trabajo no encontrado")
    return job.public()


@api.get("/pdf/zip/download/{job_id}")
async def zip_download(job_id: str):
    job = zipjobs.get_job(job_id)
    if not job or job.status != "ready" or not job.path or not job.path.exists():
        raise HTTPException(404, "ZIP no disponible")
    return FileResponse(
        job.path,
        media_type="application/zip",
        headers={"Content-Disposition": _content_disposition("attachment", zipjobs.zip_filename(job))},
    )


app.include_router(api)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

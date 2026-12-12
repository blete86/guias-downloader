"""Trabajos de generación de ZIP en segundo plano.

Flujo observado en la app original:
    POST /api/pdf/zip/start                -> {"job_id": "<uuid>"}
    GET  /api/pdf/zip/status/{job_id}      -> {"status": "running"|"ready"|"error",
                                               "total": N, "done": n,
                                               "current_name": "...", "error": null}
    (descarga del ZIP por enlace directo al servidor cuando status == "ready")
"""
from __future__ import annotations

import asyncio
import logging
import os
import time
import uuid
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

from ..config import settings
from ..pdf.render import render_section_pdf
from ..utils import safe_filename

log = logging.getLogger(__name__)


@dataclass
class ZipJob:
    id: str
    items: list[dict]
    title: str
    status: str = "running"
    total: int = 0
    done: int = 0
    current_name: str | None = None
    error: str | None = None
    failed: list[str] = field(default_factory=list)
    path: Path | None = None
    created: float = field(default_factory=time.time)

    def public(self) -> dict:
        return {
            "status": self.status,
            "total": self.total,
            "done": self.done,
            "current_name": self.current_name,
            "error": self.error,
            "failed": self.failed,
        }


JOBS: dict[str, ZipJob] = {}


def _cleanup() -> None:
    limit = time.time() - settings.zip_ttl_minutes * 60
    for jid in [j.id for j in JOBS.values() if j.created < limit]:
        job = JOBS.pop(jid)
        if job.path and job.path.exists():
            job.path.unlink(missing_ok=True)


def start_job(items: list[dict], title: str | None) -> ZipJob:
    _cleanup()
    job = ZipJob(id=str(uuid.uuid4()), items=items, title=title or "guia", total=len(items))
    JOBS[job.id] = job
    asyncio.create_task(_run(job))
    return job


async def _run(job: ZipJob) -> None:
    workdir = Path(settings.zip_workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    path = workdir / f"{job.id}.zip"
    sem = asyncio.Semaphore(settings.zip_concurrency)
    results: dict[int, tuple[str, bytes]] = {}

    async def one(pos: int, item: dict) -> None:
        name = safe_filename(item.get("name") or f"seccion {pos + 1}")
        async with sem:
            job.current_name = name
            try:
                results[pos] = (name, await render_section_pdf(item["url"], name))
            except Exception as exc:
                log.warning("PDF fallido %s: %s", item.get("url"), exc)
                job.failed.append(name)
            finally:
                job.done += 1

    try:
        await asyncio.gather(*(one(i, it) for i, it in enumerate(job.items)))
        if not results:
            raise RuntimeError("No se pudo generar ningún PDF")
        used: set[str] = set()
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
            for pos in sorted(results):
                name, data = results[pos]
                fname = f"{name}.pdf"
                n = 2
                while fname in used:
                    fname = f"{name} ({n}).pdf"
                    n += 1
                used.add(fname)
                zf.writestr(fname, data)
        job.path = path
        job.status = "ready"
    except Exception as exc:
        job.status = "error"
        job.error = str(exc)
        if path.exists():
            os.unlink(path)


def get_job(job_id: str) -> ZipJob | None:
    return JOBS.get(job_id)


def zip_filename(job: ZipJob) -> str:
    return f"{safe_filename(job.title)}.zip"

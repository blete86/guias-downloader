# EliteGuías Downloader

Reconstrucción independiente de Emergent de **EliteGuías Downloader** (antes en `guias-gaming.preview.emergentagent.com`): busca guías de [eliteguias.com](https://www.eliteguias.com), muestra la ficha del juego (Metacritic, HowLongToBeat, tráiler, capturas) y descarga cada sección de la guía en PDF, o varias a la vez en un ZIP.

> **Uso privado.** El contenido de las guías pertenece a eliteguias.com y a los demás sitios enlazados.

- **Frontend:** React 19 · Vite 8 · Tailwind CSS 4 · TanStack Query · framer-motion · pdf.js · Radix UI
- **Backend:** Python · FastAPI · MongoDB (Motor) · WeasyPrint · BeautifulSoup
- Sin login, roles ni panel de administración (el original tampoco los tenía; ver `docs/AUDITORIA.md`).

## Documentación

| Documento | Contenido |
|---|---|
| [`docs/AUDITORIA.md`](docs/AUDITORIA.md) | Inventario completo: vistas, elementos, API, diseño, pruebas, pendientes y limitaciones |
| [`docs/BASE_DE_DATOS.md`](docs/BASE_DE_DATOS.md) | Colecciones de MongoDB |
| [`page.yml`](page.yml) | Descripción declarativa de la app — **reconstruido, no es el original** |
| `docs/capturas-original/`, `docs/capturas-reconstruccion/` | Capturas de referencia |

## Requisitos

- Python 3.11+ con las librerías de sistema de WeasyPrint (Pango). En Debian/Ubuntu: `sudo apt install libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz-subset0 fonts-dejavu-core`. En macOS: `brew install pango`.
- Node.js 20+.
- MongoDB 6+ (local, Docker o Atlas).

## Instalación y ejecución en local

```bash
# 1) MongoDB (si no lo tienes instalado)
docker run -d --name mongo -p 27017:27017 mongo:7

# 2) Backend
cd backend
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
uvicorn server:app --reload --port 8001

# 3) Frontend (en otra terminal)
cd frontend
npm install
cp .env.example .env
npm run dev          # http://localhost:3000  (redirige /api a localhost:8001)
```

La primera búsqueda tarda unos segundos porque descarga el índice de guías (27 páginas). Después queda guardado en MongoDB.

## Compilación

```bash
cd frontend && npm run build    # genera frontend/build/
npm run preview                 # sirve el build en :3000 con el proxy /api
```

## Pruebas

```bash
cd backend
pip install -r requirements-dev.txt
pytest -q                       # no necesitan red ni MongoDB (usan mongomock y HTML de ejemplo)
```

## Despliegue

### Docker Compose (recomendado)

```bash
docker compose up -d --build
# → http://localhost:8080
```

Levanta MongoDB, la API (`backend`, puerto interno 8001) y nginx con el frontend, que redirige `/api` al backend. Para un dominio propio, pon un proxy con HTTPS (Caddy, Traefik, nginx) delante del puerto 8080 y ajusta `CORS_ORIGINS`.

### Servicios separados

- **Backend:** cualquier plataforma con Docker (Render, Railway, Fly.io, un VPS…) usando `backend/Dockerfile`. Variables: `MONGO_URL`, `DB_NAME`, `CORS_ORIGINS`.
- **Frontend:** cualquier hosting estático (Netlify, Vercel, Cloudflare Pages) con `npm run build` y la carpeta `build/`. Define `VITE_BACKEND_URL=https://tu-api.ejemplo.com` antes de compilar, y configura la redirección de todas las rutas a `index.html`.

## Variables de entorno

| Variable | Dónde | Por defecto | Descripción |
|---|---|---|---|
| `MONGO_URL` | backend | `mongodb://localhost:27017` | Conexión a MongoDB |
| `DB_NAME` | backend | `eliteguias_downloader` | Nombre de la base de datos |
| `CORS_ORIGINS` | backend | `*` | Orígenes permitidos, separados por comas |
| `INDEX_TTL_HOURS` | backend | `168` | Horas antes de renovar el índice de guías |
| `ZIP_CONCURRENCY` | backend | `3` | PDF generados en paralelo por cada ZIP |
| `ZIP_TTL_MINUTES` | backend | `60` | Minutos que se guarda un ZIP generado |
| `VITE_BACKEND_URL` | frontend | *(vacío)* | URL del backend si está en otro dominio |
| `VITE_DEV_API_PROXY` | frontend | `http://localhost:8001` | Destino del proxy `/api` en desarrollo |

No subas archivos `.env` al repositorio: `.gitignore` ya los excluye.

## API

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/search?q=` | Sugerencias: `{results:[{name,url,slug}]}` |
| GET | `/api/game?url=&refresh=` | Ficha del juego (guardada en MongoDB; `refresh=true` la vuelve a descargar) |
| GET | `/api/pdf?url=&name=&inline=` | PDF de una sección |
| POST | `/api/pdf/zip/start` | `{items:[{url,name}], title}` → `{job_id}` |
| GET | `/api/pdf/zip/status/{job_id}` | `{status, total, done, current_name, error, failed}` |
| GET | `/api/pdf/zip/download/{job_id}` | Descarga del ZIP |

Documentación interactiva: `http://localhost:8001/docs`.

## Subir a GitHub

```bash
git init && git add . && git commit -m "EliteGuías Downloader: reconstrucción independiente"
git branch -M main
git remote add origin https://github.com/<usuario>/eliteguias-downloader.git
git push -u origin main
```

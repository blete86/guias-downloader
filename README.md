# Guías Downloader

Aplicación web progresiva (**PWA**) 100 % serverless alojada en **GitHub Pages** (`guias-downloader`) con almacenamiento local en **IndexedDB**. Permite buscar guías de videojuegos (+1300 títulos) en tiempo real, consultar puntuación de Metacritic, duración en HowLongToBeat, gameplay y galería, y descargar las secciones como **PDFs individuales en ZIP** o **unidas en un único PDF A4 continuo y vectorial** listo para imprimir.

## Características principales

- **Sin servidores (100 % navegador):** Desplegable directamente en GitHub Pages mediante GitHub Actions (`.github/workflows/deploy.yml`).
- **Buscador instantáneo híbrido:** Índice estático pregenerado en cada despliegue (`public/guides-index.json`) con respaldo dinámico inmediato por letra en cliente y caché en RAM + IndexedDB.
- **Almacenamiento local IndexedDB (`guias_downloader_db`):** Guarda localmente el índice de guías, fichas de juegos, PDFs generados y preferencias.
- **PWA instalable:** Manifiesto web, iconos dedicados y Service Worker (`sw.js`) con soporte offline.
- **Unión inteligente de PDFs para impresión:**
  - Ventana emergente al pulsar descarga múltiple para elegir entre **Unir en un único PDF** o **De forma individual (ZIP)**.
  - Revisión previa obligatoria que detiene y avisa ante apartados vacíos, con «Contenido no disponible.», huecos en la numeración `1..N` o números duplicados.
  - Análisis de bandas a 144 DPI, protección de imágenes indivisibles, eliminación de cabeceras repetidas, huecos `<= 12 pt`, texto 100 % vectorial mediante Form XObjects recortados, numeración en el pie, índice de marcadores (*Outlines*), verificación de `0` palabras perdidas y división automática por páginas pares si supera 30 MB.

## Desarrollo en local

```bash
npm install
npm run preindex   # opcional: pregenera public/guides-index.json
npm run dev        # http://localhost:3000
```

## Despliegue en GitHub Pages

1. Sube el contenido de esta carpeta al repositorio **`guias-downloader`** en GitHub.
2. En **Settings → Pages → Build and deployment**, selecciona **Source: GitHub Actions**.
3. Cada `push` a `main` ejecutará `.github/workflows/deploy.yml`, pregenerará el índice de guías y publicará la app en `https://<tu-usuario>.github.io/guias-downloader/`.

## Sincronización Cifrada PC ↔ Móvil (Cloudflare Worker + KV + AES-256-GCM)

- **Doble Cerradura Zero-Knowledge:**
  1. **Cerradura 1 (Cloudflare Edge):** Cabecera `X-Sync-Token` validada en tiempo constante contra tu secreto `SYNC_SECRET`.
  2. **Cerradura 2 (Dispositivo Local):** Derivación `PBKDF2-SHA256` (250.000 iteraciones) + cifrado autenticado `AES-256-GCM` con `salt` e `IV` aleatorios en cada subida. Tu Contraseña Maestra jamás sale de tu navegador y Cloudflare KV (`GUIAS_KV`) solo almacena texto cifrado indescifrable.
- **Fusión Inteligente Bidireccional (*Smart Merge*) + Copia Previa KV:** Sincroniza tus favoritos, progreso de lectura por capítulos, trofeos completados, portadas personalizadas, ajustes manuales de Metacritic/HLTB y opcionalmente tu clave de SteamGridDB.

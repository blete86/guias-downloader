import axios from "axios";

// Mismo origen por defecto (/api). Para un backend en otro dominio: VITE_BACKEND_URL=https://api.ejemplo.com
const BACKEND_URL = (import.meta.env.VITE_BACKEND_URL || "").replace(/\/$/, "");
export const API = `${BACKEND_URL}/api`;

const http = axios.create({ baseURL: API, timeout: 120000 });

export async function searchGames(q) {
  const { data } = await http.get("/search", { params: { q } });
  return data.results || [];
}

export async function getGame(url, refresh = false) {
  const { data } = await http.get("/game", { params: { url, refresh } });
  return data;
}

export async function fetchPdfBlob(url, name, inline = false) {
  const { data } = await http.get("/pdf", {
    params: { url, name, inline },
    responseType: "blob",
    timeout: 180000,
  });
  return data;
}

export async function startZip(items, title) {
  const { data } = await http.post("/pdf/zip/start", { items, title });
  return data.job_id;
}

export async function zipStatus(jobId) {
  const { data } = await http.get(`/pdf/zip/status/${jobId}`);
  return data;
}

export function zipDownloadUrl(jobId) {
  return `${API}/pdf/zip/download/${jobId}`;
}

export function triggerDownload(href, filename) {
  const a = document.createElement("a");
  a.href = href;
  if (filename !== undefined) a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function apiErrorMessage(err) {
  return err?.response?.data?.detail || err?.message || "Error inesperado";
}

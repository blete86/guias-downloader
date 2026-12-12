#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.resolve(__dirname, "../public/guides-index.json");
const BASE = "https://www.eliteguias.com";
const LETTERS = ["0", ..."abcdefghijklmnopqrstuvwxyz".split("")];

function normalize(text) {
  return (text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&ntilde;/g, "ñ")
    .replace(/&Ntilde;/g, "Ñ")
    .replace(/&aacute;/g, "á")
    .replace(/&eacute;/g, "é")
    .replace(/&iacute;/g, "í")
    .replace(/&oacute;/g, "ó")
    .replace(/&uacute;/g, "ú")
    .replace(/&Aacute;/g, "Á")
    .replace(/&Eacute;/g, "É")
    .replace(/&Iacute;/g, "Í")
    .replace(/&Oacute;/g, "Ó")
    .replace(/&Uacute;/g, "Ú")
    .replace(/&uuml;/g, "ü")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function decodeBuffer(buf) {
  const utf8 = new TextDecoder("utf-8").decode(buf);
  return utf8.includes("\uFFFD") ? new TextDecoder("windows-1252").decode(buf) : utf8;
}

async function fetchLetter(letter) {
  const pageUrl = `${BASE}/guias/${letter}/guias_${letter}.php`;
  const res = await fetch(pageUrl, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
      "Accept-Language": "es-ES,es;q=0.9",
    },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} en ${pageUrl}`);
  const html = decodeBuffer(await res.arrayBuffer());
  const entries = [];
  const re = /<a\b[^>]*class=["'][^"']*\blist\b[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const rawHref = m[1].trim();
    const rawText = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    const fullUrl = new URL(rawHref, pageUrl).href;
    if (!rawText || !fullUrl.endsWith(".php")) continue;
    const slug = new URL(fullUrl).pathname.split("/").pop().replace(/\.php$/, "");
    entries.push({ name: rawText, url: fullUrl, slug, norm: normalize(rawText) });
  }
  return entries;
}

async function main() {
  try {
    const map = new Map();
    for (let i = 0; i < LETTERS.length; i += 6) {
      const results = await Promise.allSettled(LETTERS.slice(i, i + 6).map(fetchLetter));
      for (const r of results) {
        if (r.status === "fulfilled") {
          for (const item of r.value) map.set(item.url, item);
        }
      }
    }
    const list = Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, "es"));
    if (list.length > 0) {
      await fs.writeFile(OUT_FILE, JSON.stringify(list), "utf-8");
      console.log(`[build-index] ${list.length} guías indexadas.`);
    }
  } catch (err) {
    console.warn("[build-index] Fallback a indexación en cliente:", err.message);
  }
}

main();

import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs) {
  return twMerge(clsx(inputs));
}

export function normalize(text) {
  return (text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function slugify(text) {
  return normalize(text).replace(/\s+/g, "-");
}

const BAD_FILENAME = /[\\/:*?"<>|\x00-\x1f]+/g;

export function safeFilename(name, maxLen = 150) {
  const cleaned = (name || "")
    .replace(BAD_FILENAME, " ")
    .replace(/^\s+|\s+$|^[.\s]+|[.\s]+$/g, "")
    .replace(/\s+/g, " ");
  return (cleaned || "seccion").slice(0, maxLen).replace(/[.\s]+$/g, "");
}

export function numOf(filename) {
  const base = (filename || "").split("/").pop().replace(/\.pdf$/i, "");
  const m = base.match(/^(\d+)\s*-\s*/);
  return m ? parseInt(m[1], 10) : null;
}

// Equivalencia bidireccional números romanos <-> arábigos para videojuegos (I..XX <-> 1..20)
export const ROMAN_TO_ARABIC = {
  i: "1", ii: "2", iii: "3", iv: "4", v: "5",
  vi: "6", vii: "7", viii: "8", ix: "9", x: "10",
  xi: "11", xii: "12", xiii: "13", xiv: "14", xv: "15",
  xvi: "16", xvii: "17", xviii: "18", xix: "19", xx: "20",
};

const ARABIC_TO_ROMAN = Object.fromEntries(
  Object.entries(ROMAN_TO_ARABIC).map(([r, a]) => [a, r]),
);

export const SEARCH_CONNECTORS = new Set([
  "y", "e", "and", "the", "of", "de", "del", "la", "el", "los", "las", "a",
]);

// Palabras clave que distinguen remakes, reimaginaciones y ediciones modernas de sus originales clásicos
export const EDITION_KEYWORDS = new Set([
  "remake",
  "reimagined",
  "remaster",
  "remastered",
  "hd2d",
  "rebirth",
  "reload",
  "reloaded",
  "delta",
  "definitive",
  "royal",
  "intergrade",
  "integrade",
  "resurrected",
  "reforged",
  "pixel",
  "collection",
  "trilogy",
  "1st",
  "vengeance",
]);

export function canonicalToken(tok) {
  if (!tok) return "";
  return ROMAN_TO_ARABIC[tok] || tok;
}

export function isNumeralToken(tok) {
  if (!tok) return false;
  return tok in ROMAN_TO_ARABIC || tok in ARABIC_TO_ROMAN || /^\d+$/.test(tok);
}

/**
 * Convierte un título en tokens canónicos unificando "hd 2d" / "hd-2d" -> "hd2d"
 * y números romanos -> arábigos ("vii" -> "7", "i" -> "1", "ii" -> "2").
 */
export function tokenizeGameTitle(text, { dropConnectors = false } = {}) {
  const raw = normalize(text).split(/\s+/).filter(Boolean);
  const merged = [];
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] === "hd" && raw[i + 1] === "2d") {
      merged.push("hd2d");
      i += 1;
      continue;
    }
    merged.push(canonicalToken(raw[i]));
  }
  if (!dropConnectors) return merged;
  const filtered = merged.filter((t) => !SEARCH_CONNECTORS.has(t));
  return filtered.length > 0 ? filtered : merged;
}

export function extractEditionTokens(text) {
  const toks = tokenizeGameTitle(text, { dropConnectors: false });
  const out = new Set();
  for (const t of toks) {
    if (EDITION_KEYWORDS.has(t)) out.add(t);
    if (t === "hd" || t === "2d") out.add(t);
  }
  return Array.from(out);
}

export function extractNumeralTokens(text) {
  const toks = tokenizeGameTitle(text, { dropConnectors: false });
  return Array.from(new Set(toks.filter((t) => /^\d+$/.test(t) && Number(t) <= 30)));
}

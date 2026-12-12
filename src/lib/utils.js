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

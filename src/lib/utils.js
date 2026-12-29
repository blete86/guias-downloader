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

const CANONICAL_MONTHS_ES = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];

const RELEASE_MONTH_LOOKUP = {
  ene: 0, enero: 0, jan: 0, january: 0,
  feb: 1, febrero: 1, february: 1,
  mar: 2, marzo: 2, march: 2,
  abr: 3, abril: 3, apr: 3, april: 3,
  may: 4, mayo: 4,
  jun: 5, junio: 5, june: 5,
  jul: 6, julio: 6, july: 6,
  ago: 7, agosto: 7, aug: 7, august: 7,
  sep: 8, sept: 8, septiembre: 8, setiembre: 8, september: 8,
  oct: 9, octubre: 9, october: 9,
  nov: 10, noviembre: 10, november: 10,
  dic: 11, diciembre: 11, dec: 11, december: 11,
};

function mapSinglePlatformToken(rawPart = "") {
  const clean = String(rawPart || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];

  if (/\b(?:ps4|playstation\s*4)\s*(?:&|\/|y|and)\s*(?:ps5|playstation\s*5)\b/i.test(clean)) {
    return ["PlayStation 4", "PlayStation 5"];
  }
  if (/\b(?:ps5|playstation\s*5)\s*(?:&|\/|y|and)\s*(?:ps4|playstation\s*4)\b/i.test(clean)) {
    return ["PlayStation 5", "PlayStation 4"];
  }

  const low = clean
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

  if (/^(?:ps\s*vr\s*2|psvr\s*2|playstation\s*vr\s*2)$/i.test(low)) return ["PlayStation VR2"];
  if (/^(?:ps\s*vr|psvr|playstation\s*vr)$/i.test(low)) return ["PlayStation VR"];
  if (/^(?:ps5|playstation\s*5|play\s*5|sony\s+playstation\s*5)$/i.test(low)) return ["PlayStation 5"];
  if (/^(?:ps4|playstation\s*4|play\s*4|ps4\s+pro|sony\s+playstation\s*4)$/i.test(low)) return ["PlayStation 4"];
  if (/^(?:ps3|playstation\s*3|play\s*3|sony\s+playstation\s*3)$/i.test(low)) return ["PlayStation 3"];
  if (/^(?:ps2|playstation\s*2|play\s*2|sony\s+playstation\s*2)$/i.test(low)) return ["PlayStation 2"];
  if (/^(?:ps1|psx|psone|ps\s*one|playstation\s*1|playstation|sony\s+playstation)$/i.test(low)) return ["PlayStation"];
  if (/^(?:ps\s*vita|psvita|vita|playstation\s*vita)$/i.test(low)) return ["PlayStation Vita"];
  if (/^(?:psp|playstation\s*portable)$/i.test(low)) return ["PlayStation Portable"];

  if (/^(?:switch\s*2|nintendo\s+switch\s*2|ns2)$/i.test(low)) return ["Nintendo Switch 2"];
  if (/^(?:switch|nintendo\s+switch|ns|nsw)$/i.test(low)) return ["Nintendo Switch"];
  if (/^(?:wii\s*u|nintendo\s+wii\s*u)$/i.test(low)) return ["Nintendo Wii U"];
  if (/^(?:wii|nintendo\s+wii)$/i.test(low)) return ["Nintendo Wii"];
  if (/^(?:new\s+nintendo\s+3ds|new\s+3ds|3ds|nintendo\s+3ds|2ds)$/i.test(low)) return ["Nintendo 3DS"];
  if (/^(?:nds|ds|nintendo\s+ds|dsi)$/i.test(low)) return ["Nintendo DS"];
  if (/^(?:gcn|ngc|gamecube|game\s+cube|nintendo\s+gamecube)$/i.test(low)) return ["Nintendo GameCube"];
  if (/^(?:n64|nintendo\s*64)$/i.test(low)) return ["Nintendo 64"];
  if (/^(?:snes|super\s+nintendo(?:\s+entertainment\s+system)?|super\s+nes)$/i.test(low)) return ["Super Nintendo"];
  if (/^(?:nes|nintendo\s+entertainment\s+system)$/i.test(low)) return ["Nintendo Entertainment System"];
  if (/^(?:gba|game\s*boy\s+advance)$/i.test(low)) return ["Game Boy Advance"];
  if (/^(?:gbc|game\s*boy\s+color)$/i.test(low)) return ["Game Boy Color"];
  if (/^(?:gb|game\s*boy)$/i.test(low)) return ["Game Boy"];

  if (
    /^(?:xbox\s+series\s*x\s*[\/|\-]\s*s|xbox\s+series\s*x\|s|xbox\s+series\s*x\/s|xbox\s+series\s*x|xbox\s+series\s*s|xbox\s+series|xsx|xss|xsx\/s)$/i.test(
      low,
    )
  ) {
    return ["Xbox Series X/S"];
  }
  if (/^(?:xbox\s+one|xb1|xone|xbox\s+one\s+x|xbox\s+one\s+s)$/i.test(low)) return ["Xbox One"];
  if (/^(?:xbox\s*360|x360)$/i.test(low)) return ["Xbox 360"];
  if (/^(?:xbox|microsoft\s+xbox)$/i.test(low)) return ["Xbox"];

  if (/^(?:pc|microsoft\s+windows|windows|win|pc\s*\(windows\)|steam|epic\s+games)$/i.test(low)) return ["PC"];
  if (/^(?:mac|macos|mac\s*os|os\s*x|apple\s+mac|macintosh)$/i.test(low)) return ["macOS"];
  if (/^(?:linux|gnu\/linux|steam\s*os|steamos)$/i.test(low)) return ["Linux"];
  if (/^(?:ios|iphone|ipad|ipados)$/i.test(low)) return ["iOS"];
  if (/^(?:android|google\s+play)$/i.test(low)) return ["Android"];
  if (/^(?:stadia|google\s+stadia)$/i.test(low)) return ["Google Stadia"];
  if (/^(?:dreamcast|sega\s+dreamcast)$/i.test(low)) return ["Sega Dreamcast"];
  if (/^(?:mega\s*drive|sega\s+mega\s*drive|genesis|sega\s+genesis)$/i.test(low)) return ["Sega Mega Drive"];
  if (/^(?:saturn|sega\s+saturn)$/i.test(low)) return ["Sega Saturn"];

  return [clean];
}

export function unifyPlatformDisplay(rawPlatform) {
  if (rawPlatform === null || rawPlatform === undefined) return null;
  let str = String(rawPlatform).trim();
  if (!str || str === "--") return null;

  str = str.replace(/Xbox\s+Series\s*X\s*[\/|\-]\s*S/gi, "Xbox Series X__SLASH__S");

  const rawParts = str
    .split(/,|;|\s+\/\s+|(?<!Series\sX)\/(?!S)|\s+\|\s+|\s+&\s+|\s+y\s+(?=(?:PS|PlayStation|Xbox|Switch|Nintendo|PC|Windows|Mac|Linux|iOS|Android)\b)/i)
    .map((p) => p.replace(/Xbox Series X__SLASH__S/g, "Xbox Series X/S").trim())
    .filter(Boolean);

  const seen = new Set();
  const unified = [];
  for (const part of rawParts) {
    const mappedList = mapSinglePlatformToken(part);
    for (const item of mappedList) {
      const key = item.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        unified.push(item);
      }
    }
  }

  return unified.length > 0 ? unified.join(", ") : str;
}

export function unifyReleaseDateDisplay(rawRelease) {
  if (rawRelease === null || rawRelease === undefined) return null;
  const orig = String(rawRelease).replace(/\s+/g, " ").trim();
  if (!orig || orig === "--") return null;

  const clean = orig
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const isoM = clean.match(/^\b(19\d{2}|20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])(?:\b|t)/);
  if (isoM) {
    return `${Number(isoM[3])} ${CANONICAL_MONTHS_ES[Number(isoM[2]) - 1]} ${Number(isoM[1])}`;
  }

  const dmyNumM = clean.match(/^\b(0?[1-9]|[12]\d|3[01])[-/.](0?[1-9]|1[0-2])[-/.](19\d{2}|20\d{2})\b/);
  if (dmyNumM) {
    return `${Number(dmyNumM[1])} ${CANONICAL_MONTHS_ES[Number(dmyNumM[2]) - 1]} ${Number(dmyNumM[3])}`;
  }

  const dmyTextM = clean.match(
    /\b(0?[1-9]|[12]\d|3[01])\s*(?:de\s+|st\s+|nd\s+|rd\s+|th\s+)?([a-z]{3,12})\.?[,]?\s*(?:de\s+|del\s+)?(19\d{2}|20\d{2})\b/,
  );
  if (dmyTextM) {
    const mKey = dmyTextM[2].replace(/\.$/, "");
    const mIdx = RELEASE_MONTH_LOOKUP[mKey] ?? RELEASE_MONTH_LOOKUP[mKey.slice(0, 3)];
    if (mIdx !== undefined) {
      return `${Number(dmyTextM[1])} ${CANONICAL_MONTHS_ES[mIdx]} ${Number(dmyTextM[3])}`;
    }
  }

  const mdyTextM = clean.match(
    /\b([a-z]{3,12})\.?\s+(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?[,]?\s+(19\d{2}|20\d{2})\b/,
  );
  if (mdyTextM) {
    const mKey = mdyTextM[1].replace(/\.$/, "");
    const mIdx = RELEASE_MONTH_LOOKUP[mKey] ?? RELEASE_MONTH_LOOKUP[mKey.slice(0, 3)];
    if (mIdx !== undefined) {
      return `${Number(mdyTextM[2])} ${CANONICAL_MONTHS_ES[mIdx]} ${Number(mdyTextM[3])}`;
    }
  }

  const myTextM = clean.match(/^([a-z]{3,12})\.?[,]?\s*(?:de\s+|del\s+)?(19\d{2}|20\d{2})$/);
  if (myTextM) {
    const mKey = myTextM[1].replace(/\.$/, "");
    const mIdx = RELEASE_MONTH_LOOKUP[mKey] ?? RELEASE_MONTH_LOOKUP[mKey.slice(0, 3)];
    if (mIdx !== undefined) {
      return `${CANONICAL_MONTHS_ES[mIdx]} ${Number(myTextM[2])}`;
    }
  }

  if (/^(?:19\d{2}|20\d{2})$/.test(clean)) {
    return clean;
  }

  return orig;
}

const NO_VOICES_RE =
  /^(?:sin\s+voces|sin\s+doblaje|sin\s+audio(?:\s+de\s+voz)?|no\s+tiene(?:\s+voces)?|ninguno|none|n\/a|no\s+voice(?:s|\s+acting)?|text\s+only|solo\s+texto)$/i;

function mapSingleLanguageToken(rawToken = "") {
  const clean = String(rawToken || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\*+/g, "")
    .replace(/\((?:solo\s+texto|text\s+only|full\s+audio|audio\s+completo|interfaz|subt[ií]tulos)\)/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[,;:|\-–—]+|[,;:|\-–—]+$/g, "")
    .trim();

  if (!clean || clean === "--" || clean === "—") return null;
  if (NO_VOICES_RE.test(clean)) return "__NO_VOICES__";

  const low = clean
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

  if (
    /(?:espanol|spanish|es\b).*(?:latino|hispanoam|latam|america\s+latina|latin\s+america|mexico|419)/i.test(low) ||
    /^(?:es[-_]?(?:419|mx|ar|cl|co)|latam\s+spanish|latin\s+american\s+spanish)$/i.test(low)
  ) {
    return "Español (Latinoamérica)";
  }
  if (
    /^(?:espanol(?:\s*(?:de|\-|\()\s*espana\)?)?|castellano|spanish(?:\s*(?:\-|\()\s*spain\)?)?|es[-_]?es|spa|es)$/i.test(
      low,
    ) ||
    /(?:espanol|spanish).*(?:espana|spain|castellano)/i.test(low)
  ) {
    return "Español (España)";
  }

  if (/^(?:ingles|english|en(?:[-_][a-z]{2})?|eng)$/i.test(low)) return "Inglés";
  if (/^(?:japones|japanese|ja(?:[-_][a-z]{2})?|jpn|jp)$/i.test(low)) return "Japonés";
  if (/^(?:frances|french|fr(?:[-_][a-z]{2})?|fra|fre)$/i.test(low)) return "Francés";
  if (/^(?:italiano|italian|it(?:[-_][a-z]{2})?|ita)$/i.test(low)) return "Italiano";
  if (/^(?:aleman|german|de(?:[-_][a-z]{2})?|deu|ger)$/i.test(low)) return "Alemán";

  if (/(?:portugues|portuguese).*(?:brasil|brazil)|^pt[-_]?br$/i.test(low)) return "Portugués (Brasil)";
  if (/^(?:portugues(?:\s*(?:de|\-|\()\s*portugal\)?)?|portuguese(?:\s*(?:\-|\()\s*portugal\)?)?|pt(?:[-_]?pt)?|por)$/i.test(low)) {
    return "Portugués";
  }

  if (/^(?:ruso|russian|ru(?:[-_][a-z]{2})?|rus)$/i.test(low)) return "Ruso";
  if (/^(?:coreano|korean|ko(?:[-_][a-z]{2})?|kor|kr)$/i.test(low)) return "Coreano";

  if (/(?:chino|chinese).*(?:simplificado|simplified)|^zh[-_]?(?:cn|hans)$/i.test(low)) return "Chino simplificado";
  if (/(?:chino|chinese).*(?:tradicional|traditional)|^zh[-_]?(?:tw|hk|hant)$/i.test(low)) return "Chino tradicional";
  if (/^(?:chino|chinese|zh|zho|chi)$/i.test(low)) return "Chino";

  if (/^(?:polaco|polish|pl(?:[-_][a-z]{2})?|pol)$/i.test(low)) return "Polaco";
  if (/^(?:arabe|arabic|ar(?:[-_][a-z]{2})?|ara)$/i.test(low)) return "Árabe";
  if (/^(?:neerlandes|holandes|dutch|nl(?:[-_][a-z]{2})?|nld|dut)$/i.test(low)) return "Neerlandés";
  if (/^(?:turco|turkish|tr(?:[-_][a-z]{2})?|tur)$/i.test(low)) return "Turco";
  if (/^(?:checo|czech|cs|ces|cze)$/i.test(low)) return "Checo";
  if (/^(?:hungaro|hungarian|hu|hun)$/i.test(low)) return "Húngaro";
  if (/^(?:sueco|swedish|sv|swe)$/i.test(low)) return "Sueco";
  if (/^(?:noruego|norwegian|no|nb|nn|nor)$/i.test(low)) return "Noruego";
  if (/^(?:danes|danish|da|dan)$/i.test(low)) return "Danés";
  if (/^(?:fines|finlandes|finnish|fi|fin)$/i.test(low)) return "Finés";
  if (/^(?:griego|greek|el|ell|gre)$/i.test(low)) return "Griego";
  if (/^(?:tailandes|thai|th|tha)$/i.test(low)) return "Tailandés";
  if (/^(?:vietnamita|vietnamese|vi|vie)$/i.test(low)) return "Vietnamita";
  if (/^(?:indonesio|indonesian|id|ind)$/i.test(low)) return "Indonesio";
  if (/^(?:ucraniano|ukrainian|uk|ukr)$/i.test(low)) return "Ucraniano";
  if (/^(?:catalan|catala|ca|cat)$/i.test(low)) return "Catalán";
  if (/^(?:euskera|vasco|basque|eu|eus)$/i.test(low)) return "Euskera";
  if (/^(?:gallego|galician|gl|glg)$/i.test(low)) return "Gallego";
  if (/^(?:hindi|hi|hin)$/i.test(low)) return "Hindi";

  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export function unifyLanguagesDisplay(rawLangs, { isVoices = false } = {}) {
  if (rawLangs === null || rawLangs === undefined) return null;

  const rawList = Array.isArray(rawLangs)
    ? rawLangs.map((x) => String(x || ""))
    : [String(rawLangs)];

  const joined = rawList.join(", ").trim();
  if (!joined || joined === "--" || joined === "—") return null;

  const withoutLegend = joined
    .split(/<br\s*\/?>/i)[0]
    .replace(/\*\s*idiomas\s+con\s+localizaci[oó]n\s+de\s+audio.*$/i, "")
    .replace(/\*\s*languages\s+with\s+full\s+audio\s+support.*$/i, "")
    .trim();

  if (NO_VOICES_RE.test(withoutLegend)) {
    return isVoices ? "Sin voces" : null;
  }

  const tokens = withoutLegend
    .split(/,|;|\s+\|\s+|\s+\/\s+|\n+/)
    .flatMap((chunk) => chunk.split(/\s+y\s+(?=[A-ZÁÉÍÓÚÑa-záéíóúñ]{3,})/i))
    .map((t) => t.trim())
    .filter(Boolean);

  const seen = new Set();
  const unified = [];
  let sawNoVoices = false;

  for (const tok of tokens) {
    const mapped = mapSingleLanguageToken(tok);
    if (!mapped) continue;
    if (mapped === "__NO_VOICES__") {
      sawNoVoices = true;
      continue;
    }
    const key = mapped.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unified.push(mapped);
    }
  }

  if (unified.length === 0) {
    return sawNoVoices && isVoices ? "Sin voces" : null;
  }

  // Si tiene "Español (España)", ponerlo siempre como primera opción escrita
  const spainIdx = unified.findIndex((l) => l === "Español (España)");
  if (spainIdx > 0) {
    const [spainItem] = unified.splice(spainIdx, 1);
    unified.unshift(spainItem);
  }

  return unified.join(", ");
}

const NINTENDO_PLATFORM_RE =
  /\b(?:nintendo|switch(?:\s*2)?|wii(?:\s*u)?|3ds|new\s+3ds|2ds|gamecube|game\s*boy(?:\s+advance|\s+color)?|\bgba\b|\bgbc\b|\bnds\b|\bds\b|\bn64\b|\bsnes\b|super\s+nintendo|\bnes\b|famicom)\b/i;

const NON_NINTENDO_PLATFORM_RE =
  /\b(?:playstation|\bps[1-5]\b|\bpsp\b|\bps\s*vita\b|\bps\s*vr2?\b|xbox|\bpc\b|windows|steam|macos|\bmac\b|linux|\bios\b|iphone|ipad|android|stadia|dreamcast|mega\s*drive|genesis|saturn)\b/i;

const NINTENDO_EXCLUSIVE_FRANCHISE_FALLBACK_RE =
  /\b(?:the\s+legend\s+of\s+zelda|\bzelda\s*:|super\s+mario|mario\s+kart|mario\s+party|mario\s+&\s+luigi|paper\s+mario|luigi'?s\s+mansion|princess\s+peach|donkey\s+kong|metroid|xenoblade\s+chronicles|fire\s+emblem|splatoon|pikmin|animal\s+crossing|kirby|bayonetta\s+[23]|astral\s+chain|advance\s+wars|wario\s*ware|warioland|f-zero|star\s+fox|kid\s+icarus|yoshi'?s|ring\s+fit\s+adventure|arms\b|pokemon\s+(?:escarlata|purpura|scarlet|violet|leyendas|legends|espada|escudo|sword|shield|diamante|perla|lets\s+go|arceus|z-a|sol|luna|ultrasol|ultraluna|x\b|y\b|rubi|zafiro|blanco|negro|platino|oro|plata|rojo|azul|amarillo))\b/i;

export function hasNintendoPlatform(rawPlatform = "") {
  const clean = normalize(String(rawPlatform || ""));
  if (!clean) return false;
  return NINTENDO_PLATFORM_RE.test(clean);
}

/**
 * Devuelve true cuando un juego pertenece exclusivamente a consolas de Nintendo
 * (Switch, Switch 2, Wii U, 3DS, etc.) y NO sale en PlayStation, Xbox, PC ni móviles.
 */
export function isNintendoExclusiveGame(gameOrItem) {
  if (!gameOrItem) return false;
  const rawPlat = String(gameOrItem.platform || "").trim();
  if (rawPlat && rawPlat !== "--" && rawPlat !== "—") {
    const cleanPlat = normalize(rawPlat);
    const hasNint = NINTENDO_PLATFORM_RE.test(cleanPlat);
    const hasOther = NON_NINTENDO_PLATFORM_RE.test(cleanPlat);
    if (hasNint && !hasOther) return true;
    if (hasOther) return false;
  }

  // Respaldo solo cuando aún no se ha cargado el campo platform: detectar sagas exclusivas de consola Nintendo
  const rawTitle = normalize(String(gameOrItem.title || gameOrItem.name || ""));
  if (!rawTitle) return false;
  if (/\b(?:pokemon\s+go|pokemon\s+unite|pokemon\s+masters|super\s+mario\s+run|mario\s+kart\s+tour|fire\s+emblem\s+heroes|animal\s+crossing\s+pocket\s+camp)\b/i.test(rawTitle)) {
    return false;
  }
  return NINTENDO_EXCLUSIVE_FRANCHISE_FALLBACK_RE.test(rawTitle);
}

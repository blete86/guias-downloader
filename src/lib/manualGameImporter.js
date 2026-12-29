import { normalizeSpecsObject } from "./trofeosPsn";
/**
 * Gestor de Actualización e Importación Manual de Fichas mediante Plantilla JSON (Modo Individual + Modo Listado Múltiple).
 *
 * Características:
 *  - Soporta Modo Individual (1 juego, pudiendo aplicarlo sobre un juego elegido del desplegable de Jugando/Favoritos o crearlo si es nuevo)
 *    y Modo Listado Múltiple (`games: [...]` o array JSON directo `[...]`) creando/actualizando cada juego individualmente.
 *  - Marca automáticamente CADA juego importado/actualizado en Favoritos (`saveFavorite`) y blinda sus datos (`manual_json_override: true`,
 *    `manual_override: true`) para que jamás caduquen ni sean sobrescritos por recargas automáticas.
 *  - Devuelve un registro de validación detallado (logs con niveles OK / WARN / ERR) para diagnosticar al instante cualquier campo.
 */
import {
  getAllFavorites,
  getAllGuidesIndex,
  getAllPlaying,
  getCachedGame,
  getCachedTrophies,
  getGameProgress,
  getPlaying,
  saveCachedGame,
  saveCachedTrophies,
  saveGameProgress,
  saveFavorite,
  savePlaying,
} from "./db";
import { extractYoutubeIdFromUrl } from "./scrapers";
import { scheduleAutoCloudSync } from "./cloudSync";
import { queryClient } from "./queryClient";
import { APP_VERSION } from "./appLogger";
import { normalize, unifyLanguagesDisplay, unifyPlatformDisplay, unifyReleaseDateDisplay } from "./utils";

export function buildSingleGameRequestTemplate(prefillName = "") {
  return {
    _instrucciones_para_ia: "INSTRUCCIONES OBLIGATORIAS PARA CUALQUIER IA (SIN CONTEXTO PREVIO): El usuario te adjunta este archivo para alimentar su app PWA 'Guías Downloader'. NO pidas aclaraciones ni expliques el código. Busca información real y verificada en internet (si el juego aún no se ha lanzado o no tiene lista oficial confirmada de trofeos, indícalo claramente en 'notas_verificacion' y NUNCA inventes nombres de trofeos ni URLs falsas; usa null cuando no exista dato real). REGLAS ESTRICTAS DE FORMATO:\n1) CAMPO 'platform' (NOMBRES COMPLETOS UNIFICADOS): Escribe SIEMPRE los nombres oficiales completos de cada consola/sistema separados por comas: \"PlayStation 5\", \"PlayStation 4\", \"PlayStation 3\", \"Nintendo Switch\", \"Nintendo Switch 2\", \"Xbox Series X/S\", \"Xbox One\", \"PC\", \"macOS\", \"iOS\", \"Android\" (PROHIBIDO usar abreviaturas como \"PS5\", \"PS4\" o \"Switch\").\n2) CAMPO 'release' (DÍA, MES ESCRITO Y AÑO): Escribe SIEMPRE la fecha de lanzamiento en el formato exacto \"Día Mes Año\" con el mes en español con mayúscula inicial y sin \"de\" (ejemplo exacto: \"19 Diciembre 1986\"). Si solo se conoce mes y año pon \"Diciembre 1986\", y si no hay fecha anunciada pon null.\n3) CAMPOS 'voices_languages' Y 'text_languages' (IDIOMAS DE VOCES Y TEXTO): Escribe los idiomas oficiales confirmados de voces/doblaje ('voices_languages') y de texto/subtítulos/interfaz ('text_languages') en español separados por comas (ej. \"Español (España), Inglés, Japonés\"). REGLA OBLIGATORIA: Cuando el juego incluya español de España, \"Español (España)\" DEBE aparecer escrito SIEMPRE en primera posición. Si el juego no tiene voces habladas en ningún idioma, pon \"Sin voces\" en 'voices_languages'.\n4) TROFEOS PERDIBLES Y ONLINE: Verifica qué trofeos son PERDIBLES (missable) y añádeles obligatoriamente \"Perdible\" en su array \"tags\" (\"tags\": [\"Perdible\"]), indicando el total en \"specs.missableTrophies\". Si un trofeo requiere funciones online/multijugador añade \"Online\" en \"tags\".\n5) TROFEOS DE DLC / EXPANSIONES: Incluye todos los trofeos del juego base con \"dlcGroup\": null. Si tiene DLCs/expansiones con trofeos en PlayStation, inclúyelos al final poniendo en \"dlcGroup\" el nombre oficial limpio de cada DLC.\nDevuelve SIEMPRE un archivo .JSON descargable (o bloque JSON limpio) con esta estructura exacta:\n{\n  \"schema\": \"guias-downloader-manual-ficha-v1\",\n  \"templateVersion\": \"v64\",\n  \"mode\": \"single\",\n  \"notas_verificacion\": \"...\",\n  \"game\": {\n    \"title\": \"Título en español\",\n    \"english_title\": \"Official English Title\",\n    \"platform\": \"PlayStation 5, PlayStation 4, Nintendo Switch, Xbox Series X/S, PC\",\n    \"developer\": \"Estudio desarrollador\",\n    \"publisher\": \"Editora / Distribuidora\",\n    \"release\": \"19 Diciembre 1986\",\n    \"voices_languages\": \"Español (España), Inglés, Japonés\",\n    \"text_languages\": \"Español (España), Inglés, Francés, Italiano, Alemán, Japonés\",\n    \"cover_art\": \"https://... (URL HTTPS real vertical HD verificada, o null)\",\n    \"metacritic_score\": null,\n    \"metacritic_link\": null,\n    \"hltb\": { \"main\": null, \"main_extra\": null, \"completionist\": null },\n    \"youtube_url\": \"https://... (URL real de gameplay en español, o null)\",\n    \"screenshots\": [\"https://... (hasta 9 URLs HTTPS horizontales 16:9 reales in-game, sin ytimg.com)\"],\n    \"trophiesData\": {\n      \"consoleBadge\": \"PS5\",\n      \"specs\": {\n        \"hours\": \"--\",\n        \"difficulty\": \"--\",\n        \"minPlaythroughs\": \"--\",\n        \"onlineTrophies\": \"--\",\n        \"missableTrophies\": \"--\",\n        \"difficultyAffects\": \"--\",\n        \"cheatsAffect\": \"--\",\n        \"requiresPsPlus\": \"--\"\n      },\n      \"trophies\": [\n        {\n          \"name\": \"Nombre oficial en Sony PSN España\",\n          \"enName\": \"Official English PSN name\",\n          \"grade\": \"platinum|gold|silver|bronze\",\n          \"iconUrl\": null,\n          \"requirement\": \"Descripción oficial exacta\",\n          \"howTo\": \"Explicación clara de cómo lograrlo (avisa al inicio si es perdible)\",\n          \"tags\": [\"Perdible\"|\"Online\"|\"Historia\"],\n          \"dlcGroup\": null\n        }\n      ]\n    }\n  }\n}\nReglas para 'specs': usa siempre cadenas ('SI'/'NO', '4/10', '60h', '0'), nunca booleanos.",
    schema: "guias-downloader-solicitud-ia-v4",
    version_app: APP_VERSION,
    modo: "individual",
    solicitud: {
      nombre_juego: prefillName || "ESCRIBE_AQUI_EL_NOMBRE_DEL_JUEGO",
      plataforma_preferida: "PlayStation 5",
      formato_fecha_obligatorio: "Día Mes Año (ej. 19 Diciembre 1986)",
      prioridad_idioma_espanol_espana_primero: true,
      incluir_idiomas_voces_y_texto: true,
      incluir_dlcs_si_existen: true,
      detectar_trofeos_perdibles: true,
      notas_opcionales: "",
    },
  };
}

export function buildIconExtractionAiTemplate(prefillName = "", consolePref = "PS5", prefillUrl = "") {
  return {
    _instrucciones_para_ia: "INSTRUCCIONES OBLIGATORIAS PARA CUALQUIER IA (SIN CONTEXTO PREVIO): El usuario te adjunta este archivo (o te pega junto a él una URL o el código fuente HTML de una página de trofeos como laps4.com, exophase.com, psnprofiles.com o psn.gg) para generar un archivo JSON oficial de iconos y trofeos compatible con su app PWA 'Guías Downloader'. NO pidas aclaraciones ni des explicaciones largas: procesa directamente la URL o el HTML proporcionado. REGLAS ESTRICTAS DE EXTRACCIÓN:\n1) Si la página es de LaPS4 (laps4.com/trofeos/...), prioriza la sección solicitada (por defecto '#trofeos-ps5', o '#trofeos-ps4' si solo existe PS4):\n   - Cada trofeo está en `<li class=\"laps4-psn-trophy\" data-type=\"platinum|gold|silver|bronze\" data-dlc=\"0|1\">`.\n   - El icono oficial PSN de alta resolución está en `<span class=\"laps4-psn-icon\"><img src=\"https://...\"></span>` (URL de `psnobj.prod.dl.playstation.net` o `image.api.playstation.com`).\n   - El nombre exacto del trofeo está en `.laps4-psn-tname` (IMPORTANTE: en los trofeos ocultos, el nombre real NO es 'Trofeo oculto X', sino que está dentro de `<details class=\"laps4-psn-hidden\">...<p class=\"laps4-psn-tname\"><strong>NOMBRE REAL</strong></p>`!).\n   - La descripción oficial está en `.laps4-psn-tdesc`.\n   - Si hay bloques de expansiones o DLCs (ej. cabecera 'Trofeos DLC de ...: Nombre del DLC' o `data-dlc != \"0\"` o `[DLC: Nombre]`), pon en `\"dlcGroup\"` únicamente el nombre limpio del DLC (ej. `\"La Orden de los Gigantes\"`); para los trofeos del juego base pon `\"dlcGroup\": null`.\n2) NUNCA inventes URLs de iconos ni nombres de trofeos. Si un trofeo es perdible (missable), añade `\"tags\": [\"Perdible\"]`.\n3) Devuelve SIEMPRE un archivo .JSON descargable (o bloque JSON limpio) con esta estructura exacta que la app importa directamente:\n{\n  \"schema\": \"guias-downloader-trophy-icons-v1\",\n  \"gameTitle\": \"Nombre del juego\",\n  \"console\": \"PS5\",\n  \"sourceUrl\": \"https://...\",\n  \"totalTrophies\": 33,\n  \"trophies\": [\n    {\n      \"name\": \"Nombre exacto del trofeo en español\",\n      \"enName\": \"\",\n      \"grade\": \"platinum|gold|silver|bronze\",\n      \"iconUrl\": \"https://psnobj.prod.dl.playstation.net/...png\",\n      \"requirement\": \"Descripción oficial del trofeo\",\n      \"tags\": [],\n      \"dlcGroup\": null\n    }\n  ]\n}",
    schema: "guias-downloader-solicitud-iconos-ia-v1",
    version_app: APP_VERSION,
    modo: "extractor_iconos_trofeos",
    solicitud: {
      nombre_juego: prefillName || "ESCRIBE_AQUI_EL_NOMBRE_DEL_JUEGO",
      consola_preferida: consolePref || "PS5",
      url_laps4_o_exophase: prefillUrl || "PEGA_AQUI_LA_URL_DE_LAPS4_O_ADJUNTA_EL_HTML_CTRL_U",
      incluir_dlcs_separados: true,
    },
  };
}

export function buildBatchGamesRequestTemplate() {
  return {
    _instrucciones_para_ia: "INSTRUCCIONES OBLIGATORIAS PARA CUALQUIER IA (SIN CONTEXTO PREVIO): El usuario te adjunta este archivo con una lista de videojuegos en 'lista_juegos' para su app PWA 'Guías Downloader'. NO pidas aclaraciones. Busca información real y verificada en internet para CADA juego (si algún título aún no tiene lista oficial de trofeos o fecha confirmada, usa null/vacío y explícalo en 'notas_verificacion'; PROHIBIDO inventar trofeos o URLs). REGLAS ESTRICTAS DE FORMATO:\n1) CAMPO 'platform' (NOMBRES COMPLETOS UNIFICADOS): Usa SIEMPRE los nombres oficiales completos separados por comas: \"PlayStation 5\", \"PlayStation 4\", \"Nintendo Switch\", \"Nintendo Switch 2\", \"Xbox Series X/S\", \"Xbox One\", \"PC\" (NUNCA abreviaturas como \"PS5\", \"PS4\" o \"Switch\").\n2) CAMPO 'release' (DÍA, MES ESCRITO Y AÑO): Usa SIEMPRE el formato exacto \"Día Mes Año\" con el mes en español con mayúscula inicial y sin \"de\" (ejemplo exacto: \"19 Diciembre 1986\").\n3) CAMPOS 'voices_languages' Y 'text_languages' (IDIOMAS DE VOCES Y TEXTO): Escribe los idiomas oficiales de voces ('voices_languages', o \"Sin voces\" si no tiene doblaje hablado) y de texto/subtítulos ('text_languages') en español separados por comas, colocando SIEMPRE \"Español (España)\" en primera posición cuando el juego lo incluya.\n4) TROFEOS PERDIBLES Y ONLINE: Añade \"Perdible\" en \"tags\" a todo trofeo perdible e indica el total en \"specs.missableTrophies\"; añade \"Online\" en \"tags\" a todo trofeo online.\n5) TROFEOS DE DLC: Pon \"dlcGroup\": null en todos los trofeos del juego base; si tiene DLCs con trofeos, inclúyelos al final indicando en \"dlcGroup\" el nombre oficial exacto de cada DLC.\nDevuelve SIEMPRE un archivo .JSON descargable con esta estructura exacta:\n{\n  \"schema\": \"guias-downloader-manual-ficha-v1\",\n  \"templateVersion\": \"v64\",\n  \"mode\": \"batch\",\n  \"notas_verificacion\": \"...\",\n  \"games\": [ { /* misma estructura de 'game' que en modo individual, incluyendo voices_languages, text_languages (con 'Español (España)' siempre primero si está disponible), platform completo, release ('19 Diciembre 1986'), tags:['Perdible'|'Online'] y dlcGroup */ } ]\n}\nEn 'specs' usa siempre cadenas ('SI'/'NO', '4/10', '60h', '0') y en 'trophies' usa 'grade' en ('platinum'|'gold'|'silver'|'bronze').",
    schema: "guias-downloader-solicitud-ia-v4",
    version_app: APP_VERSION,
    modo: "listado_multiple",
    plataforma_por_defecto: "PlayStation 5",
    formato_fecha_obligatorio: "Día Mes Año (ej. 19 Diciembre 1986)",
    prioridad_idioma_espanol_espana_primero: true,
    incluir_idiomas_voces_y_texto: true,
    incluir_dlcs_si_existen: true,
    detectar_trofeos_perdibles: true,
    lista_juegos: [
      "ESCRIBE_AQUI_JUEGO_1",
      "ESCRIBE_AQUI_JUEGO_2",
      "ESCRIBE_AQUI_JUEGO_3",
    ],
    notas_opcionales: "",
  };
}

function toCleanSlug(text = "") {
  return (
    normalize(text)
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || `manual-${Date.now()}`
  );
}

function resolveYoutubeEmbedUrl(rawInput = "") {
  const s = String(rawInput || "").trim();
  if (!s) return null;
  if (/^https?:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/[A-Za-z0-9_-]{11}/i.test(s)) {
    return s;
  }
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) {
    return `https://www.youtube.com/embed/${s}`;
  }
  const vid = extractYoutubeIdFromUrl(s);
  return vid ? `https://www.youtube.com/embed/${vid}` : null;
}

function normalizeManualGrade(raw = "", idx = 0) {
  const low = String(raw || "").toLowerCase().trim();
  if (/platino|platinum/.test(low)) return "platinum";
  if (/\boro\b|gold/.test(low)) return "gold";
  if (/\bplata\b|silver/.test(low)) return "silver";
  if (/\bbronce\b|bronze/.test(low)) return "bronze";
  return idx === 0 ? "platinum" : "bronze";
}

function tallyManualTrophies(list = []) {
  const counts = { platinum: 0, gold: 0, silver: 0, bronze: 0 };
  for (const t of list) {
    if (t.grade in counts) counts[t.grade] += 1;
  }
  return counts;
}

/**
 * Devuelve la lista combinada de juegos en Jugando y Favoritos para el desplegable de Modo Individual.
 */
function normTrophyMatchKey(str = "") {
  return String(str || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function parseSingleRawTrophyEntry(tr, tIdx) {
  const name = String(tr?.name || tr?.title || tr?.nombre || "").trim();
  if (!name) return null;

  const rawIcon = String(tr?.iconUrl || tr?.icon || tr?.icono || "").trim();
  const icon = /^https?:\/\/|^data:image\//i.test(rawIcon) ? rawIcon : null;
  const reqStr = String(tr?.requirement || tr?.description || tr?.descripcion || "").trim();
  const howToStr = String(tr?.howTo || tr?.guide || "").trim();

  const rawTags = Array.isArray(tr?.tags) ? tr.tags.map((x) => String(x || "").trim()).filter(Boolean) : [];
  const normTags = [];
  const isMissable =
    Boolean(tr?.missable || tr?.perdible || tr?.isMissable) ||
    rawTags.some((tg) => /perdible|missable/i.test(tg)) ||
    (/\b(?:trofeo\s+perdible|perdible|missable)\b/i.test(`${reqStr} ${howToStr}`) &&
      !/\b(?:no\s+es\s+perdible|imposible\s+de\s+perder|sin\s+trofeos?\s+perdibles?|not\s+missable|unmissable)\b/i.test(
        `${reqStr} ${howToStr}`,
      ));
  if (isMissable) normTags.push("Perdible");
  if (rawTags.some((tg) => /online|multijugador|multiplayer/i.test(tg))) normTags.push("Online");
  if (!isMissable && rawTags.some((tg) => /historia|story/i.test(tg))) normTags.push("Historia");

  let cleanReq = reqStr;
  let cleanHowTo = howToStr;
  let inlineDlc = null;
  const inlineM =
    cleanReq.match(/^\[\s*DLC\s*(?:[:\-–]\s*([^\]]+))?\]\s*/i) ||
    cleanHowTo.match(/^\[\s*DLC\s*(?:[:\-–]\s*([^\]]+))?\]\s*/i);
  if (inlineM) {
    inlineDlc = (inlineM[1] || "Contenido descargable").trim();
    cleanReq = cleanReq.replace(/^\[\s*DLC[^\]]*\]\s*/i, "").trim();
    cleanHowTo = cleanHowTo.replace(/^\[\s*DLC[^\]]*\]\s*/i, "").trim();
  }
  const rawDlc = tr?.dlcGroup ?? tr?.dlc ?? tr?.expansion ?? inlineDlc ?? null;
  const cleanDlc =
    rawDlc &&
    typeof rawDlc === "string" &&
    rawDlc.trim() &&
    !/^(?:base|juego\s+base|base\s+game|main\s+game|principal|none|null)$/i.test(rawDlc.trim())
      ? rawDlc.trim()
      : null;

  return {
    id: `${toCleanSlug(name).slice(0, 44)}-${tIdx + 1}`,
    name,
    enName: String(tr?.enName || "").trim(),
    grade: normalizeManualGrade(tr?.grade || tr?.type, cleanDlc ? tIdx + 1 : tIdx),
    iconUrl: icon,
    requirement: cleanReq,
    howTo: cleanHowTo,
    howToSource: tr?.howToSource || (cleanHowTo ? "guide" : null),
    detailUrl: tr?.detailUrl || null,
    tags: normTags,
    dlcGroup: cleanDlc,
  };
}

export async function getPlayingAndFavoritesDropdownList() {
  const [playing, favorites] = await Promise.all([getAllPlaying(), getAllFavorites()]);
  const map = new Map();

  for (const p of playing || []) {
    if (!p?.url) continue;
    map.set(p.url, {
      url: p.url,
      title: p.name || p.title || p.url,
      inPlaying: true,
      inFavorites: false,
      fichaLocked: false,
    });
  }
  for (const f of favorites || []) {
    if (!f?.url) continue;
    if (map.has(f.url)) {
      map.get(f.url).inFavorites = true;
    } else {
      map.set(f.url, {
        url: f.url,
        title: f.name || f.title || f.url,
        inPlaying: false,
        inFavorites: true,
        fichaLocked: false,
      });
    }
  }

  const list = Array.from(map.values());
  await Promise.all(
    list.map(async (entry) => {
      const g = await getCachedGame(entry.url).catch(() => null);
      if (g?.ficha_locked) entry.fichaLocked = true;
    }),
  );

  return list.sort((a, b) => (a.title || "").localeCompare(b.title || "", "es", { sensitivity: "base" }));
}

function buildTrophyComparisonRows(existingTrophies = [], incomingTrophies = []) {
  const usedExistingIndices = new Set();
  const existingByKey = new Map();

  existingTrophies.forEach((et, eIdx) => {
    const k = normTrophyMatchKey(et?.name);
    if (k && !existingByKey.has(k)) existingByKey.set(k, { et, eIdx });
    const ek = normTrophyMatchKey(et?.enName);
    if (ek && !existingByKey.has(ek)) existingByKey.set(ek, { et, eIdx });
  });

  const rows = [];

  // 1) Emparejar cada trofeo del JSON entrante contra los actuales de la app
  incomingTrophies.forEach((inc, incIdx) => {
    const ik = normTrophyMatchKey(inc.name);
    const ienk = normTrophyMatchKey(inc.enName);
    let hit = null;

    const direct = (ik && existingByKey.get(ik)) || (ienk && existingByKey.get(ienk)) || null;
    if (direct && !usedExistingIndices.has(direct.eIdx)) {
      hit = direct;
    }

    if (!hit && ik.length >= 5) {
      for (let eIdx = 0; eIdx < existingTrophies.length; eIdx += 1) {
        if (usedExistingIndices.has(eIdx)) continue;
        const ek = normTrophyMatchKey(existingTrophies[eIdx]?.name);
        if (ek.length >= 5 && (ek.includes(ik) || ik.includes(ek))) {
          hit = { et: existingTrophies[eIdx], eIdx };
          break;
        }
      }
    }

    if (hit) {
      usedExistingIndices.add(hit.eIdx);
      const cur = hit.et;
      rows.push({
        rowId: `matched-${hit.eIdx}-${incIdx}`,
        status: "matched", // Existe en la app y en el JSON
        included: true, // Si el usuario lo elimina con la papelera -> excluded/deleted!
        current: cur,
        incoming: inc,
        fields: {
          name: Boolean(inc.name && inc.name !== cur.name),
          enName: Boolean(inc.enName && inc.enName !== (cur.enName || "")),
          grade: Boolean(inc.grade && inc.grade !== cur.grade),
          iconUrl: Boolean(inc.iconUrl && !cur.iconLocked),
          requirement: Boolean(inc.requirement && (!cur.requirement || inc.requirement !== cur.requirement)),
          howTo: Boolean(inc.howTo && (!cur.howTo || inc.howTo.length >= (cur.howTo || "").length)),
          tags: Boolean(inc.tags?.length),
          dlcGroup: Boolean(inc.dlcGroup !== undefined && inc.dlcGroup !== (cur.dlcGroup || null)),
        },
      });
    } else {
      rows.push({
        rowId: `new-${incIdx}`,
        status: "new_in_json", // Solo viene en el JSON (podría ser nuevo/DLC o inventado por una IA -> se puede eliminar con 1 clic!)
        included: true,
        current: null,
        incoming: inc,
        fields: {
          name: true,
          enName: Boolean(inc.enName),
          grade: true,
          iconUrl: Boolean(inc.iconUrl),
          requirement: Boolean(inc.requirement),
          howTo: Boolean(inc.howTo),
          tags: Boolean(inc.tags?.length),
          dlcGroup: Boolean(inc.dlcGroup),
        },
      });
    }
  });

  // 2) Trofeos que YA existen en la app pero NO venían en el JSON subido (para avisar de diferencia de conteo y elegir si conservarlos o borrarlos)
  existingTrophies.forEach((et, eIdx) => {
    if (usedExistingIndices.has(eIdx)) return;
    rows.push({
      rowId: `onlyapp-${eIdx}`,
      status: "only_in_app",
      included: true, // Por defecto conservamos los que ya tenía la app, pero el usuario puede eliminarlos si eran erróneos
      current: et,
      incoming: null,
      fields: {
        name: false,
        enName: false,
        grade: false,
        iconUrl: false,
        requirement: false,
        howTo: false,
        tags: false,
        dlcGroup: false,
      },
    });
  });

  return rows;
}

function formatHltbDisplay(h) {
  if (!h || (h.main == null && h.main_extra == null && h.completionist == null)) return "";
  return `Historia: ${h.main ?? "--"}h · +Extras: ${h.main_extra ?? "--"}h · 100%: ${h.completionist ?? "--"}h`;
}

const SPEC_LABELS = {
  hours: "Horas del Platino",
  difficulty: "Dificultad",
  minPlaythroughs: "Mínimo de Partidas",
  onlineTrophies: "Trofeos Online",
  missableTrophies: "Trofeos Perdibles",
  difficultyAffects: "¿Influye la dificultad?",
  cheatsAffect: "¿Activar trucos afecta?",
  requiresPsPlus: "Requiere PS Plus",
};

/**
 * Lee y analiza un archivo JSON (de 1 o varios juegos, o un JSON puro de trofeos/iconos para un juego concreto)
 * SIN escribir nada todavía en IndexedDB, devolviendo el borrador comparativo completo (Actual en App vs Nuevo en JSON)
 * para mostrarlo en la ventana emergente de Vista Previa y Selección Granular.
 */
export async function prepareManualGamesJsonPreview(
  rawJsonText,
  { mode = "single", targetGameUrl = "", forcedSingleGame = null } = {},
) {
  const logs = [];
  const pushLog = (level, msg) => {
    logs.push({
      time: new Date().toLocaleTimeString("es-ES"),
      level,
      msg,
    });
  };

  let parsed;
  try {
    parsed = typeof rawJsonText === "string" ? JSON.parse(rawJsonText) : rawJsonText;
  } catch (err) {
    pushLog("ERR", `Error de sintaxis JSON: ${err?.message || "archivo mal formado"}. Verifica comas y comillas.`);
    return { ok: false, blockedByLock: false, draftGames: [], logs };
  }

  if (!parsed || typeof parsed !== "object") {
    pushLog("ERR", "El archivo JSON está vacío o no contiene un objeto válido.");
    return { ok: false, blockedByLock: false, draftGames: [], logs };
  }

  if (
    /^guias-downloader-solicitud-/i.test(String(parsed.schema || "")) &&
    !parsed.games &&
    !parsed.game &&
    !parsed.title &&
    !parsed.trophies
  ) {
    pushLog(
      "WARN",
      "Has subido la Plantilla de Solicitud vacía. Envíasela primero a una IA para que te devuelva el JSON con los datos reales.",
    );
    return { ok: false, blockedByLock: false, draftGames: [], logs };
  }

  // Bloqueo inmediato si nos están subiendo un JSON directamente dentro de una ficha concreta y esa ficha tiene el candado cerrado
  if (forcedSingleGame?.url) {
    const freshForced = (await getCachedGame(forcedSingleGame.url).catch(() => null)) || forcedSingleGame;
    if (freshForced?.ficha_locked) {
      const lockMsg = `🔒 La ficha de «${freshForced.title || "este juego"}» está bloqueada con el candado. Desbloquéala primero si deseas subir un JSON.`;
      pushLog("ERR", lockMsg);
      return { ok: false, blockedByLock: true, lockMessage: lockMsg, draftGames: [], logs };
    }
  }

  // Detectar entradas de juegos o lista pura de trofeos/iconos
  let entries = [];
  if (forcedSingleGame?.url) {
    // Subido desde dentro de la ficha de un juego concreto (p. ej. Opción 1 de Trofeos o ficha completa)
    if (parsed.game && typeof parsed.game === "object") {
      entries = [{ ...parsed.game, url: forcedSingleGame.url }];
    } else if (Array.isArray(parsed)) {
      entries = [{ title: forcedSingleGame.title, url: forcedSingleGame.url, trophies: parsed }];
    } else if (Array.isArray(parsed.trophies)) {
      entries = [
        {
          ...parsed,
          title: parsed.title || parsed.gameTitle || forcedSingleGame.title,
          url: forcedSingleGame.url,
          trophiesData: {
            consoleBadge: parsed.console || parsed.consoleBadge || "PS5",
            sourceUrl: parsed.sourceUrl || null,
            specs: parsed.specs || {},
            trophies: parsed.trophies,
          },
        },
      ];
    } else if (Array.isArray(parsed.games) && parsed.games.length > 0) {
      entries = [{ ...parsed.games[0], url: forcedSingleGame.url }];
    } else {
      // Diccionario simple { "Nombre trofeo": "https://...png" } o ficha raíz
      const dictPairs = Object.entries(parsed).filter(
        ([k, v]) => !k.startsWith("_") && typeof v === "string" && /^https?:\/\//i.test(v.trim()),
      );
      if (dictPairs.length > 0 && !parsed.title && !parsed.trophiesData) {
        entries = [
          {
            title: forcedSingleGame.title,
            url: forcedSingleGame.url,
            trophies: dictPairs.map(([name, iconUrl]) => ({ name, iconUrl })),
          },
        ];
      } else {
        entries = [{ ...parsed, url: forcedSingleGame.url }];
      }
    }
  } else if (Array.isArray(parsed)) {
    // Distinguir si es un array de juegos o un array de trofeos
    const looksLikeTrophiesArray =
      parsed.length > 0 &&
      parsed[0] &&
      !parsed[0].trophiesData &&
      !parsed[0].screenshots &&
      (parsed[0].grade || parsed[0].requirement || parsed[0].iconUrl || parsed[0].howTo);
    if (looksLikeTrophiesArray && targetGameUrl) {
      entries = [{ url: targetGameUrl, trophies: parsed }];
    } else {
      entries = parsed;
    }
  } else if (Array.isArray(parsed.games)) {
    entries = parsed.games;
  } else if (parsed.game && typeof parsed.game === "object") {
    entries = [parsed.game];
  } else if (parsed.title || parsed.name || parsed.gameTitle || parsed.trophiesData || parsed.trophies || parsed.screenshots) {
    entries = [parsed];
  }

  if (entries.length === 0) {
    pushLog("ERR", "No se encontraron datos válidos de juegos ni de trofeos en el JSON seleccionado.");
    return { ok: false, blockedByLock: false, draftGames: [], logs };
  }

  const guidesIndex = await getAllGuidesIndex().catch(() => []);
  const allFavs = await getAllFavorites().catch(() => []);
  const allPlay = await getAllPlaying().catch(() => []);

  const draftGames = [];
  let lockedSkippedCount = 0;

  for (let idx = 0; idx < entries.length; idx += 1) {
    const item = entries[idx];
    if (!item || typeof item !== "object") continue;

    const rawTitle = String(item.title || item.name || item.gameTitle || "").trim();
    const useExplicitTarget = Boolean(forcedSingleGame?.url) || (mode === "single" && entries.length === 1 && Boolean(targetGameUrl));

    let resolvedUrl = forcedSingleGame?.url
      ? forcedSingleGame.url
      : useExplicitTarget
        ? targetGameUrl
        : String(item.url || "").trim();

    let existingFicha = resolvedUrl ? await getCachedGame(resolvedUrl).catch(() => null) : null;

    if (!resolvedUrl) {
      if (!rawTitle) {
        pushLog("WARN", `Entrada #${idx + 1} omitida: no incluye título ni juego destino.`);
        continue;
      }
      const normT = normalize(rawTitle);
      const matchPinned =
        allPlay.find((p) => normalize(p.name) === normT) ||
        allFavs.find((f) => normalize(f.name) === normT);
      const matchGuide = guidesIndex.find((g) => g.norm === normT);

      if (matchPinned?.url) {
        resolvedUrl = matchPinned.url;
      } else if (matchGuide?.url) {
        resolvedUrl = matchGuide.url;
      } else if (item.qid && /^Q\d+$/i.test(String(item.qid).trim())) {
        resolvedUrl = `catalog://wikidata/${String(item.qid).trim().toUpperCase()}`;
      } else if (item.steamAppId && /^\d+$/.test(String(item.steamAppId).trim())) {
        resolvedUrl = `catalog://steam/${String(item.steamAppId).trim()}`;
      } else {
        resolvedUrl = `catalog://wikidata/MANUAL-${toCleanSlug(rawTitle).toUpperCase()}`;
      }
      existingFicha = await getCachedGame(resolvedUrl).catch(() => null);
    }

    // REGLA ESTRICTA: Si el juego destino está bloqueado con el candado (`ficha_locked`), NO permitir subirle JSON!
    if (existingFicha?.ficha_locked) {
      lockedSkippedCount += 1;
      const lockMsg = `🔒 [${existingFicha.title || rawTitle}] Ficha bloqueada con el candado: no se puede modificar por JSON mientras esté bloqueada.`;
      pushLog("ERR", lockMsg);
      if (entries.length === 1) {
        return { ok: false, blockedByLock: true, lockMessage: lockMsg, draftGames: [], logs };
      }
      continue;
    }

    const displayTitle = rawTitle || existingFicha?.title || forcedSingleGame?.title || "Juego importado";
    const prevTrRec = await getCachedTrophies(resolvedUrl).catch(() => null);
    const existingTrophiesData = prevTrRec?.data || null;
    const existingTrophies = Array.isArray(existingTrophiesData?.trophies) ? existingTrophiesData.trophies : [];

    // Evaluar campos de Ficha General disponibles en el JSON vs actuales en la App
    const incomingCover = String(item.cover_art || item.custom_cover_art || item.cover || "").trim();
    const validCover = /^https?:\/\//i.test(incomingCover) ? incomingCover : null;

    const validShots = Array.isArray(item.screenshots)
      ? item.screenshots.map((u) => String(u || "").trim()).filter((u) => /^https?:\/\//i.test(u)).slice(0, 9)
      : null;

    const rawYt = item.youtube_embed || item.youtube_url || "";
    const validYtEmbed = rawYt ? resolveYoutubeEmbedUrl(rawYt) : null;

    const toNum = (v) => (v !== null && v !== undefined && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : null);
    const incomingHltb =
      item.hltb && typeof item.hltb === "object"
        ? {
            main: toNum(item.hltb.main),
            main_extra: toNum(item.hltb.main_extra ?? item.hltb.mainExtra),
            completionist: toNum(item.hltb.completionist),
            hltbId: item.hltb_id || item.hltb.hltbId || null,
          }
        : null;
    const hasIncomingHltb = Boolean(
      incomingHltb && (incomingHltb.main != null || incomingHltb.main_extra != null || incomingHltb.completionist != null),
    );

    const incomingMcScore =
      item.metacritic_score !== undefined && item.metacritic_score !== null && !Number.isNaN(Number(item.metacritic_score))
        ? Math.round(Number(item.metacritic_score))
        : null;
    const incomingMcLink = item.metacritic_link ? String(item.metacritic_link).trim() : null;

    const metadataFields = [
      {
        key: "title",
        label: "Título",
        currentVal: existingFicha?.title || "",
        incomingVal: rawTitle || "",
        hasIncoming: Boolean(rawTitle),
        selected: Boolean(rawTitle && (!existingFicha?.title || rawTitle !== existingFicha.title)),
      },
      {
        key: "english_title",
        label: "Título internacional (EN)",
        currentVal: existingFicha?.english_title || "",
        incomingVal: String(item.english_title || "").trim(),
        hasIncoming: Boolean(item.english_title && String(item.english_title).trim()),
        selected: Boolean(item.english_title && String(item.english_title).trim() !== (existingFicha?.english_title || "")),
      },
      {
        key: "platform",
        label: "Plataformas",
        currentVal: unifyPlatformDisplay(existingFicha?.platform) || "",
        incomingVal: unifyPlatformDisplay(item.platform) || "",
        hasIncoming: Boolean(unifyPlatformDisplay(item.platform)),
        selected: Boolean(
          unifyPlatformDisplay(item.platform) &&
            unifyPlatformDisplay(item.platform) !== (unifyPlatformDisplay(existingFicha?.platform) || ""),
        ),
      },
      {
        key: "developer",
        label: "Desarrollador",
        currentVal: existingFicha?.developer || "",
        incomingVal: item.developer != null ? String(item.developer).trim() : "",
        hasIncoming: Boolean(item.developer && String(item.developer).trim()),
        selected: Boolean(item.developer && String(item.developer).trim() !== (existingFicha?.developer || "")),
      },
      {
        key: "publisher",
        label: "Editora / Distribuidora",
        currentVal: existingFicha?.publisher || "",
        incomingVal: item.publisher != null ? String(item.publisher).trim() : "",
        hasIncoming: Boolean(item.publisher && String(item.publisher).trim()),
        selected: Boolean(item.publisher && String(item.publisher).trim() !== (existingFicha?.publisher || "")),
      },
      {
        key: "release",
        label: "Fecha de lanzamiento",
        currentVal: unifyReleaseDateDisplay(existingFicha?.release) || "",
        incomingVal: unifyReleaseDateDisplay(item.release) || "",
        hasIncoming: Boolean(unifyReleaseDateDisplay(item.release)),
        selected: Boolean(
          unifyReleaseDateDisplay(item.release) &&
            unifyReleaseDateDisplay(item.release) !== (unifyReleaseDateDisplay(existingFicha?.release) || ""),
        ),
      },
      {
        key: "voices_languages",
        label: "Idiomas de Voces",
        currentVal: unifyLanguagesDisplay(existingFicha?.voices_languages, { isVoices: true }) || "",
        incomingVal:
          unifyLanguagesDisplay(
            item.voices_languages ?? item.voicesLanguages ?? item.idiomas_voces ?? item.voices ?? null,
            { isVoices: true },
          ) || "",
        hasIncoming: Boolean(
          unifyLanguagesDisplay(
            item.voices_languages ?? item.voicesLanguages ?? item.idiomas_voces ?? item.voices ?? null,
            { isVoices: true },
          ),
        ),
        selected: Boolean(
          unifyLanguagesDisplay(
            item.voices_languages ?? item.voicesLanguages ?? item.idiomas_voces ?? item.voices ?? null,
            { isVoices: true },
          ) &&
            unifyLanguagesDisplay(
              item.voices_languages ?? item.voicesLanguages ?? item.idiomas_voces ?? item.voices ?? null,
              { isVoices: true },
            ) !== (unifyLanguagesDisplay(existingFicha?.voices_languages, { isVoices: true }) || ""),
        ),
      },
      {
        key: "text_languages",
        label: "Idiomas de Texto",
        currentVal: unifyLanguagesDisplay(existingFicha?.text_languages, { isVoices: false }) || "",
        incomingVal:
          unifyLanguagesDisplay(
            item.text_languages ?? item.textLanguages ?? item.idiomas_texto ?? item.subtitles ?? item.text ?? null,
            { isVoices: false },
          ) || "",
        hasIncoming: Boolean(
          unifyLanguagesDisplay(
            item.text_languages ?? item.textLanguages ?? item.idiomas_texto ?? item.subtitles ?? item.text ?? null,
            { isVoices: false },
          ),
        ),
        selected: Boolean(
          unifyLanguagesDisplay(
            item.text_languages ?? item.textLanguages ?? item.idiomas_texto ?? item.subtitles ?? item.text ?? null,
            { isVoices: false },
          ) &&
            unifyLanguagesDisplay(
              item.text_languages ?? item.textLanguages ?? item.idiomas_texto ?? item.subtitles ?? item.text ?? null,
              { isVoices: false },
            ) !== (unifyLanguagesDisplay(existingFicha?.text_languages, { isVoices: false }) || ""),
        ),
      },
      {
        key: "cover_art",
        label: "Portada (URL HD)",
        currentVal: existingFicha?.custom_cover_art || existingFicha?.cover_art || existingFicha?.cover || "",
        incomingVal: validCover || "",
        hasIncoming: Boolean(validCover),
        selected: Boolean(validCover),
        isImage: true,
      },
      {
        key: "metacritic_score",
        label: "Nota Metacritic",
        currentVal: existingFicha?.metacritic_score != null ? String(existingFicha.metacritic_score) : "",
        incomingVal: incomingMcScore != null ? String(incomingMcScore) : "",
        hasIncoming: incomingMcScore != null,
        selected: incomingMcScore != null,
      },
      {
        key: "metacritic_link",
        label: "Enlace Metacritic",
        currentVal: existingFicha?.metacritic_link || "",
        incomingVal: incomingMcLink || "",
        hasIncoming: Boolean(incomingMcLink),
        selected: Boolean(incomingMcLink),
      },
      {
        key: "hltb",
        label: "Duración HowLongToBeat",
        currentVal: formatHltbDisplay(existingFicha?.hltb),
        incomingVal: formatHltbDisplay(incomingHltb),
        rawIncomingHltb: incomingHltb,
        hasIncoming: hasIncomingHltb,
        selected: hasIncomingHltb,
      },
      {
        key: "youtube_embed",
        label: "Vídeo Gameplay (YouTube)",
        currentVal: existingFicha?.youtube_embed || "",
        incomingVal: validYtEmbed || "",
        hasIncoming: Boolean(validYtEmbed),
        selected: Boolean(validYtEmbed),
      },
      {
        key: "screenshots",
        label: "Imágenes Gameplay",
        currentVal: existingFicha?.screenshots?.length ? `${existingFicha.screenshots.length} imágenes actuales` : "",
        incomingVal: validShots?.length ? `${validShots.length} imágenes en JSON` : "",
        rawIncomingScreenshots: validShots || [],
        hasIncoming: Boolean(validShots && validShots.length > 0),
        selected: Boolean(validShots && validShots.length > 0),
      },
    ];

    // Si es un juego completamente nuevo que aún no existe en la app, activar por defecto el título y campos con valor
    if (!existingFicha) {
      for (const mf of metadataFields) {
        if (mf.hasIncoming) mf.selected = true;
      }
    }

    // Evaluar Datos del Platino (`specs`) y lista de Trofeos
    const rawTrBlock =
      item.trophiesData ||
      (Array.isArray(item.trophies)
        ? { trophies: item.trophies, specs: item.specs, consoleBadge: item.console || item.consoleBadge, sourceUrl: item.sourceUrl }
        : null);

    const parsedIncomingTrophies = Array.isArray(rawTrBlock?.trophies)
      ? rawTrBlock.trophies.map((tr, tIdx) => parseSingleRawTrophyEntry(tr, tIdx)).filter(Boolean)
      : [];

    const specFields = Object.entries(SPEC_LABELS).map(([sKey, sLabel]) => {
      const curVal = existingTrophiesData?.specs?.[sKey] && existingTrophiesData.specs[sKey] !== "--"
        ? String(existingTrophiesData.specs[sKey])
        : "";
      const incRaw = rawTrBlock?.specs?.[sKey];
      const incVal = incRaw !== undefined && incRaw !== null && String(incRaw).trim() !== "--" ? String(incRaw).trim() : "";
      return {
        key: sKey,
        label: sLabel,
        currentVal: curVal,
        incomingVal: incVal,
        hasIncoming: Boolean(incVal),
        selected: Boolean(incVal && incVal !== curVal),
      };
    });

    const trophyRows =
      parsedIncomingTrophies.length > 0 || existingTrophies.length > 0
        ? buildTrophyComparisonRows(existingTrophies, parsedIncomingTrophies)
        : [];

    draftGames.push({
      draftId: `draft-${idx}-${resolvedUrl}`,
      included: true,
      resolvedUrl,
      displayTitle,
      isExistingGame: Boolean(existingFicha),
      existingFicha,
      existingTrophiesData,
      consoleBadge: rawTrBlock?.consoleBadge === "PS4" ? "PS4" : (existingTrophiesData?.consoleBadge || "PS5"),
      sourceUrl: rawTrBlock?.sourceUrl || existingTrophiesData?.sourceUrl || null,
      appTrophyCount: existingTrophies.length,
      jsonTrophyCount: parsedIncomingTrophies.length,
      hasTrophyCountMismatch:
        existingTrophies.length > 0 &&
        parsedIncomingTrophies.length > 0 &&
        existingTrophies.length !== parsedIncomingTrophies.length,
      replaceAllAppTrophies: false,
      metadataFields,
      specFields,
      trophyRows: parsedIncomingTrophies.length > 0 ? trophyRows : [],
    });
  }

  if (draftGames.length === 0) {
    return {
      ok: false,
      blockedByLock: lockedSkippedCount > 0,
      lockMessage: lockedSkippedCount > 0 ? "Todos los juegos del JSON están bloqueados con el candado." : "",
      draftGames: [],
      logs,
    };
  }

  return {
    ok: true,
    blockedByLock: false,
    draftGames,
    logs,
  };
}

/**
 * Aplica definitivamente a IndexedDB (y sincroniza con KV) ÚNICAMENTE los juegos, campos y trofeos
 * que el usuario haya dejado marcados en la ventana emergente de Vista Previa (excluyendo cualquier trofeo eliminado).
 */
export async function commitManualGamesPreviewSelection(draftGames = [], { bakeIconFn = null } = {}) {
  const logs = [];
  const pushLog = (level, msg) => {
    logs.push({
      time: new Date().toLocaleTimeString("es-ES"),
      level,
      msg,
    });
  };

  let updatedCount = 0;
  let lastUpdatedGame = null;
  let lastUpdatedTrophies = null;

  for (const draft of draftGames) {
    if (!draft?.included) {
      pushLog("INFO", `[${draft?.displayTitle || "Juego"}] Omitido por selección del usuario.`);
      continue;
    }

    // Verificar candado una vez más antes de escribir
    const latestStoredGame = (await getCachedGame(draft.resolvedUrl).catch(() => null)) || draft.existingFicha;
    if (latestStoredGame?.ficha_locked) {
      pushLog("ERR", `🔒 [${draft.displayTitle}] No aplicado: la ficha está bloqueada con el candado.`);
      continue;
    }

    const fieldMap = new Map((draft.metadataFields || []).map((f) => [f.key, f]));
    const pickMeta = (key, fallbackVal) => {
      const f = fieldMap.get(key);
      if (f && f.selected && f.hasIncoming) return f.incomingVal;
      return fallbackVal;
    };

    const chosenTitle = pickMeta("title", latestStoredGame?.title || draft.displayTitle || "Juego");
    const slug = latestStoredGame?.slug || toCleanSlug(chosenTitle);
    const isCatalog =
      latestStoredGame?.is_catalog_only ??
      (draft.resolvedUrl.startsWith("catalog://") && !(latestStoredGame?.sections?.length > 0));

    const coverField = fieldMap.get("cover_art");
    const chosenCover =
      coverField?.selected && coverField?.hasIncoming
        ? coverField.incomingVal
        : (latestStoredGame?.custom_cover_art || latestStoredGame?.cover_art || latestStoredGame?.cover || null);

    const shotsField = fieldMap.get("screenshots");
    const chosenScreenshots =
      shotsField?.selected && shotsField?.hasIncoming
        ? shotsField.rawIncomingScreenshots
        : (latestStoredGame?.screenshots || []);

    const ytField = fieldMap.get("youtube_embed");
    const chosenYoutube =
      ytField?.selected && ytField?.hasIncoming
        ? ytField.incomingVal
        : (latestStoredGame?.youtube_embed || null);

    const hltbField = fieldMap.get("hltb");
    let chosenHltb = latestStoredGame?.hltb || null;
    if (hltbField?.selected && hltbField?.hasIncoming && hltbField.rawIncomingHltb) {
      const incH = hltbField.rawIncomingHltb;
      chosenHltb = {
        main: incH.main ?? latestStoredGame?.hltb?.main ?? null,
        main_extra: incH.main_extra ?? latestStoredGame?.hltb?.main_extra ?? null,
        completionist: incH.completionist ?? latestStoredGame?.hltb?.completionist ?? null,
        hltbId: incH.hltbId || latestStoredGame?.hltb_id || latestStoredGame?.hltb?.hltbId || null,
        name: chosenTitle,
      };
    }

    const mcScoreField = fieldMap.get("metacritic_score");
    const chosenMcScore =
      mcScoreField?.selected && mcScoreField?.hasIncoming
        ? Number(mcScoreField.incomingVal)
        : (latestStoredGame?.metacritic_score ?? null);

    const mcLinkField = fieldMap.get("metacritic_link");
    const chosenMcLink =
      mcLinkField?.selected && mcLinkField?.hasIncoming
        ? mcLinkField.incomingVal
        : (latestStoredGame?.metacritic_link || null);

    const prevJsonProtected = { ...(latestStoredGame?.json_protected_fields || {}) };
    for (const mf of draft.metadataFields || []) {
      if (mf.selected && mf.hasIncoming) {
        prevJsonProtected[mf.key] = true;
      }
    }
    const anyMetaFromJson = Object.keys(prevJsonProtected).length > 0;

    const nowTs = Date.now();
    const updatedGame = {
      ...(latestStoredGame || {}),
      json_protected_fields: prevJsonProtected,
      manual_json_override: Boolean(latestStoredGame?.manual_json_override || anyMetaFromJson),
      url: draft.resolvedUrl,
      slug,
      title: chosenTitle,
      original_title: latestStoredGame?.original_title || chosenTitle,
      custom_title:
        fieldMap.get("title")?.selected && fieldMap.get("title")?.hasIncoming
          ? chosenTitle
          : (latestStoredGame?.custom_title ?? null),
      english_title: pickMeta("english_title", latestStoredGame?.english_title || chosenTitle),
      platform: unifyPlatformDisplay(pickMeta("platform", latestStoredGame?.platform || "PlayStation 5")) || "PlayStation 5",
      developer: pickMeta("developer", latestStoredGame?.developer ?? null) || null,
      publisher: pickMeta("publisher", latestStoredGame?.publisher ?? null) || null,
      release: unifyReleaseDateDisplay(pickMeta("release", latestStoredGame?.release ?? null)) || null,
      voices_languages:
        unifyLanguagesDisplay(pickMeta("voices_languages", latestStoredGame?.voices_languages ?? null), {
          isVoices: true,
        }) || null,
      text_languages:
        unifyLanguagesDisplay(pickMeta("text_languages", latestStoredGame?.text_languages ?? null), {
          isVoices: false,
        }) || null,
      cover: chosenCover,
      cover_art: chosenCover,
      custom_cover_art:
        coverField?.selected && coverField?.hasIncoming ? chosenCover : (latestStoredGame?.custom_cover_art ?? null),
      banner: latestStoredGame?.banner || chosenCover,
      sections: latestStoredGame?.sections || [],
      has_text_guide: Boolean(latestStoredGame?.sections?.length) && !isCatalog,
      is_catalog_only: isCatalog,
      metacritic_score: chosenMcScore,
      metacritic_link: chosenMcLink,
      hltb_id: chosenHltb?.hltbId || latestStoredGame?.hltb_id || null,
      hltb: chosenHltb,
      youtube_embed: chosenYoutube,
      youtube_link:
        latestStoredGame?.youtube_link ||
        `https://www.youtube.com/results?search_query=${encodeURIComponent(`${chosenTitle} gameplay español`)}`,
      screenshots: chosenScreenshots,
      extras_loaded: Boolean(latestStoredGame?.extras_loaded || true),
      extras_version: Math.max(Number(latestStoredGame?.extras_version) || 0, 11),
      cached_at: new Date(nowTs).toISOString(),
      updated_ts: nowTs,
    };

    await saveCachedGame(updatedGame);
    lastUpdatedGame = updatedGame;

    // Procesar Trofeos si este borrador incluía filas de trofeos o cambios en specs
    let savedTrophiesCount = 0;
    const hasTrophyRows = Array.isArray(draft.trophyRows) && draft.trophyRows.length > 0;
    const hasSelectedSpecs = Array.isArray(draft.specFields) && draft.specFields.some((sf) => sf.selected && sf.hasIncoming);

    if (hasTrophyRows || hasSelectedSpecs) {
      const replaceAllApp = Boolean(draft.replaceAllAppTrophies && hasTrophyRows);
      const latestTrRec = await getCachedTrophies(draft.resolvedUrl).catch(() => null);
      const prevTrData = replaceAllApp ? null : (latestTrRec?.data || draft.existingTrophiesData || null);

      let finalTrophies = Array.isArray(prevTrData?.trophies) ? [...prevTrData.trophies] : [];
      const oldToNewIdMap = new Map();

      if (hasTrophyRows) {
        const activeRows = draft.trophyRows.filter(
          (r) => r.included && (!replaceAllApp || (r.status !== "only_in_app" && Boolean(r.incoming))),
        );

        // Pre-hornear iconos nuevos seleccionados si disponemos de `bakeIconFn`
        const iconsToBake = Array.from(
          new Set(
            activeRows
              .filter((r) => r.fields?.iconUrl && r.incoming?.iconUrl && !r.incoming.iconUrl.startsWith("data:image/"))
              .map((r) => r.incoming.iconUrl),
          ),
        );
        const bakedMap = new Map();
        if (bakeIconFn && iconsToBake.length > 0) {
          for (let i = 0; i < iconsToBake.length; i += 8) {
            await Promise.all(
              iconsToBake.slice(i, i + 8).map(async (u) => {
                try {
                  const b = await bakeIconFn(u, 112);
                  bakedMap.set(u, b || u);
                } catch {
                  bakedMap.set(u, u);
                }
              }),
            );
          }
        }

        finalTrophies = activeRows.map((row, rIdx) => {
          const cur = row.current;
          const inc = row.incoming;
          const f = row.fields || {};

          if (!replaceAllApp && row.status === "only_in_app" && cur) {
            return cur;
          }

          // Si es un trofeo nuevo del JSON O si el usuario activó "Eliminar trofeos de la App y dejar solo los del JSON",
          // construir el trofeo exclusivamente con los datos del JSON sin heredar nada de los antiguos de la App.
          if ((replaceAllApp && inc) || (row.status === "new_in_json" && inc)) {
            const rawIcon = f.iconUrl && inc.iconUrl ? inc.iconUrl : null;
            const finalIcon = rawIcon ? (bakedMap.get(rawIcon) || rawIcon) : null;
            const chosenHowTo = f.howTo ? (inc.howTo || "") : "";
            const newId = inc.id || `${toCleanSlug(inc.name).slice(0, 42)}-${rIdx + 1}`;
            if (cur?.id) oldToNewIdMap.set(cur.id, newId);
            return {
              id: newId,
              name: inc.name,
              nameLocked: true,
              enName: f.enName ? (inc.enName || "") : "",
              grade: f.grade ? inc.grade : "bronze",
              iconUrl: finalIcon,
              iconSourceUrl: rawIcon,
              iconLocked: Boolean(finalIcon),
              iconUpdatedTs: finalIcon ? nowTs : null,
              requirement: f.requirement ? (inc.requirement || "") : "",
              howTo: chosenHowTo,
              guideHowTo: chosenHowTo,
              aiHowTo: "",
              howToSource: chosenHowTo ? "guide" : null,
              detailUrl: inc.detailUrl || null,
              tags: f.tags ? (inc.tags || []) : [],
              dlcGroup: f.dlcGroup ? (inc.dlcGroup || null) : null,
              jsonProtectedFields: {
                name: true,
                enName: Boolean(f.enName && inc.enName),
                grade: Boolean(f.grade),
                iconUrl: Boolean(finalIcon),
                requirement: Boolean(f.requirement && inc.requirement),
                howTo: Boolean(chosenHowTo),
                tags: Boolean(f.tags && inc.tags?.length),
                dlcGroup: Boolean(f.dlcGroup && inc.dlcGroup),
              },
            };
          }

          // row.status === "matched" (fusión campo por campo según lo que el usuario marcó!)
          const chosenName = f.name && inc?.name ? inc.name : cur.name;
          const chosenEnName = f.enName && inc?.enName ? inc.enName : (cur.enName || "");
          const chosenGrade = f.grade && inc?.grade ? inc.grade : cur.grade;

          let chosenIcon = cur.iconUrl || null;
          let chosenIconSource = cur.iconSourceUrl || null;
          let chosenIconLocked = Boolean(cur.iconLocked);
          let chosenIconTs = cur.iconUpdatedTs || null;
          if (f.iconUrl && inc?.iconUrl) {
            chosenIcon = bakedMap.get(inc.iconUrl) || inc.iconUrl;
            chosenIconSource = inc.iconUrl;
            chosenIconLocked = true;
            chosenIconTs = nowTs;
          }

          const chosenReq = f.requirement && inc?.requirement ? inc.requirement : (cur.requirement || "");

          let chosenHowTo = cur.howTo || "";
          let chosenGuideHowTo = cur.guideHowTo || (cur.howToSource !== "ai" ? cur.howTo || "" : "");
          let chosenAiHowTo = cur.aiHowTo || (cur.howToSource === "ai" ? cur.howTo || "" : "");
          let chosenHowToSource = cur.howToSource || null;
          if (f.howTo && inc?.howTo) {
            chosenHowTo = inc.howTo;
            chosenGuideHowTo = inc.howTo;
            chosenHowToSource = chosenAiHowTo ? "both" : "guide";
          }

          const chosenTags = f.tags && inc?.tags ? inc.tags : (cur.tags || []);
          const chosenDlc = f.dlcGroup ? (inc?.dlcGroup ?? null) : (cur.dlcGroup ?? null);

          const prevTrJsonProt = { ...(cur.jsonProtectedFields || {}) };
          if (f.name && inc?.name) prevTrJsonProt.name = true;
          if (f.enName && inc?.enName) prevTrJsonProt.enName = true;
          if (f.grade && inc?.grade) prevTrJsonProt.grade = true;
          if (f.iconUrl && inc?.iconUrl) prevTrJsonProt.iconUrl = true;
          if (f.requirement && inc?.requirement) prevTrJsonProt.requirement = true;
          if (f.howTo && inc?.howTo) prevTrJsonProt.howTo = true;
          if (f.tags && inc?.tags?.length) prevTrJsonProt.tags = true;
          if (f.dlcGroup && inc?.dlcGroup !== undefined) prevTrJsonProt.dlcGroup = true;

          return {
            ...cur,
            name: chosenName,
            nameLocked: Boolean((f.name && inc?.name) || cur.nameLocked),
            enName: chosenEnName,
            grade: chosenGrade,
            iconUrl: chosenIcon,
            iconSourceUrl: chosenIconSource,
            iconLocked: chosenIconLocked,
            iconUpdatedTs: chosenIconTs,
            requirement: chosenReq,
            howTo: chosenHowTo,
            guideHowTo: chosenGuideHowTo,
            aiHowTo: chosenAiHowTo,
            howToSource: chosenHowToSource,
            tags: chosenTags,
            dlcGroup: chosenDlc,
            jsonProtectedFields: prevTrJsonProt,
          };
        });
      }

      const prevJsonSpecsProt = replaceAllApp ? {} : { ...(prevTrData?.json_protected_specs || {}) };
      const mergedRawSpecs = replaceAllApp ? {} : { ...(prevTrData?.specs || {}) };
      for (const sf of draft.specFields || []) {
        if (sf.selected && sf.hasIncoming) {
          mergedRawSpecs[sf.key] = sf.incomingVal;
          prevJsonSpecsProt[sf.key] = true;
        }
      }
      const baseForSpecs = finalTrophies.filter((t) => !t.dlcGroup);
      const finalSpecs = normalizeSpecsObject(
        mergedRawSpecs,
        baseForSpecs.length ? baseForSpecs : finalTrophies,
        updatedGame.hltb || null,
      );

      const trPayload = {
        ...(prevTrData || {}),
        sourceId: replaceAllApp ? "manual_json" : (prevTrData?.sourceId || "manual_json"),
        psnEnglishTitle: updatedGame.english_title || chosenTitle,
        sourceUrl: draft.sourceUrl || prevTrData?.sourceUrl || null,
        consoleBadge: draft.consoleBadge || prevTrData?.consoleBadge || "PS5",
        expectedTotalTrophies: finalTrophies.length,
        partialLoading: false,
        completedAllBatches: true,
        manual_override: Boolean(hasTrophyRows || prevTrData?.manual_override),
        ...(replaceAllApp ? { replaced_all_ts: nowTs } : {}),
        json_protected_specs: prevJsonSpecsProt,
        specs: finalSpecs,
        counts: tallyManualTrophies(baseForSpecs.length ? baseForSpecs : finalTrophies),
        trophies: finalTrophies,
        iconsResolved: finalTrophies.length > 0 && finalTrophies.every((t) => Boolean(t.iconUrl)),
        roadmap: replaceAllApp ? [] : (prevTrData?.roadmap || []),
      };

      await saveCachedTrophies(draft.resolvedUrl, trPayload, {
        allowPreviewBulkOverride: true,
        replaceAllExisting: replaceAllApp,
      });

      // Limpiar marcas de trofeos completados huérfanos si se eliminaron trofeos antiguos de la App
      if (hasTrophyRows) {
        try {
          const prog = await getGameProgress(draft.resolvedUrl);
          if (Array.isArray(prog?.completedTrophies) && prog.completedTrophies.length > 0) {
            const validIds = new Set(finalTrophies.map((t) => t.id));
            const remapped = Array.from(
              new Set(
                prog.completedTrophies
                  .map((oldId) => (validIds.has(oldId) ? oldId : oldToNewIdMap.get(oldId) || null))
                  .filter((id) => id && validIds.has(id)),
              ),
            );
            if (
              remapped.length !== prog.completedTrophies.length ||
              remapped.some((id, idx) => id !== prog.completedTrophies[idx])
            ) {
              await saveGameProgress(draft.resolvedUrl, {
                completedTrophies: remapped,
                prePlatinumTrophies: null,
              });
            }
          }
        } catch {
          // ignore
        }
      }

      const verifiedRec = await getCachedTrophies(draft.resolvedUrl).catch(() => null);
      lastUpdatedTrophies = verifiedRec?.data || trPayload;
      savedTrophiesCount = finalTrophies.length;
      if (replaceAllApp) {
        pushLog(
          "OK",
          `[${chosenTitle}] Trofeos previos de la App eliminados: guardados únicamente los ${savedTrophiesCount} trofeos del JSON.`,
        );
      }
    }

    // Marcar/actualizar en Favoritos y Jugando
    const textSectionsCount = (updatedGame.sections || [])
      .flatMap((g) => g.items || [])
      .filter((i) => i.kind !== "video" && i.kind !== "external_web").length;

    await saveFavorite({
      url: draft.resolvedUrl,
      name: updatedGame.title,
      slug: updatedGame.slug,
      cover: updatedGame.custom_cover_art || updatedGame.cover_art || updatedGame.cover || null,
      platform: updatedGame.platform || null,
      release: updatedGame.release || null,
      metacritic_score: updatedGame.metacritic_score ?? null,
      hltb_main: updatedGame.hltb?.main ?? null,
      has_guide: !updatedGame.is_catalog_only && textSectionsCount > 0,
      total_sections: textSectionsCount,
      offline_ready: false,
    });

    const existingPlay = await getPlaying(draft.resolvedUrl).catch(() => null);
    if (existingPlay) {
      await savePlaying({
        ...existingPlay,
        name: updatedGame.title,
        cover: updatedGame.custom_cover_art || updatedGame.cover_art || existingPlay.cover || null,
        platform: updatedGame.platform || existingPlay.platform,
        release: updatedGame.release || existingPlay.release || null,
        metacritic_score: updatedGame.metacritic_score ?? existingPlay.metacritic_score,
        hltb_main: updatedGame.hltb?.main ?? existingPlay.hltb_main,
        trophies_cached: savedTrophiesCount > 0 || existingPlay.trophies_cached,
      });
    }

    updatedCount += 1;
    pushLog(
      "OK",
      `[${updatedGame.title}] Cambios seleccionados aplicados (${savedTrophiesCount > 0 ? `${savedTrophiesCount} trofeos finales` : "ficha actualizada"}).`,
    );
  }

  queryClient.invalidateQueries();
  scheduleAutoCloudSync(800, { urgent: true });

  return {
    ok: updatedCount > 0,
    updatedCount,
    lastUpdatedGame,
    lastUpdatedTrophies,
    logs,
  };
}

/**
 * Compatibilidad directa en caso de llamada programática sin UI.
 */
export async function applyManualGamesJsonPayload(
  rawJsonText,
  { mode = "single", targetGameUrl = "" } = {},
) {
  const prep = await prepareManualGamesJsonPreview(rawJsonText, { mode, targetGameUrl });
  if (!prep.ok) {
    return { ok: false, updatedCount: 0, logs: prep.logs };
  }
  const res = await commitManualGamesPreviewSelection(prep.draftGames);
  return {
    ok: res.ok,
    updatedCount: res.updatedCount,
    logs: [...prep.logs, ...res.logs],
  };
}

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
  getPlaying,
  saveCachedGame,
  saveCachedTrophies,
  saveFavorite,
  savePlaying,
} from "./db";
import { extractYoutubeIdFromUrl } from "./scrapers";
import { scheduleAutoCloudSync } from "./cloudSync";
import { queryClient } from "./queryClient";
import { normalize } from "./utils";

export function buildSingleGameRequestTemplate(prefillName = "") {
  return {
    _instrucciones_para_ia:
      "PLANTILLA DE SOLICITUD INDIVIDUAL PARA GUÍAS DOWNLOADER (v31): Al recibir este archivo relleno por el usuario, genera y devuélvele un archivo JSON válido con schema 'guias-downloader-manual-ficha-v1' (mode: 'single') que contenga todos los datos reales verificados del juego indicado en 'solicitud.nombre_juego': title, english_title, platform, developer, publisher, release, cover_art (URL vertical HD), metacritic_score (número 0-100), metacritic_link, hltb ({ main, main_extra, completionist } en horas numéricas), youtube_url (enlace YouTube gameplay español real), screenshots (array de hasta 9 URLs horizontales 16:9 reales in-game, sin miniaturas de YouTube), y trophiesData ({ consoleBadge: 'PS5'|'PS4', specs: { hours, difficulty, minPlaythroughs, onlineTrophies, missableTrophies, difficultyAffects, cheatsAffect, requiresPsPlus }, trophies: [lista oficial completa de Sony PSN España en castellano con name, enName, grade ('platinum'|'gold'|'silver'|'bronze'), iconUrl (PNG oficial de PSN si disponible o null), requirement (descripción oficial exacta), howTo (explicación clara de cómo lograrlo), tags (['Perdible'|'Online'|'Historia'])] }).",
    schema: "guias-downloader-solicitud-ia-v1",
    modo: "individual",
    solicitud: {
      nombre_juego: prefillName || "ESCRIBE_AQUI_EL_NOMBRE_DEL_JUEGO",
      plataforma_preferida: "PS5",
      notas_opcionales: "",
    },
  };
}

export function buildBatchGamesRequestTemplate() {
  return {
    _instrucciones_para_ia:
      "PLANTILLA DE SOLICITUD MÚLTIPLE (LISTADO) PARA GUÍAS DOWNLOADER (v31): Al recibir este archivo con la lista de juegos en 'lista_juegos', genera y devuélvele un único archivo JSON válido con schema 'guias-downloader-manual-ficha-v1' y mode: 'batch', incluyendo el array 'games': [ ... ] con un objeto completo e individual por cada juego pedido. Cada objeto dentro de 'games' debe incluir: title, english_title, platform, developer, publisher, release, cover_art (URL vertical HD), metacritic_score (número), metacritic_link, hltb ({ main, main_extra, completionist }), youtube_url (enlace gameplay español), screenshots (hasta 9 URLs horizontales in-game reales sin miniaturas de YouTube), y trophiesData ({ consoleBadge, specs (las 8 filas del Platino), trophies (lista oficial Sony PSN España con name, grade, iconUrl, requirement, howTo, tags) }). La app creará o actualizará cada juego individualmente y lo marcará en Favoritos.",
    schema: "guias-downloader-solicitud-ia-v1",
    modo: "listado_multiple",
    plataforma_por_defecto: "PS5",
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
      });
    }
  }

  return Array.from(map.values()).sort((a, b) =>
    (a.title || "").localeCompare(b.title || "", "es", { sensitivity: "base" }),
  );
}

/**
 * Procesa e importa un JSON manual (Modo Individual o Modo Listado Múltiple) con registro detallado de diagnóstico.
 */
export async function applyManualGamesJsonPayload(
  rawJsonText,
  { mode = "single", targetGameUrl = "" } = {},
) {
  const logs = [];
  const pushLog = (level, msg) => {
    logs.push({
      time: new Date().toLocaleTimeString("es-ES"),
      level, // "OK" | "WARN" | "ERR" | "INFO"
      msg,
    });
  };

  let parsed;
  try {
    parsed = typeof rawJsonText === "string" ? JSON.parse(rawJsonText) : rawJsonText;
  } catch (err) {
    pushLog("ERR", `Error de sintaxis JSON: ${err?.message || "archivo mal formado"}. Verifica comas y comillas.`);
    return { ok: false, updatedCount: 0, logs };
  }

  if (!parsed || typeof parsed !== "object") {
    pushLog("ERR", "El archivo JSON está vacío o no contiene un objeto válido.");
    return { ok: false, updatedCount: 0, logs };
  }

  // Detectar si el usuario subió por error la plantilla de solicitud vacía en vez del JSON de respuesta
  if (parsed.schema === "guias-downloader-solicitud-ia-v1" && !parsed.games && !parsed.game && !parsed.title) {
    pushLog(
      "WARN",
      "Has subido la Plantilla de Solicitud. Esa plantilla es para enviársela primero al asistente en el chat y que te devuelva el JSON relleno con los datos del juego.",
    );
    return { ok: false, updatedCount: 0, logs };
  }

  // Extraer lista de entradas de juego según formato (array directo, { games: [...] }, { game: {...} } o ficha raíz {...})
  let entries = [];
  if (Array.isArray(parsed)) {
    entries = parsed;
  } else if (Array.isArray(parsed.games)) {
    entries = parsed.games;
  } else if (parsed.game && typeof parsed.game === "object") {
    entries = [parsed.game];
  } else if (parsed.title || parsed.name || parsed.trophiesData || parsed.trophies || parsed.screenshots) {
    entries = [parsed];
  }

  if (entries.length === 0) {
    pushLog(
      "ERR",
      "No se encontraron datos de juegos en el JSON. Se esperaba un objeto con 'title'/'games' o una lista de fichas.",
    );
    return { ok: false, updatedCount: 0, logs };
  }

  if (mode === "single" && entries.length > 1) {
    pushLog(
      "INFO",
      `Se detectaron ${entries.length} juegos en el archivo: cambiando automáticamente a importación de listado múltiple.`,
    );
  }

  const guidesIndex = await getAllGuidesIndex().catch(() => []);
  const allFavs = await getAllFavorites().catch(() => []);
  const allPlay = await getAllPlaying().catch(() => []);

  let updatedCount = 0;

  for (let idx = 0; idx < entries.length; idx += 1) {
    const item = entries[idx];
    if (!item || typeof item !== "object") {
      pushLog("WARN", `Entrada #${idx + 1} ignorada: no es un objeto válido.`);
      continue;
    }

    const rawTitle = String(item.title || item.name || "").trim();
    const useExplicitTarget = mode === "single" && entries.length === 1 && Boolean(targetGameUrl);

    let resolvedUrl = useExplicitTarget ? targetGameUrl : String(item.url || "").trim();
    let existingFicha = resolvedUrl ? await getCachedGame(resolvedUrl).catch(() => null) : null;

    // Si no viene URL fija (ej. Modo Listado Múltiple con 5 juegos nuevos), buscar si coincide con Jugando, Favoritos o con una guía existente de Eliteguías!
    if (!resolvedUrl) {
      if (!rawTitle) {
        pushLog("ERR", `Juego #${idx + 1}: falta el campo obligatorio 'title' (nombre del juego).`);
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

    const finalTitle = rawTitle || existingFicha?.title || "Juego importado";
    const slug = existingFicha?.slug || toCleanSlug(finalTitle);
    const isCatalog =
      existingFicha?.is_catalog_only ??
      (resolvedUrl.startsWith("catalog://") && !(existingFicha?.sections?.length > 0));

    // Portada
    const incomingCover = String(item.cover_art || item.custom_cover_art || item.cover || "").trim() || null;
    if (incomingCover && !/^https?:\/\//i.test(incomingCover)) {
      pushLog("WARN", `[${finalTitle}] La URL de portada ('cover_art') no empieza por http(s):// y fue omitida.`);
    }
    const validCover = incomingCover && /^https?:\/\//i.test(incomingCover) ? incomingCover : null;

    // Capturas de Gameplay
    let validScreenshots = existingFicha?.screenshots || [];
    if (Array.isArray(item.screenshots)) {
      const filteredShots = item.screenshots
        .map((u) => String(u || "").trim())
        .filter((u) => /^https?:\/\//i.test(u));
      if (filteredShots.length < item.screenshots.length) {
        pushLog(
          "WARN",
          `[${finalTitle}] Se descartaron ${item.screenshots.length - filteredShots.length} URLs de imágenes mal formadas.`,
        );
      }
      if (filteredShots.length > 0) {
        validScreenshots = filteredShots.slice(0, 9);
      }
    }

    // Vídeo Gameplay YouTube
    const rawYt = item.youtube_embed || item.youtube_url || "";
    let ytEmbed = existingFicha?.youtube_embed || null;
    if (rawYt) {
      const parsedEmbed = resolveYoutubeEmbedUrl(rawYt);
      if (parsedEmbed) {
        ytEmbed = parsedEmbed;
      } else {
        pushLog("WARN", `[${finalTitle}] No se pudo extraer un ID válido de YouTube desde '${rawYt}'.`);
      }
    }

    // HowLongToBeat
    let hltbObj = existingFicha?.hltb || null;
    if (item.hltb && typeof item.hltb === "object") {
      const toNum = (v) => (v !== null && v !== undefined && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : null);
      hltbObj = {
        main: toNum(item.hltb.main) ?? existingFicha?.hltb?.main ?? null,
        main_extra: toNum(item.hltb.main_extra ?? item.hltb.mainExtra) ?? existingFicha?.hltb?.main_extra ?? null,
        completionist: toNum(item.hltb.completionist) ?? existingFicha?.hltb?.completionist ?? null,
        name: finalTitle,
      };
    }

    // Metacritic
    const mcScore =
      item.metacritic_score !== undefined && item.metacritic_score !== null && !Number.isNaN(Number(item.metacritic_score))
        ? Math.round(Number(item.metacritic_score))
        : (existingFicha?.metacritic_score ?? null);
    const mcLink = String(item.metacritic_link || existingFicha?.metacritic_link || "").trim() || null;

    const updatedGame = {
      ...(existingFicha || {}),
      url: resolvedUrl,
      slug,
      title: finalTitle,
      original_title: existingFicha?.original_title || finalTitle,
      custom_title: rawTitle || existingFicha?.custom_title || null,
      english_title: String(item.english_title || existingFicha?.english_title || finalTitle).trim(),
      platform: String(item.platform || existingFicha?.platform || "PS5").trim(),
      developer: item.developer !== undefined ? String(item.developer || "").trim() || null : (existingFicha?.developer ?? null),
      publisher: item.publisher !== undefined ? String(item.publisher || "").trim() || null : (existingFicha?.publisher ?? null),
      release: item.release !== undefined ? String(item.release || "").trim() || null : (existingFicha?.release ?? null),
      cover: validCover || existingFicha?.cover || null,
      cover_art: validCover || existingFicha?.cover_art || null,
      custom_cover_art: validCover || existingFicha?.custom_cover_art || null,
      banner: existingFicha?.banner || validCover || null,
      sections: existingFicha?.sections || [],
      has_text_guide: Boolean(existingFicha?.sections?.length) && !isCatalog,
      is_catalog_only: isCatalog,
      metacritic_score: mcScore,
      metacritic_link: mcLink,
      hltb: hltbObj,
      youtube_embed: ytEmbed,
      youtube_link:
        existingFicha?.youtube_link ||
        `https://www.youtube.com/results?search_query=${encodeURIComponent(`${finalTitle} gameplay español`)}`,
      screenshots: validScreenshots,
      extras_loaded: true,
      extras_version: 10,
      manual_json_override: true,
      cached_at: new Date().toISOString(),
      updated_ts: Date.now(),
    };

    await saveCachedGame(updatedGame);

    // Trofeos PlayStation (si vienen en trophiesData o trophies)
    const rawTrBlock = item.trophiesData || (Array.isArray(item.trophies) ? { trophies: item.trophies, specs: item.specs } : null);
    let savedTrophiesCount = 0;

    if (rawTrBlock && Array.isArray(rawTrBlock.trophies) && rawTrBlock.trophies.length > 0) {
      const prevTr = await getCachedTrophies(resolvedUrl).catch(() => null);
      const formattedList = rawTrBlock.trophies
        .map((tr, tIdx) => {
          const name = String(tr?.name || "").trim();
          if (!name) return null;
          const icon = tr?.iconUrl && /^https?:\/\//i.test(String(tr.iconUrl).trim()) ? String(tr.iconUrl).trim() : null;
          return {
            id: `${toCleanSlug(name).slice(0, 44)}-${tIdx + 1}`,
            name,
            enName: String(tr?.enName || "").trim(),
            grade: normalizeManualGrade(tr?.grade, tIdx),
            iconUrl: icon,
            requirement: String(tr?.requirement || tr?.description || "").trim(),
            howTo: String(tr?.howTo || tr?.guide || "").trim(),
            howToSource: tr?.howToSource || (String(tr?.howTo || tr?.guide || "").trim() ? "guide" : null),
            detailUrl: tr?.detailUrl || null,
            tags: Array.isArray(tr?.tags) ? tr.tags.filter(Boolean) : [],
          };
        })
        .filter(Boolean);

      if (formattedList.length > 0) {
        const rawSpecs = rawTrBlock.specs || {};
        const specs = {
          hours: String(rawSpecs.hours || prevTr?.data?.specs?.hours || "--"),
          difficulty: String(rawSpecs.difficulty || prevTr?.data?.specs?.difficulty || "--"),
          minPlaythroughs: String(rawSpecs.minPlaythroughs || prevTr?.data?.specs?.minPlaythroughs || "--"),
          onlineTrophies: String(rawSpecs.onlineTrophies ?? prevTr?.data?.specs?.onlineTrophies ?? "--"),
          missableTrophies: String(rawSpecs.missableTrophies ?? prevTr?.data?.specs?.missableTrophies ?? "--"),
          difficultyAffects: String(rawSpecs.difficultyAffects || prevTr?.data?.specs?.difficultyAffects || "--"),
          cheatsAffect: String(rawSpecs.cheatsAffect || prevTr?.data?.specs?.cheatsAffect || "--"),
          requiresPsPlus: String(rawSpecs.requiresPsPlus || prevTr?.data?.specs?.requiresPsPlus || "--"),
        };

        const trPayload = {
          sourceId: "manual_json",
          psnEnglishTitle: updatedGame.english_title || finalTitle,
          sourceUrl: rawTrBlock.sourceUrl || null,
          consoleBadge: rawTrBlock.consoleBadge === "PS4" ? "PS4" : "PS5",
          expectedTotalTrophies: formattedList.length,
          partialLoading: false,
          completedAllBatches: true,
          manual_override: true,
          specs,
          counts: tallyManualTrophies(formattedList),
          trophies: formattedList,
          iconsResolved: formattedList.every((t) => Boolean(t.iconUrl)),
          roadmap: [],
        };

        await saveCachedTrophies(resolvedUrl, trPayload);
        savedTrophiesCount = formattedList.length;
      }
    }

    // REGLA OBLIGATORIA: Todo juego subido manualmente por plantilla queda marcado automáticamente en FAVORITOS
    const textSectionsCount = (updatedGame.sections || [])
      .flatMap((g) => g.items || [])
      .filter((i) => i.kind !== "video" && i.kind !== "external_web").length;

    await saveFavorite({
      url: resolvedUrl,
      name: updatedGame.title,
      slug: updatedGame.slug,
      cover: updatedGame.custom_cover_art || updatedGame.cover_art || updatedGame.cover || null,
      platform: updatedGame.platform || null,
      metacritic_score: updatedGame.metacritic_score ?? null,
      hltb_main: updatedGame.hltb?.main ?? null,
      has_guide: !updatedGame.is_catalog_only && textSectionsCount > 0,
      total_sections: textSectionsCount,
      offline_ready: false,
    });

    // Si además estaba en Jugando, actualizar también su tarjeta en Jugando
    const existingPlay = await getPlaying(resolvedUrl).catch(() => null);
    if (existingPlay) {
      await savePlaying({
        ...existingPlay,
        name: updatedGame.title,
        cover: updatedGame.custom_cover_art || updatedGame.cover_art || existingPlay.cover || null,
        platform: updatedGame.platform || existingPlay.platform,
        metacritic_score: updatedGame.metacritic_score ?? existingPlay.metacritic_score,
        hltb_main: updatedGame.hltb?.main ?? existingPlay.hltb_main,
        trophies_cached: savedTrophiesCount > 0 || existingPlay.trophies_cached,
      });
    }

    updatedCount += 1;
    const summaryParts = [
      validCover ? "portada OK" : "sin portada nueva",
      `${validScreenshots.length} imágenes`,
      ytEmbed ? "vídeo OK" : "sin vídeo",
      mcScore != null ? `MC ${mcScore}` : null,
      hltbObj?.main ? `HLTB ${hltbObj.main}h` : null,
      savedTrophiesCount > 0 ? `${savedTrophiesCount} trofeos` : "sin trofeos en JSON",
      "marcado en Favoritos ♥",
    ]
      .filter(Boolean)
      .join(" · ");

    pushLog("OK", `[${finalTitle}] Actualizado y protegido sin caducidad (${summaryParts}).`);
  }

  queryClient.invalidateQueries();
  scheduleAutoCloudSync();

  return {
    ok: updatedCount > 0,
    updatedCount,
    logs,
  };
}

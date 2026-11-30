"use strict";
/* EXPEDIENTE ES — Protocolo de Infiltración (Motor lógico 100% offline) */

/* ==========================================================================
   CONEXIÓN AL WEBHOOK DE GOOGLE SHEETS (GOOGLE APPS SCRIPT)
   ========================================================================== */
const WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbx9Supz_QAPtnOT0afclWaisYv-bA80Tx16GUlxI45xqGCjN21VwzvyPDVKF4bEJv4pIQ/exec';

/* ==========================================================================
   REGLA GLOBAL DE CATEGORÍA ACTIVA (solo categorías cerradas en verde)
   El Auditor de Densidad lee PROMPTS completo, sin filtrar.
   ========================================================================== */
const MIN_PALABRAS_CATEGORIA = 400;

function esCategoriaCompleta(prompt) {
  if (!prompt || !prompt.answers) return false;
  return Object.keys(prompt.answers).length >= MIN_PALABRAS_CATEGORIA;
}

/* ==========================================================================
   REGISTRO HISTÓRICO GLOBAL PERMANENTE DE RECLAMACIONES (ANTI-DUPLICADOS)
   ========================================================================== */
/** Normaliza a minúsculas sin tildes vocálicas ni signos, preservando la letra 'ñ'. */
function normalizarTexto(palabra) {
  if (!palabra) return "";
  let s = String(palabra).toLowerCase().trim();
  s = s.replace(/n\u0303/g, "\u0001").replace(/ñ/g, "\u0001");
  s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  s = s.replace(/\u0001/g, "ñ");
  s = s.replace(/[-_./\\]+/g, " ");
  s = s.replace(/[^a-z0-9ñ\s]/g, " ").replace(/\s+/g, " ").trim();
  return s;
}

/** Retira artículos/determinantes iniciales (ES/EN) seguidos de una palabra de >= 2 caracteres. */
function quitarArticulosIniciales(textoNorm) {
  if (!textoNorm) return '';
  let actual = textoNorm.trim();
  const reArt = /^(?:el|la|los|las|lo|un|una|unos|unas|al|del|the|a|an)\s+(?=\S{2,})/i;
  while (reArt.test(actual)) {
    const siguiente = actual.replace(reArt, '').trim();
    if (!siguiente || siguiente === actual) break;
    actual = siguiente;
  }
  return actual || textoNorm;
}

/** Genera equivalencias regulares de singular y plural para una palabra individual (>= 4 chars). */
function _variantesPalabraNumero(palabra) {
  const vars = new Set([palabra]);
  if (!palabra || palabra.length < 4) return vars;

  // De plural a singular
  if (palabra.endsWith('ces') && palabra.length > 4) {
    vars.add(palabra.slice(0, -3) + 'z');
  }
  if (palabra.endsWith('es') && palabra.length > 4) {
    vars.add(palabra.slice(0, -2));
  }
  if (palabra.endsWith('s') && !palabra.endsWith('ss') && palabra.length > 3) {
    vars.add(palabra.slice(0, -1));
  }

  // De singular a plural
  if (palabra.endsWith('z')) {
    vars.add(palabra.slice(0, -1) + 'ces');
  } else if (/[aeiou]$/.test(palabra)) {
    vars.add(palabra + 's');
  } else if (/[dlnrj]$/.test(palabra)) {
    vars.add(palabra + 'es');
  }
  return vars;
}

/** Genera equivalencias regulares de singular y plural (-s, -es, -z <-> -ces) para términos y sintagmas cortos. */
function generarVariantesNumero(textoNorm) {
  const variantes = new Set([textoNorm]);
  if (!textoNorm || textoNorm.length < 4) return variantes;

  for (const v of _variantesPalabraNumero(textoNorm)) {
    variantes.add(v);
  }

  const tokens = textoNorm.split(/\s+/).filter(Boolean);
  if (tokens.length === 2) {
    const v1 = _variantesPalabraNumero(tokens[0]);
    const v2 = _variantesPalabraNumero(tokens[1]);
    for (const a of v1) {
      for (const b of v2) {
        variantes.add(`${a} ${b}`);
      }
    }
  } else if (tokens.length >= 3) {
    for (const a of _variantesPalabraNumero(tokens[0])) {
      variantes.add([a, ...tokens.slice(1)].join(' '));
    }
    for (const b of _variantesPalabraNumero(tokens[tokens.length - 1])) {
      variantes.add([...tokens.slice(0, -1), b].join(' '));
    }
  }

  return variantes;
}

/** Devuelve la forma canónica (normalizada y sin artículo inicial) para control anti-duplicados. */
function obtenerFormaCanonica(texto) {
  return quitarArticulosIniciales(normalizarTexto(texto));
}

/** Indica si una categoría permite variantes de número (desactivado en infinitivo/singular/plural estricto). */
function permiteVariantesNumero(prompt) {
  const tituloNorm = normalizarTexto(
    prompt && (prompt.texto || prompt.title || prompt.promptTitle || "")
  );
  if (!tituloNorm) return true;
  return !/\b(?:en\s+infinitivo|verbo\s+en\s+infinitivo|en\s+singular|en\s+plural)\b/i.test(tituloNorm);
}

/** Construye el conjunto de formas candidatas combinando artículos iniciales y variantes de número. */
function generarFormasCandidatas(textoNorm, incluirNumero = true) {
  const formas = new Set();
  if (!textoNorm) return formas;
  const sinArt = quitarArticulosIniciales(textoNorm);
  formas.add(textoNorm);
  if (sinArt) formas.add(sinArt);

  if (incluirNumero) {
    for (const base of [textoNorm, sinArt]) {
      if (!base) continue;
      for (const v of generarVariantesNumero(base)) {
        formas.add(v);
        const vSinArt = quitarArticulosIniciales(v);
        if (vSinArt) formas.add(vSinArt);
      }
    }
  }
  return formas;
}

function resolverPromptId(promptOrId) {
  if (!promptOrId) return "";
  if (typeof promptOrId === "object") {
    if (promptOrId.id) return String(promptOrId.id).trim().toLowerCase();
    if (promptOrId.promptId) return String(promptOrId.promptId).trim().toLowerCase();
  }
  const str = String(promptOrId).trim();
  if (/^[a-z0-9]+-[a-z0-9]+$/i.test(str)) {
    return str.toLowerCase();
  }
  if (typeof PROMPTS !== "undefined" && Array.isArray(PROMPTS)) {
    const found = PROMPTS.find((pr) => pr && (pr.texto === str || pr.id === str));
    if (found && found.id) return found.id.toLowerCase();
  }
  return str.toLowerCase();
}

function resolverTituloCategoria(categoriaOrPrompt) {
  if (!categoriaOrPrompt) return "";
  if (typeof categoriaOrPrompt === "object") {
    if (categoriaOrPrompt.texto) return categoriaOrPrompt.texto;
    if (categoriaOrPrompt.promptTitle) return categoriaOrPrompt.promptTitle;
    if (categoriaOrPrompt.categoria) return categoriaOrPrompt.categoria;
    if (categoriaOrPrompt.id && typeof PROMPTS !== "undefined" && Array.isArray(PROMPTS)) {
      const found = PROMPTS.find((pr) => pr && pr.id === categoriaOrPrompt.id);
      if (found && found.texto) return found.texto;
    }
  }
  const str = String(categoriaOrPrompt).trim();
  if (/^[a-z0-9]+-[a-z0-9]+$/i.test(str) && typeof PROMPTS !== "undefined" && Array.isArray(PROMPTS)) {
    const found = PROMPTS.find((pr) => pr && (pr.id.toLowerCase() === str.toLowerCase() || (pr.dailyId && pr.dailyId.toLowerCase() === str.toLowerCase())));
    if (found && found.texto) return found.texto;
  }
  return str;
}

function obtenerClaveReclamacion(categoriaOrPrompt, palabra) {
  const catTitulo = resolverTituloCategoria(categoriaOrPrompt);
  return `${normalizarTexto(catTitulo)}::${normalizarTexto(palabra)}`;
}

function obtenerReclamacionesGlobales() {
  try {
    return new Set(JSON.parse(localStorage.getItem('spyle_reclamaciones_globales')) || []);
  } catch {
    return new Set();
  }
}

function registrarReclamacionGlobal(categoriaOrPrompt, palabra) {
  const clave = obtenerClaveReclamacion(categoriaOrPrompt, palabra);
  const globales = obtenerReclamacionesGlobales();
  globales.add(clave);
  try {
    localStorage.setItem('spyle_reclamaciones_globales', JSON.stringify([...globales]));
  } catch (err) {
    console.warn("Error guardando spyle_reclamaciones_globales:", err);
  }
}

function yaFueReclamadaGlobalmente(categoriaOrPrompt, palabra) {
  const globales = obtenerReclamacionesGlobales();
  const norm = normalizarTexto(palabra);
  const sinArt = quitarArticulosIniciales(norm);
  const pId = resolverPromptId(categoriaOrPrompt);
  const catNorm = normalizarTexto(resolverTituloCategoria(categoriaOrPrompt));

  for (const variante of new Set([norm, sinArt].filter(Boolean))) {
    const clave = obtenerClaveReclamacion(categoriaOrPrompt, variante);
    if (globales.has(clave)) return true;

    // Compatibilidad con posibles claves históricas antiguas basadas en promptId
    if (pId && globales.has(`${pId}::${variante}`)) return true;
  }

  // Comprobar también si en globales quedó guardada una versión con artículo inicial de la misma palabra
  if (sinArt) {
    for (const claveGuardada of globales) {
      const sepIdx = claveGuardada.indexOf("::");
      if (sepIdx === -1) continue;
      const prefijoGuardado = claveGuardada.slice(0, sepIdx);
      const palabraGuardada = claveGuardada.slice(sepIdx + 2);
      if ((prefijoGuardado === catNorm || (pId && prefijoGuardado === pId)) &&
          quitarArticulosIniciales(palabraGuardada) === sinArt) {
        return true;
      }
    }
  }

  return false;
}

function sincronizarReclamacionesDesdeExpedientes() {
  try {
    const globales = obtenerReclamacionesGlobales();
    let huboNuevas = false;
    const palabrasExcluidas = ['pasta', 'spaghetti', 'iron lung', '3000 leguas', 'nemo', 'jaen'].map(normalizarTexto);

    // 1. Escanear todas las claves en localStorage
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;

      if (key.startsWith("spyle_expediente_") || key.startsWith("spyle_daily_state_")) {
        try {
          const raw = localStorage.getItem(key);
          if (!raw) continue;
          const exp = JSON.parse(raw);
          if (exp && Array.isArray(exp.rondas)) {
            exp.rondas.forEach((r) => {
              if (!r) return;
              const catTitulo = r.promptTitle || (r.prompt && r.prompt.texto) || resolverTituloCategoria(r.promptId);
              if (!catTitulo) return;

              if (Array.isArray(r.reclamaciones)) {
                r.reclamaciones.forEach((rc) => {
                  if (rc && rc.reclamada === true && rc.palabra) {
                    const pNorm = normalizarTexto(rc.palabra);
                    if (palabrasExcluidas.includes(pNorm)) return;
                    const clave = `${normalizarTexto(catTitulo)}::${pNorm}`;
                    if (!globales.has(clave)) {
                      globales.add(clave);
                      huboNuevas = true;
                    }
                  }
                });
              }
            });
          }
        } catch (e) {
          console.warn("Error migrando reclamaciones de expediente:", key, e);
        }
      }
    }

    // 2. Escaneo explícito de seguridad para días del calendario (manuales y mixtos)
    const maxScanDayRecl = Math.max(30, typeof dayNumber === "function" ? dayNumber() : 30);
    for (let d = 1; d <= maxScanDayRecl; d++) {
      const raw = localStorage.getItem(`spyle_expediente_dia${d}`) || localStorage.getItem(`spyle_daily_state_dia${d}`);
      if (raw) {
        try {
          const exp = JSON.parse(raw);
          if (exp && Array.isArray(exp.rondas)) {
            exp.rondas.forEach((r) => {
              if (!r) return;
              const catTitulo = r.promptTitle || (r.prompt && r.prompt.texto) || resolverTituloCategoria(r.promptId);
              if (!catTitulo) return;

              if (Array.isArray(r.reclamaciones)) {
                r.reclamaciones.forEach((rc) => {
                  if (rc && rc.reclamada === true && rc.palabra) {
                    const pNorm = normalizarTexto(rc.palabra);
                    if (palabrasExcluidas.includes(pNorm)) return;
                    const clave = `${normalizarTexto(catTitulo)}::${pNorm}`;
                    if (!globales.has(clave)) {
                      globales.add(clave);
                      huboNuevas = true;
                    }
                  }
                });
              }
            });
          }
        } catch {}
      }
    }

    // 3. Escaneo de suggestions_log si existiese
    try {
      const logs = store.get("suggestions_log", []);
      if (Array.isArray(logs)) {
        logs.forEach((item) => {
          if (item && item.suggestedWord) {
            const pNorm = normalizarTexto(item.suggestedWord);
            if (palabrasExcluidas.includes(pNorm)) return;
            const catTitulo = item.promptTitle || resolverTituloCategoria(item.promptId);
            if (catTitulo) {
              const clave = `${normalizarTexto(catTitulo)}::${pNorm}`;
              if (!globales.has(clave)) {
                globales.add(clave);
                huboNuevas = true;
              }
            }
          }
        });
      }
    } catch {}

    // 4. Migración de claves antiguas pId::palabra a tituloCategoria::palabra
    for (const clave of [...globales]) {
      const sepIdx = clave.indexOf("::");
      if (sepIdx !== -1) {
        const prefijo = clave.slice(0, sepIdx);
        const palabra = clave.slice(sepIdx + 2);
        if (/^[a-z0-9]+-[a-z0-9]+$/i.test(prefijo)) {
          const tit = resolverTituloCategoria(prefijo);
          if (tit && tit !== prefijo) {
            const nuevaClave = `${normalizarTexto(tit)}::${palabra}`;
            if (!globales.has(nuevaClave)) {
              globales.add(nuevaClave);
              huboNuevas = true;
            }
          }
        }
      }
    }

    if (huboNuevas) {
      localStorage.setItem("spyle_reclamaciones_globales", JSON.stringify([...globales]));
      console.log(`// RECLAMACIONES GLOBALES: Sincronizadas ${globales.size} reclamaciones únicas.`);
    }
  } catch (err) {
    console.warn("Error en sincronizarReclamacionesDesdeExpedientes:", err);
  }
}

/* ==========================================================================
   DESBLOQUEO DE RECLAMACIONES MARCADAS EN FALSO (LIMPIEZA PUNTUAL)
   ========================================================================== */
function sanearReclamacionesBloqueadas() {
  const palabrasObjetivo = ['pasta', 'spaghetti', 'iron lung', '3000 leguas', 'nemo', 'jaen'];
  const palabrasNormalizadas = palabrasObjetivo.map((w) => normalizarTexto(w));

  // 1. Eliminar de spyle_reclamaciones_globales
  try {
    const globales = obtenerReclamacionesGlobales();
    let modificado = false;
    for (const clave of [...globales]) {
      const sepIdx = clave.indexOf("::");
      const palabraClave = sepIdx !== -1 ? clave.slice(sepIdx + 2) : clave;
      if (palabrasNormalizadas.includes(normalizarTexto(palabraClave))) {
        globales.delete(clave);
        modificado = true;
      }
    }
    if (modificado) {
      localStorage.setItem('spyle_reclamaciones_globales', JSON.stringify([...globales]));
      console.log('[SPYLE // SANEAMIENTO] 6 palabras desbloqueadas de spyle_reclamaciones_globales:', palabrasObjetivo);
    }
  } catch (err) {
    console.warn("Error en sanearReclamacionesBloqueadas (globales):", err);
  }

  // 2. Marcar reclamada: false en todos los expedientes guardados
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (key.startsWith("spyle_expediente_") || key.startsWith("spyle_daily_state_")) {
        try {
          const raw = localStorage.getItem(key);
          if (!raw) continue;
          const exp = JSON.parse(raw);
          let cambiado = false;
          if (exp && Array.isArray(exp.rondas)) {
            exp.rondas.forEach((r) => {
              if (!r) return;
              if (Array.isArray(r.reclamaciones)) {
                r.reclamaciones.forEach((rc) => {
                  if (rc && rc.palabra && palabrasNormalizadas.includes(normalizarTexto(rc.palabra))) {
                    if (rc.reclamada === true) {
                      rc.reclamada = false;
                      cambiado = true;
                    }
                  }
                });
              }
            });
          }
          if (cambiado) {
            localStorage.setItem(key, JSON.stringify(exp));
            console.log(`[SPYLE // SANEAMIENTO] Expediente ${key}: palabras desbloqueadas a reclamada: false.`);
          }
        } catch (e) {}
      }
    }
  } catch (err) {
    console.warn("Error en sanearReclamacionesBloqueadas (expedientes):", err);
  }

  // 3. Limpiar del registro histórico suggestions_log
  try {
    const logs = store.get("suggestions_log", []);
    if (Array.isArray(logs) && logs.length > 0) {
      const logsFiltrados = logs.filter((item) => {
        if (!item || !item.suggestedWord) return true;
        return !palabrasNormalizadas.includes(normalizarTexto(item.suggestedWord));
      });
      if (logsFiltrados.length !== logs.length) {
        store.set("suggestions_log", logsFiltrados);
      }
    }
  } catch (e) {}
}

/* ==========================================================================
   FUNCIÓN ÚNICA Y CENTRALIZADA DE TRANSMISIÓN DE RECLAMACIONES
   ========================================================================== */
async function transmitirReclamacion(promptId, tituloCategoria, palabra) {
  if (!palabra || !tituloCategoria) return false;
  if (yaFueReclamadaGlobalmente(tituloCategoria, palabra)) return false;

  if (!WEBHOOK_URL || !WEBHOOK_URL.startsWith('https://script.google.com')) {
    console.error('[SPYLE // ERROR] URL del webhook inválida o ausente:', WEBHOOK_URL);
    return false;
  }

  const cleanTerm = palabra.trim();
  const payload = {
    category: tituloCategoria,
    categoria: tituloCategoria,
    word: cleanTerm,
    palabra: cleanTerm
  };

  try {
    await fetch(WEBHOOK_URL, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });

    registrarReclamacionGlobal(tituloCategoria, palabra);
    console.log('[SPYLE // TRANSMITIDO]', payload);
    return true;
  } catch (error) {
    console.error('[SPYLE // FALLO DE TRANSMISIÓN]', error);
    return false;
  }
}

// Compatibilidad retroactiva
function enviarSugerenciaAGoogle(promptIdOrTitle, palabraSugerida, optionalTitle = null) {
  const promptId = resolverPromptId(promptIdOrTitle);
  const promptTitulo = optionalTitle || (typeof promptIdOrTitle === "object" && promptIdOrTitle.texto)
    ? (optionalTitle || promptIdOrTitle.texto)
    : (typeof PROMPTS !== "undefined" && PROMPTS.find(pr => pr.id === promptId)?.texto || promptIdOrTitle);
  return transmitirReclamacion(promptId, promptTitulo, palabraSugerida);
}

const ROUNDS = 7;
const ROUND_SECONDS = 25;
const SPEED_BONUS_MIN_LEFT_MS = 19000; // Quedan 19 s o más (primeros 6 s de la ronda)
const SPEED_BONUS_MULT = 1.2;          // +20 % redondeado al alza
const COVER_UNITS_PER_POINT = 10;      // Escala operativa de cobertura (1 pt = 10 uds.)
const MAX_GAUGE_POINTS = 700;          // Escala visual lateral de 0 a 700 pts
const CHAPTER_PASS_POINTS = 250;       // Puntos mínimos para desclasificar siguiente capítulo
const CHAPTERS_PER_PACK = 3;           // Capítulos por dossier temático
const EPOCH = new Date(2026, 10, 7);   // Día #1 (hoy 8-nov-2026 = Día #2)

/* ---------- Niveles de Evaluación de Contrainteligencia ---------- */
const TIERS = {
  fail: {
    emoji: "⬛",
    nombre: "Delatado / Misión Fallida",
    pts: 0,
    state: "off",
    stamp: "[ TAPADERA COMPROMETIDA ]",
    subtext: "La tapadera cayó. Sin registro válido en los archivos locales.",
    channel: "ALERTA DE SEGURIDAD // AGENTE DESCUBIERTO"
  },
  plankton: {
    emoji: "📰",
    nombre: "Registro Turístico",
    pts: 10,
    state: "plankton",
    stamp: "[ REGISTRO TURÍSTICO · SUPERFICIAL ]",
    subtext: "Demasiado obvio. Cualquier civil extranjero conocería ese dato.",
    channel: "DICTAMEN // COBERTURA BÁSICA"
  },
  tooclever: {
    emoji: "🎭",
    nombre: "Tapadera Chapucera",
    pts: 25,
    state: "judge",
    stamp: "[ ALERTA: CLICHÉ SOSPECHOSO ]",
    subtext: "Gesto delatador: intento pretencioso de parecer nativo que levanta sospechas.",
    channel: "ADVERTENCIA // ANOMALÍA EN INTERROGATORIO"
  },
  schooler: {
    emoji: "🗂️",
    nombre: "Conocimiento de Campo",
    pts: 45,
    state: "schooler",
    stamp: "[ EXPEDIENTE APROBADO ]",
    subtext: "Referencia creíble y natural en una conversación callejera estándar.",
    channel: "DICTAMEN // APTO PARA DESPLIEGUE"
  },
  rare: {
    emoji: "🕵️",
    nombre: "Infiltración Profunda",
    pts: 65,
    state: "rare",
    stamp: "[ INFILTRACIÓN PROFUNDA ]",
    subtext: "Dominio propio de un residente veterano integrado en el terreno.",
    channel: "DICTAMEN // COBERTURA SÓLIDA"
  },
  deepcut: {
    emoji: "🗝️",
    nombre: "Alto Secreto / Archivo Reservado",
    pts: 85,
    state: "deepcut",
    stamp: "[ ALTO SECRETO · ARCHIVO RESERVADO ]",
    subtext: "Microcultura o marca local prácticamente invisible para forasteros.",
    channel: "CLASIFICACIÓN // ACCESO RESTRINGIDO"
  },
  trillion: {
    emoji: "🎖️",
    nombre: "Agente Durmiente Perfecto",
    pts: 100,
    state: "gold",
    stamp: "[ AGENTE DURMIENTE PERFECTO ]",
    subtext: "Precisión cultural milimétrica. Tapadera imposible de quebrar.",
    channel: "MÁXIMA DISTINCIÓN // INDETECTABLE"
  }
};

const PTS_TO_TIER = {
  0: "fail",
  10: "plankton",
  25: "tooclever",
  45: "schooler",
  50: "schooler",
  55: "rare",
  65: "rare",
  70: "rare",
  85: "deepcut",
  100: "trillion"
};

/* ---------- Catálogo Oficial de Condecoraciones Tácticas (10 Logros Clasificados) ---------- */
const ACHIEVEMENTS = [
  {
    id: "logro_doble_centenario",
    titulo: "Doble Agente Durmiente",
    icono: "🎖️",
    codigo: "CONDECORACIÓN // OP-01",
    desc: "Clava dos palabras de 100 puntos en una misma misión (partida de 7 rondas).",
    censurada: "Mérito confidencial. Requiere infiltración extrema doble (dos aciertos de 100 pts en una sola misión)."
  },
  {
    id: "logro_umbral_500",
    titulo: "Informe Sobresaliente",
    icono: "📁",
    codigo: "CONDECORACIÓN // OP-02",
    desc: "Consigue 500 o más puntos en una sola misión.",
    censurada: "Aptitud insuficiente. Requiere alcanzar un umbral mínimo de 500 puntos en un expediente."
  },
  {
    id: "logro_pleno_700",
    titulo: "Operativo Impecable",
    icono: "⭐",
    codigo: "CONDECORACIÓN // OP-03",
    desc: "Consigue un pleno perfecto de 700 puntos base (o más con multiplicadores) en una sola misión (todas las rondas de 100 pts).",
    censurada: "Perfección operativa exigida. Pleno absoluto de 7 rondas consecutivas de 100 puntos."
  },
  {
    id: "logro_reflejos_frio",
    titulo: "Gatillo Rápido",
    icono: "⚡",
    codigo: "CONDECORACIÓN // OP-04",
    desc: "Responde de forma válida en menos de 2,0 segundos en cualquier ronda activa.",
    censurada: "Tiempo de reacción insuficiente. Requiere dictamen válido en menos de 2,0 segundos de reloj."
  },
  {
    id: "logro_pleno_velocidad",
    titulo: "Carrera de Espías",
    icono: "⏱️",
    codigo: "CONDECORACIÓN // OP-05",
    desc: "Obtén la bonificación de velocidad (+20% por responder en <6s) en las 7 rondas de una misma misión.",
    censurada: "Misión contrarreloj. Requiere bonificación de velocidad mantenida en las 7 rondas de la sesión."
  },
  {
    id: "logro_tiro_limpio",
    titulo: "Sin Rastro",
    icono: "🎯",
    codigo: "CONDECORACIÓN // OP-06",
    desc: "Completa las 7 rondas de una misión sin registrar un solo intento fallido o no catalogado (100% de efectividad al primer intento).",
    censurada: "Fugas detectadas. Requiere completar las 7 rondas con efectividad quirúrgica sin fallos."
  },
  {
    id: "logro_al_limite",
    titulo: "Extracción In Extremis",
    icono: "⏳",
    codigo: "CONDECORACIÓN // OP-07",
    desc: "Acierta una palabra válida quedando menos de 1,0 segundo en el temporizador de la ronda.",
    censurada: "Extracción al borde del abismo. Requiere acierto válido con menos de 1,0 segundo en el temporizador."
  },
  {
    id: "logro_comodin_dorado",
    titulo: "Infiltración Duplicada",
    icono: "🃏",
    codigo: "CONDECORACIÓN // OP-08",
    desc: "Activa el comodín en una ronda y obtén una puntuación de Infiltración Profunda (≥65 pts), duplicando con éxito los puntos.",
    censurada: "Protocolo Doble Fondo. Requiere duplicar con éxito una ronda de 65 o más puntos con el comodín."
  },
  {
    id: "logro_veterano_red",
    titulo: "Red Durmiente",
    icono: "🌐",
    codigo: "CONDECORACIÓN // OP-09",
    desc: "Completa al menos 5 misiones completas (diarias o ilimitadas) acumulando un mínimo de 2.000 puntos totales históricos.",
    censurada: "Experiencia de campo acumulada. Requiere al menos 5 misiones finalizadas y 2.000 pts totales."
  },
  {
    id: "logro_criptografo",
    titulo: "Desclasificación Total",
    icono: "🗝️",
    codigo: "CONDECORACIÓN // OP-10",
    desc: "Descubre el Easter Egg diario y desbloquea el Archivo Histórico y Calendario de Misiones.",
    censurada: "Cifrado de máxima seguridad. Requiere introducir la clave Easter Egg y desclasificar el Calendario."
  }
];

// Alias de retrocompatibilidad
const ARCHIVES = ACHIEVEMENTS;

/* ---------- Marcador Persistente de Puntuación Acumulada (localStorage: spyle_puntos_totales) ---------- */
function getPuntosHistoricosTotales() {
  try {
    const raw = localStorage.getItem("spyle_puntos_totales");
    const val = parseInt(raw || "0", 10);
    return isNaN(val) ? 0 : val;
  } catch {
    return 0;
  }
}

/* ---------- Animacion progresiva de la barra lateral de aptitud segun puntuacion base (10 -> 100) ---------- */
const GAUGE_TIER_CLASSES = ["tier-low", "tier-mid", "tier-high", "tier-100"];
let gaugeAnimTimer = null;

function tramoPuntuacion(basePts) {
  if (basePts >= 100) return "tier-100";
  if (basePts >= 85) return "tier-high";
  if (basePts >= 45) return "tier-mid";
  return "tier-low";
}

/**
 * Debe llamarse ANTES de updateTelemetry(): fija la clase de tramo en la barra lateral y el marcador
 * (duracion/curva de la transicion) y la limpia al terminar para no bloquear turnos posteriores.
 */
function animarSubidaPuntuacion(basePts, ptsGanados) {
  const gauge = $("depth-gauge");
  const score = $("score-label");
  const gain = $("gauge-gain");
  if (!gauge || !basePts || basePts <= 0) return;
  const tramo = tramoPuntuacion(basePts);
  clearTimeout(gaugeAnimTimer);

  const limpiar = () => {
    gauge.classList.remove("gauge-anim", ...GAUGE_TIER_CLASSES);
    if (score) score.classList.remove("score-bump", ...GAUGE_TIER_CLASSES);
    if (gain) { gain.classList.remove("show", ...GAUGE_TIER_CLASSES); gain.textContent = ""; }
  };
  limpiar();
  void gauge.offsetWidth; // reiniciar animaciones CSS en cada turno

  gauge.classList.add("gauge-anim", tramo);
  if (score) score.classList.add("score-bump", tramo);
  if (gain) {
    gain.textContent = tramo === "tier-100"
      ? `\u2605 +${ptsGanados || basePts} \u00b7 AGENTE DURMIENTE`
      : `+${ptsGanados || basePts}`;
    gain.classList.add("show", tramo);
  }
  const reducido = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  gaugeAnimTimer = setTimeout(limpiar, reducido ? 400 : (tramo === "tier-100" ? 2600 : 1600));
}

/* ---------- Encuadre automatico con teclado virtual (movil / tablet) ---------- */
let encuadreRaf = 0;
function ajustarEncuadreTeclado(desplazar = true) {
  const vv = window.visualViewport;
  const input = $("answer-input");
  if (!vv || !input) return;
  const root = document.documentElement;
  const offset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
  const abierto = document.activeElement === input && offset > 80;
  root.style.setProperty("--keyboard-offset", abierto ? offset + "px" : "0px");
  document.body.classList.toggle("keyboard-open", abierto);
  if (!abierto || !desplazar) return;

  const prompt = document.querySelector(".prompt-container");
  const form = $("answer-form") || input;
  if (!prompt) return;
  const margen = 10;
  const visTop = vv.offsetTop + margen;
  const visBottom = vv.offsetTop + vv.height - margen;
  const top = prompt.getBoundingClientRect().top;
  const bottom = form.getBoundingClientRect().bottom;
  let delta = 0;
  if (top < visTop) {
    delta = top - visTop; // subir para mostrar el prompt
  } else if (bottom > visBottom) {
    delta = Math.min(bottom - visBottom, top - visTop); // bajar sin ocultar el prompt
  }
  if (Math.abs(delta) > 4) {
    window.scrollBy({ top: delta, behavior: "smooth" });
  }
}

function programarEncuadreTeclado(desplazar = true) {
  cancelAnimationFrame(encuadreRaf);
  encuadreRaf = requestAnimationFrame(() => ajustarEncuadreTeclado(desplazar));
}

(function initEncuadreTeclado() {
  try {
    const input = $("answer-input");
    if (!input) return;
    input.setAttribute("enterkeyhint", "send");
    input.setAttribute("autocapitalize", "off");
    input.setAttribute("autocorrect", "off");
    input.addEventListener("focus", () => {
      [60, 250, 500].forEach((ms) => setTimeout(() => programarEncuadreTeclado(true), ms));
    });
    input.addEventListener("blur", () => {
      setTimeout(() => {
        if (document.activeElement !== input) {
          document.documentElement.style.setProperty("--keyboard-offset", "0px");
          document.body.classList.remove("keyboard-open");
        }
      }, 120);
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", () => programarEncuadreTeclado(true));
      window.visualViewport.addEventListener("scroll", () => programarEncuadreTeclado(false));
    }
  } catch (err) {
    console.warn("Encuadre de teclado no disponible", err);
  }
})();

function actualizarMarcadorPuntosTotales(puntos, animar = false) {
  const el = $("marcador-puntos-totales");
  if (el) {
    el.textContent = Number(puntos || 0).toLocaleString("es-ES");
  }
  if (animar) {
    const pill = document.querySelector(".marcador-total-pill");
    if (pill) {
      pill.classList.remove("pulse-impact");
      void pill.offsetWidth; // Forzar reflow para reiniciar animación
      pill.classList.add("pulse-impact");
      setTimeout(() => pill.classList.remove("pulse-impact"), 350);
    }
  }
}

function sumarPuntosHistoricos(puntosGanados) {
  if (!puntosGanados || puntosGanados <= 0) return getPuntosHistoricosTotales();
  let puntosHistoricos = getPuntosHistoricosTotales();
  puntosHistoricos += puntosGanados;
  try {
    localStorage.setItem("spyle_puntos_totales", puntosHistoricos.toString());
  } catch { /* almacenamiento restringido */ }
  actualizarMarcadorPuntosTotales(puntosHistoricos, true);
  return puntosHistoricos;
}

/* ---------- Almacenamiento Local ---------- */
const store = {
  get(k, def) {
    try {
      let v = localStorage.getItem("spyle:" + k);
      if (!v) {
        v = localStorage.getItem("spyleES:" + k);
        if (v) {
          localStorage.setItem("spyle:" + k, v);
        }
      }
      return v ? JSON.parse(v) : def;
    } catch {
      return def;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem("spyle:" + k, JSON.stringify(v));
    } catch { /* almacenamiento restringido */ }
  }
};

/* ---------- Sistema de Audio Táctico Sintético (Web Audio API) ---------- */
const sound = {
  ctx: null,
  muted: store.get("muted", false),

  init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume();
    }
  },

  toggleMute() {
    this.init();
    this.muted = !this.muted;
    store.set("muted", this.muted);
    this.updateButton();
    if (!this.muted) {
      this.playTone(720, "sine", 0.06, 0.12);
    }
  },

  updateButton() {
    const btn = $("btn-mute");
    if (!btn) return;
    btn.textContent = this.muted ? "🔇" : "🔊";
    btn.classList.toggle("muted", this.muted);
    btn.title = this.muted ? "Audio silenciado (clic para activar)" : "Audio de terminal activo (clic para silenciar)";
  },

  playTone(freq, type = "sine", duration = 0.1, vol = 0.14, slideTo = null) {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (slideTo) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), now + duration);
      }

      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(gain);
      gain.connect(this.ctx.destination);

      osc.start(now);
      osc.stop(now + duration);
    } catch { /* AudioContext bloqueado */ }
  },

  stampThud() {
    if (this.muted) return;
    this.playTone(115, "triangle", 0.08, 0.22, 42);
  },

  rejectBeep() {
    if (this.muted) return;
    this.playTone(195, "sawtooth", 0.07, 0.11, 130);
  },

  tick(urgent = false) {
    if (this.muted) return;
    if (urgent) {
      this.playTone(980, "square", 0.035, 0.1);
    } else {
      this.playTone(620, "square", 0.028, 0.065);
    }
  },

  tierSound(tier) {
    if (this.muted) return;
    this.init();
    if (!this.ctx) return;

    this.stampThud();

    if (tier === "fail") {
      setTimeout(() => this.playTone(155, "sawtooth", 0.32, 0.18, 65), 40);
      return;
    }
    if (tier === "plankton") {
      setTimeout(() => this.playTone(480, "triangle", 0.11, 0.13), 45);
      return;
    }
    if (tier === "tooclever") {
      setTimeout(() => this.playTone(415, "sawtooth", 0.12, 0.14, 350), 45);
      setTimeout(() => this.playTone(330, "sawtooth", 0.18, 0.14, 260), 150);
      return;
    }
    if (tier === "schooler") {
      [523.25, 659.25].forEach((f, i) => setTimeout(() => this.playTone(f, "triangle", 0.14, 0.15), 45 + i * 65));
      return;
    }
    if (tier === "rare") {
      [587.33, 739.99, 880].forEach((f, i) => setTimeout(() => this.playTone(f, "sine", 0.18, 0.16), 45 + i * 55));
      return;
    }
    if (tier === "deepcut") {
      [440, 554.37, 659.25, 880].forEach((f, i) => setTimeout(() => this.playTone(f, "triangle", 0.22, 0.16), 45 + i * 50));
      return;
    }
    if (tier === "trillion") {
      [523.25, 659.25, 783.99, 1046.5, 1318.51].forEach((f, i) =>
        setTimeout(() => this.playTone(f, "triangle", 0.24, 0.19), 40 + i * 60)
      );
    }
  },

  unlockSound() {
    if (this.muted) return;
    [587.33, 739.99, 880, 1174.66].forEach((f, i) =>
      setTimeout(() => this.playTone(f, "triangle", 0.22, 0.17), i * 75)
    );
  }
};

["click", "touchstart", "keydown"].forEach((evt) => {
  window.addEventListener(evt, () => sound.init(), { once: true, passive: true });
});

/* ==========================================================================
   1. MOTOR DE NORMALIZACIÓN ROBUSTA Y MULTIFORMATO
   - Minúsculas siempre (.toLowerCase())
   - Conservación estricta de 'ñ' / 'Ñ' -> 'ñ' (jamás se convierte en 'n')
   - Limpieza exclusiva de acentos vocálicos (á, é, í, ó, ú, ü -> a, e, i, o, u)
   - Conversión de '-', '_', '.' y '/' en espacios
   - Estrategia de Búsqueda Dual: con espacios y colapsado sin espacios
   - Fuzzy Matching (Levenshtein === 1) para entradas de 5 o más letras
   ========================================================================== */
const ARTICLES = ["el", "la", "los", "las", "lo", "un", "una", "unos", "unas", "al", "del", "the", "a", "an"];

function normalizeInput(str) {
  return normalizarTexto(str);
}

function stripLeadingArticle(spaced) {
  return quitarArticulosIniciales(spaced);
}

function collapseSpaces(str) {
  return str.replace(/\s+/g, "");
}

// Alias de compatibilidad
function normalize(str) {
  return stripLeadingArticle(normalizeInput(str));
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  if (Math.abs(m - n) > 1) return 2; // Poda rápida para distancia máxima 1
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const val = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      cur[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > 1) return 2;
    prev = cur;
  }
  return prev[n];
}

function pickHigherTier(tierA, tierB) {
  if (!tierA) return tierB;
  if (!tierB) return tierA;
  return TIERS[tierB].pts > TIERS[tierA].pts ? tierB : tierA;
}

const indexCache = new Map();

function registerKeyInMaps(directMap, spacedMap, collapsedMap, rawAns, tier, incluirNumero = true) {
  if (!tier || tier === "fail") return;
  const claveNorm = normalizarTexto(rawAns);
  if (!claveNorm) return;

  // Prioridad 1 (Exacta directa): solo la clave normalizada tal cual figura en prompt.answers
  directMap.set(claveNorm, pickHigherTier(directMap.get(claveNorm), tier));

  // Prioridad 2 (Flexible por artículo o número) y versión colapsada
  const formasClave = generarFormasCandidatas(claveNorm, incluirNumero);
  for (const forma of formasClave) {
    spacedMap.set(forma, pickHigherTier(spacedMap.get(forma), tier));
    const collapsed = collapseSpaces(forma);
    if (collapsed) {
      collapsedMap.set(collapsed, pickHigherTier(collapsedMap.get(collapsed), tier));
    }
  }
}

function getIndex(p) {
  if (!p) return { directMap: new Map(), spacedMap: new Map(), collapsedMap: new Map(), permitirNumero: true };
  if (!indexCache.has(p.id)) {
    const directMap = new Map();
    const spacedMap = new Map();
    const collapsedMap = new Map();
    const permitirNumero = permiteVariantesNumero(p);

    if (p.answers && typeof p.answers === "object") {
      for (const [ans, pts] of Object.entries(p.answers)) {
        const tier = PTS_TO_TIER[pts] || "fail";
        registerKeyInMaps(directMap, spacedMap, collapsedMap, ans, tier, permitirNumero);
      }
    } else if (p.respuestas && typeof p.respuestas === "object") {
      for (const [tier, list] of Object.entries(p.respuestas)) {
        if (Array.isArray(list)) {
          for (const ans of list) {
            registerKeyInMaps(directMap, spacedMap, collapsedMap, ans, tier, permitirNumero);
          }
        }
      }
    }

    indexCache.set(p.id, { directMap, spacedMap, collapsedMap, permitirNumero });
  }
  return indexCache.get(p.id);
}

/** Evalúa la respuesta del jugador en 3 prioridades: directa exacta, flexible (artículo/número) y Levenshtein = 1. */
function evaluate(prompt, input) {
  if (!prompt) return "fail";
  const normInput = normalizarTexto(input);
  if (!normInput) return "fail";

  const { directMap, spacedMap, collapsedMap, permitirNumero } = getIndex(prompt);

  // Prioridad 1 (Exacta directa): coincidencia literal tras normalizar texto
  if (directMap.has(normInput)) {
    return directMap.get(normInput);
  }

  // Prioridad 2 (Flexible por artículo/determinante inicial o singular/plural)
  const formasCandidatas = generarFormasCandidatas(normInput, permitirNumero);
  let flexTier = null;
  for (const forma of formasCandidatas) {
    if (directMap.has(forma)) flexTier = pickHigherTier(flexTier, directMap.get(forma));
    if (spacedMap.has(forma)) flexTier = pickHigherTier(flexTier, spacedMap.get(forma));
  }
  if (flexTier) return flexTier;

  let flexCollapsedTier = null;
  for (const forma of formasCandidatas) {
    const collapsed = collapseSpaces(forma);
    if (collapsed && collapsedMap.has(collapsed)) {
      flexCollapsedTier = pickHigherTier(flexCollapsedTier, collapsedMap.get(collapsed));
    }
  }
  if (flexCollapsedTier) return flexCollapsedTier;

  // Prioridad 3: Fuzzy Matching (Levenshtein === 1 para entradas de 5 o más caracteres útiles)
  const noArt = quitarArticulosIniciales(normInput);
  const collapsedBase = collapseSpaces(normInput);
  const collapsedNoArt = collapseSpaces(noArt);

  if (collapsedBase.length >= 5 || collapsedNoArt.length >= 5) {
    let best = null;

    const candidatesSpaced = noArt !== normInput ? [normInput, noArt] : [normInput];
    for (const cand of candidatesSpaced) {
      if (collapseSpaces(cand).length < 5) continue;
      for (const [k, tier] of spacedMap) {
        if (levenshtein(cand, k) === 1) {
          best = pickHigherTier(best, tier);
        }
      }
    }

    const candidatesCollapsed = collapsedNoArt !== collapsedBase ? [collapsedBase, collapsedNoArt] : [collapsedBase];
    for (const cand of candidatesCollapsed) {
      if (cand.length < 5) continue;
      for (const [k, tier] of collapsedMap) {
        if (levenshtein(cand, k) === 1) {
          best = pickHigherTier(best, tier);
        }
      }
    }

    if (best) return best;
  }

  return "fail";
}

/* ---------- Utilidades Generales ---------- */
const $ = (id) => document.getElementById(id);
const fmt = (n) => n.toLocaleString("es-ES");

function dayNumber(d = new Date()) {
  const a = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const b = Date.UTC(EPOCH.getFullYear(), EPOCH.getMonth(), EPOCH.getDate());
  return Math.floor((a - b) / 86400000) + 1;
}

function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, rnd = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ==========================================================================
   SISTEMA DE LOGROS Y ARCHIVOS CLASIFICADOS (localStorage: spyle_logros)
   ========================================================================== */
function getAchievements() {
  try {
    const raw = localStorage.getItem("spyle_logros");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed;
    }
  } catch { /* ignorar error de parseo */ }
  return {};
}

function saveAchievements(obj) {
  try {
    localStorage.setItem("spyle_logros", JSON.stringify(obj));
  } catch { /* almacenamiento restringido */ }
}

function isAchievementUnlocked(id) {
  const achs = getAchievements();
  return Boolean(achs[id] && achs[id].unlocked);
}

// Cola de notificaciones tácticas para evitar solapamientos
const achievementToastQueue = [];
let isShowingAchievementToast = false;
let toastHideTimeout = null;

function unlockAchievement(id) {
  const ach = ACHIEVEMENTS.find((a) => a.id === id || a.codigo === id);
  if (!ach) return null;

  const current = getAchievements();
  const todayIso = (typeof getTodayISODate === "function") ? getTodayISODate() : new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();

  let isRevalidation = false;
  let entry = current[ach.id];

  if (entry && (entry.unlocked || entry.desbloqueado)) {
    // Ya obtenido previamente: revalidación acumulativa
    isRevalidation = true;
    entry.veces = (typeof entry.veces === "number" ? entry.veces : 1) + 1;
    if (!Array.isArray(entry.historialFechas)) {
      entry.historialFechas = entry.unlockedAt ? [entry.unlockedAt.slice(0, 10)] : [todayIso];
    }
    entry.historialFechas.push(todayIso);
    entry.ultimoDesbloqueo = nowIso;
    entry.desbloqueado = true;
    entry.unlocked = true;
  } else {
    // Primer desbloqueo
    entry = {
      id: ach.codigo || ach.id,
      unlocked: true,
      desbloqueado: true,
      veces: 1,
      historialFechas: [todayIso],
      unlockedAt: nowIso
    };
    current[ach.id] = entry;
  }

  saveAchievements(current);

  // Alerta sonora táctica de condecoración
  sound.unlockSound();

  // Encolar y mostrar notificación flotante
  achievementToastQueue.push({
    ...ach,
    isRevalidation,
    veces: entry.veces,
    unlockedAt: nowIso
  });
  processToastQueue();

  // Actualizar indicadores visuales de logros si están montados
  updateAchievementsStatus();
  return ach;
}

function processToastQueue() {
  if (isShowingAchievementToast || achievementToastQueue.length === 0) return;
  const ach = achievementToastQueue.shift();
  showAchievementToast(ach);
}

function showAchievementToast(ach) {
  const toast = $("unlock-toast");
  if (!toast) return;

  isShowingAchievementToast = true;
  if (toastHideTimeout) clearTimeout(toastHideTimeout);

  const kickerEl = $("toast-kicker");
  const iconEl = $("toast-icon");
  const titleEl = $("toast-title");
  const descEl = $("toast-desc");

  if (iconEl) iconEl.textContent = ach.icono || "🎖️";

  if (ach.isRevalidation) {
    if (kickerEl) kickerEl.textContent = "// PROTOCOLO TÁCTICO REVALIDADO";
    if (titleEl) titleEl.textContent = `// PROTOCOLO REVALIDADO: ${ach.titulo.toUpperCase()} (x${ach.veces})`;
    if (descEl) descEl.textContent = `${ach.codigo} · Condecoración revalidada y acumulada en los archivos [x${ach.veces}]`;
  } else {
    if (kickerEl) kickerEl.textContent = "// ARCHIVO CLASIFICADO DESBLOQUEADO";
    if (titleEl) titleEl.textContent = `CONDECORACIÓN: ${ach.titulo.toUpperCase()}`;
    if (descEl) descEl.textContent = `${ach.codigo} · Desclasificado e incorporado a los Archivos`;
  }

  toast.classList.remove("hidden", "toast-closing");

  // Duración estricta de 3.5 segundos con transición de salida
  toastHideTimeout = setTimeout(() => {
    toast.classList.add("toast-closing");
    setTimeout(() => {
      toast.classList.add("hidden");
      toast.classList.remove("toast-closing");
      isShowingAchievementToast = false;
      // Procesar siguiente logro en cola si lo hubiera
      processToastQueue();
    }, 350);
  }, 3150);
}

// Compatibilidad con invocaciones antiguas
function getUnlockedArchives() {
  const achs = getAchievements();
  const unlocked = new Set();
  ACHIEVEMENTS.forEach((a) => {
    if (achs[a.id] && achs[a.id].unlocked) unlocked.add(a.id);
  });
  return unlocked;
}

function unlockNextArchive() {
  // En el nuevo sistema, el comodín exitoso activa directamente logro_comodin_dorado
  return unlockAchievement("logro_comodin_dorado");
}

/* ==========================================================================
   REGLA ESTRICTA OP-06 (Sin Rastro) Y SISTEMA DE EVALUACIÓN EN VIVO
   ========================================================================== */
function verificarElegibilidadOP06(target) {
  if (!target) return false;

  // 1. Si es un expediente persistido (localStorage)
  if (Array.isArray(target.rondas)) {
    const rondas = target.rondas;
    if (rondas.length !== ROUNDS || rondas.length !== 7) return false;

    for (let i = 0; i < rondas.length; i++) {
      const r = rondas[i];
      if (!r) return false;

      // Puntos > 0 y respuesta dada válida (en ninguna ronda se agotó el tiempo)
      const pts = (typeof r.puntosObtenidos === "number") ? r.puntosObtenidos : 0;
      if (pts <= 0 || !r.respuestaDada || String(r.respuestaDada).trim() === "") return false;

      // En ninguna de las 7 rondas puede haber habido intentos no catalogados o fallidos
      const unrec = Array.isArray(r.intentosNoReconocidos) ? r.intentosNoReconocidos : [];
      const fail = Array.isArray(r.intentosFallidos) ? r.intentosFallidos : [];
      const recs = Array.isArray(r.reclamaciones) ? r.reclamaciones : [];
      if (unrec.length > 0 || fail.length > 0 || recs.length > 0) return false;
    }
    return true;
  }

  // 2. Si es una sesión de partida activa (game)
  if (Array.isArray(target.results)) {
    const results = target.results;
    const totalRounds = target.prompts ? target.prompts.length : ROUNDS;
    if (results.length !== totalRounds || results.length !== 7) return false;

    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (!r) return false;

      // Puntos > 0, superada con éxito y sin tiempo agotado (tier !== "fail")
      if (r.tier === "fail" || !r.points || r.points <= 0) return false;
      if (!r.answer || String(r.answer).trim() === "") return false;

      // En ninguna ronda hubo intentos no reconocidos, fallidos ni reclamados
      const unrecResults = Array.isArray(r.unrecognizedAttempts) ? r.unrecognizedAttempts : [];
      const unrecRound = (typeof intentosNoReconocidosPorRonda !== "undefined" && Array.isArray(intentosNoReconocidosPorRonda[i]))
        ? intentosNoReconocidosPorRonda[i]
        : [];
      if (unrecResults.length > 0 || unrecRound.length > 0) return false;

      const unrec = Array.isArray(r.intentosNoReconocidos) ? r.intentosNoReconocidos : [];
      const fail = Array.isArray(r.intentosFallidos) ? r.intentosFallidos : [];
      const recs = Array.isArray(r.reclamaciones) ? r.reclamaciones : [];
      if (unrec.length > 0 || fail.length > 0 || recs.length > 0) return false;
    }
    return true;
  }

  return false;
}

/* ==========================================================================
   FUNCIÓN CANÓNICA COMPARTIDA DE ICONOS DE EVALUACIÓN (CARD VS EXPEDIENTE)
   ========================================================================== */
function obtenerIconoRonda(ronda) {
  if (!ronda) return "⬛";

  // 1. 🔑 (Llave): Exclusivamente si la palabra introducida fue la clave de un Easter Egg
  if (ronda.esEasterEgg === true || ronda.isEasterEgg === true) {
    return "🔑";
  }

  const pts = typeof ronda.puntosObtenidos === "number"
    ? ronda.puntosObtenidos
    : (typeof ronda.points === "number" ? ronda.points : 0);

  const isFail = ronda.tier === "fail" || pts === 0;
  if (isFail) {
    return "⬛";
  }

  // Puntos base antes de multiplicador de velocidad (+20%) o comodín
  let basePts = typeof ronda.puntosBase === "number" ? ronda.puntosBase : null;
  if (basePts === null) {
    if (ronda.tier && TIERS[ronda.tier] && typeof TIERS[ronda.tier].pts === "number") {
      basePts = TIERS[ronda.tier].pts;
    } else if (ronda.speedBonus || ronda.bonusVelocidad) {
      basePts = Math.round(pts / 1.2);
    } else {
      basePts = pts;
    }
  }

  // 2. 🎖️ (Medalla de honor): Si la puntuación base fue de 100 pts (Agente Durmiente genuino) y NO era Easter Egg
  if (basePts >= 100 || pts >= 100 || ronda.tier === "trillion") {
    return "🎖️";
  }

  // 3. 📰 (Periódico): Rango obvio / 10 pts (incluye 12 pts por velocidad)
  if (basePts === 10 || pts === 10 || pts === 12 || ronda.tier === "plankton") {
    return "📰";
  }

  // 4. 📁 (Carpeta): Rango estándar / 45 pts (incluye 54 pts por velocidad)
  if (basePts === 45 || pts === 45 || pts === 54 || ronda.tier === "schooler") {
    return "📁";
  }

  // 5. 🎭 (Máscara): Si obtuvo entre 45 y 85 pts (o 25 pts según la escala de infiltración)
  if (basePts === 25 || pts === 25 || pts === 30 || basePts === 65 || basePts === 85 ||
      ronda.tier === "tooclever" || ronda.tier === "rare" || ronda.tier === "deepcut") {
    return "🎭";
  }

  // Fallback escalonado
  if (pts >= 45) return "📁";
  if (pts >= 25) return "🎭";
  return "📰";
}

function comprobarLogros() {
  if (!game || !Array.isArray(game.results)) return;
  // Aislamiento total: estrictamente prohibido evaluar en modo lectura de expediente
  if (game._readOnly || game._isHistoricViewer || game._logrosEvaluados) return;

  const totalRounds = game.prompts ? game.prompts.length : ROUNDS;
  if (game.results.length < totalRounds) return;

  // Marcar como evaluado para que solo se invoque una única vez en la partida en vivo (diaria o histórica)
  game._logrosEvaluados = true;

  const pts = totalPoints();

  // Función de tolerancia para términos de 100 pts (evita anulación por bonus de velocidad +20% -> 120 pts)
  const isAgenteDurmiente100 = (r) => {
    if (!r) return false;
    const rPts = typeof r.points === "number" ? r.points : (r.puntosObtenidos || 0);
    const basePts = typeof r.puntosBase === "number" ? r.puntosBase : (TIERS[r.tier]?.pts || Math.round(rPts / 1.2));
    return basePts === 100 || rPts >= 100 || r.puntosBase === 100 || r.puntos >= 100 || (TIERS[r.tier] && TIERS[r.tier].pts === 100);
  };

  // OP-01: Doble Agente Durmiente (al menos 2 rondas de 100 pts)
  const count100 = game.results.filter(isAgenteDurmiente100).length;
  if (count100 >= 2) unlockAchievement("logro_doble_centenario");

  // OP-02: Umbral 500
  if (pts >= 500) unlockAchievement("logro_umbral_500");

  // OP-03: Operativo Impecable (7 rondas de 100 pts)
  const isPleno700 = game.results.length === ROUNDS && game.results.every(isAgenteDurmiente100);
  if (isPleno700 && pts >= 700) unlockAchievement("logro_pleno_700");

  // OP-05: Carrera de Espías (velocidad en las 7 rondas)
  const isPlenoVelocidad = game.results.length === ROUNDS && game.results.every((r) => Boolean(r.speedBonus));
  if (isPlenoVelocidad) unlockAchievement("logro_pleno_velocidad");

  // OP-06: Sin Rastro (validación estricta de 7 rondas perfectas sin un solo intento fallido)
  if (verificarElegibilidadOP06(game)) {
    unlockAchievement("logro_tiro_limpio");
  }

  // Estadísticas del jugador y OP-09
  const stats = store.get("player_stats", { completedMissions: 0, totalHistoricalPoints: 0 });
  let puntosHistoricosTotales = getPuntosHistoricosTotales();

  if (!game._historicalRecorded) {
    stats.completedMissions = (stats.completedMissions || 0) + 1;
    puntosHistoricosTotales = sumarPuntosHistoricos(pts);
    stats.totalHistoricalPoints = puntosHistoricosTotales;
    store.set("player_stats", stats);
    game._historicalRecorded = true;
  }

  if (stats.completedMissions >= 5 && puntosHistoricosTotales >= 2000) {
    unlockAchievement("logro_veterano_red");
  }

  if (game.mode === "daily" && game.day) {
    const history = store.get("daily_history", {}) || {};
    history[game.day] = {
      day: game.day,
      score: pts,
      emojis: game.results.map(obtenerIconoRonda).join(""),
      done: true,
      timestamp: Date.now()
    };
    store.set("daily_history", history);
  }
}

// Rutina de saneamiento / re-bloqueo de OP-06 si fue desbloqueado incorrectamente
function sanearLogroOP06() {
  try {
    const achs = getAchievements();
    if (!achs || !achs["logro_tiro_limpio"]) return;

    // Verificar si el expediente del Día 4 contiene fallos o si se desbloqueó erróneamente
    const exp4 = getDailyState(4);
    const unlockedAt = achs["logro_tiro_limpio"].unlockedAt || "";
    const esDeHoy = unlockedAt.includes("2026-11-10");

    let debeRevocarse = false;

    if (exp4) {
      if (!verificarElegibilidadOP06(exp4)) {
        debeRevocarse = true;
      }
    } else if (esDeHoy) {
      debeRevocarse = true;
    }

    if (debeRevocarse) {
      delete achs["logro_tiro_limpio"];
      saveAchievements(achs);
      console.warn("// AUDITORÍA DE CONDECORACIONES: Condecoración OP-06 (Sin Rastro) revocada y bloqueada por contener intentos fallidos/0 pts.");
      updateAchievementsStatus();
      if (typeof renderArchives === "function" && $("bestiary-list")) {
        renderArchives();
      }
    }
  } catch (err) {
    console.warn("Error en saneamiento de OP-06:", err);
  }
}

// Rutina de saneamiento de OP-10 (Desclasificación Total) para corregir contadores inflados por recargas
function sanearLogroOP10() {
  try {
    const achs = getAchievements();
    if (!achs) return;

    const op10 = achs["logro_criptografo"] || achs["CONDECORACIÓN // OP-10"] || achs["OP-10"];
    if (!op10) return;

    // Obtener lista previa de días descubiertos
    let diasDescubiertos = [];
    try {
      const rawEE = localStorage.getItem("spyle_easter_eggs_descubiertos");
      if (rawEE) diasDescubiertos = JSON.parse(rawEE);
    } catch {}
    if (!Array.isArray(diasDescubiertos)) diasDescubiertos = [];

    const diasSet = new Set(diasDescubiertos);

    // Inspeccionar expedientes de días guardados para detectar días reales donde se jugó un Easter Egg
    const maxScanDayOP10 = Math.max(30, typeof dayNumber === "function" ? dayNumber() : 30);
    for (let d = 1; d <= maxScanDayOP10; d++) {
      const dayKey = "spyle_expediente_dia" + d;
      const legacyKey = "spyle_daily_state_dia" + d;
      let exp = null;
      try {
        const raw = localStorage.getItem(dayKey) || localStorage.getItem(legacyKey);
        if (raw) exp = JSON.parse(raw);
      } catch {}

      if (exp && Array.isArray(exp.rondas)) {
        const mission = typeof obtenerMisionManual === "function"
          ? obtenerMisionManual(d)
          : ((typeof DAILY_MISSIONS !== "undefined") ? (DAILY_MISSIONS[d] || DAILY_MISSIONS[`dia_${d}`]) : null);
        const eeWord = mission && mission.easterEgg ? normalize(mission.easterEgg.word) : null;

        const jugoEasterEgg = exp.rondas.some((r) => {
          if (!r) return false;
          if (r.esEasterEgg === true || r.isEasterEgg === true) return true;
          if (eeWord && r.respuestaDada && normalize(r.respuestaDada) === eeWord) return true;
          return false;
        });

        if (jugoEasterEgg) {
          diasSet.add("dia" + d);
        }
      }
    }

    // Si el archivo histórico fue desclasificado o existe expediente con 'malaui' (Día 4)
    if (localStorage.getItem("spyle_archivo_desbloqueado") === "true") {
      diasSet.add("dia4");
    }

    const uniqueDays = Array.from(diasSet);
    // Días reales únicos (actualmente solo el Día 4 con malaui)
    const vecesReales = Math.max(1, uniqueDays.length);

    let huboCambios = false;
    if (typeof op10.veces === "number" && op10.veces > vecesReales) {
      console.warn(`// AUDITORÍA DE CONDECORACIONES: OP-10 (Desclasificación Total) saneada de x${op10.veces} a x${vecesReales}.`);
      op10.veces = vecesReales;
      huboCambios = true;
    } else if (op10.veces === undefined) {
      op10.veces = vecesReales;
      huboCambios = true;
    }

    localStorage.setItem("spyle_easter_eggs_descubiertos", JSON.stringify(uniqueDays));
    op10.diasDescubiertos = uniqueDays;

    if (huboCambios) {
      achs["logro_criptografo"] = op10;
      saveAchievements(achs);
      updateAchievementsStatus();
    }
  } catch (err) {
    console.warn("Error en saneamiento de OP-10:", err);
  }
}

/* ==========================================================================
   MOTOR DE ESCANEO HISTÓRICO GLOBAL Y VALIDACIÓN RETROACTIVA DE LOGROS
   ========================================================================== */
function auditarLogrosRetroactivos() {
  try {
    const achs = getAchievements() || {};
    let huboCambios = false;

    // 1. Recopilación de todos los expedientes guardados en localStorage
    const expedientesMap = new Map();

    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (key.startsWith("spyle_expediente_") || key.startsWith("spyle_daily_state_")) {
        const dMatch = key.match(/(?:dia_?(\d+)|_(\d+))$/);
        const dayNum = dMatch ? (dMatch[1] || dMatch[2]) : null;
        const dayId = dayNum ? `dia${dayNum}` : key;
        try {
          const raw = localStorage.getItem(key);
          if (raw) {
            const exp = JSON.parse(raw);
            if (exp && (exp.completado || exp.done || (Array.isArray(exp.rondas) && exp.rondas.length === 7))) {
              if (dayNum && !exp.diaId) exp.diaId = `dia${dayNum}`;
              if (!expedientesMap.has(dayId) || key.startsWith("spyle_expediente_")) {
                expedientesMap.set(dayId, exp);
              }
            }
          }
        } catch (e) {
          console.warn("Error parseando expediente en auditoría:", key, e);
        }
      }
    }

    // Escaneo explícito de seguridad para días del calendario (manuales y mixtos)
    const maxScanDayAudit = Math.max(30, typeof dayNumber === "function" ? dayNumber() : 30);
    for (let d = 1; d <= maxScanDayAudit; d++) {
      const dayId = `dia${d}`;
      if (!expedientesMap.has(dayId)) {
        const raw = localStorage.getItem(`spyle_expediente_dia${d}`) || localStorage.getItem(`spyle_daily_state_dia${d}`);
        if (raw) {
          try {
            const exp = JSON.parse(raw);
            if (exp && (exp.completado || exp.done || (Array.isArray(exp.rondas) && exp.rondas.length === 7))) {
              if (!exp.diaId) exp.diaId = dayId;
              expedientesMap.set(dayId, exp);
            }
          } catch {}
        }
      }
    }

    const expedientes = Array.from(expedientesMap.values());

    // Helper unificado de detección de términos de 100 pts (base o con bonus velocidad)
    const isAgenteDurmiente100 = (r) => {
      if (!r) return false;
      const rPts = typeof r.puntosObtenidos === "number" ? r.puntosObtenidos : (typeof r.points === "number" ? r.points : 0);
      const basePts = typeof r.puntosBase === "number" ? r.puntosBase : (TIERS[r.tier]?.pts || Math.round(rPts / 1.2));
      if (basePts === 100 || rPts >= 100 || r.puntosBase === 100 || r.puntos >= 100 || (TIERS[r.tier] && TIERS[r.tier].pts === 100)) {
        return true;
      }
      if (r.promptId && r.respuestaDada && typeof PROMPTS !== "undefined") {
        const p = PROMPTS.find((pr) => pr.id === r.promptId);
        if (p && p.answers) {
          const norm = typeof normalize === "function" ? normalize(r.respuestaDada) : r.respuestaDada.trim().toLowerCase();
          if (p.answers[norm] === 100 || p.answers[r.respuestaDada.trim().toLowerCase()] === 100) {
            return true;
          }
        }
      }
      return false;
    };

    // Helper: aplicar y registrar silenciosamente condecoraciones retroactivas
    const aplicarLogro = (id, count, fechaRef = null) => {
      const ach = ACHIEVEMENTS.find((a) => a.id === id || a.codigo === id);
      if (!ach) return;
      const todayIso = (typeof getTodayISODate === "function") ? getTodayISODate() : new Date().toISOString().slice(0, 10);
      const fecha = fechaRef || todayIso;

      let entry = achs[ach.id];
      if (!entry) {
        entry = {
          id: ach.codigo || ach.id,
          unlocked: true,
          desbloqueado: true,
          veces: count,
          historialFechas: [fecha],
          unlockedAt: fecha
        };
        achs[ach.id] = entry;
        huboCambios = true;
      } else {
        let changed = false;
        if (!entry.unlocked || !entry.desbloqueado) {
          entry.unlocked = true;
          entry.desbloqueado = true;
          changed = true;
        }
        if (typeof entry.veces !== "number" || entry.veces < count) {
          entry.veces = count;
          changed = true;
        }
        if (!entry.unlockedAt) {
          entry.unlockedAt = fecha;
          changed = true;
        }
        if (changed) huboCambios = true;
      }
    };

    // 2. Evaluación de las 10 condecoraciones (OP-01 a OP-10)

    // OP-01 (logro_doble_centenario): Doble Agente Durmiente (>= 2 respuestas de 100 pts en una misma misión)
    const misionesDobleDurmiente = expedientes.filter((exp) => {
      if (!Array.isArray(exp.rondas)) return false;
      const count100 = exp.rondas.filter(isAgenteDurmiente100).length;
      return count100 >= 2;
    });
    if (misionesDobleDurmiente.length > 0) {
      aplicarLogro("logro_doble_centenario", misionesDobleDurmiente.length, misionesDobleDurmiente[0].fecha || null);
    }

    // OP-02 (logro_umbral_500): Informe Sobresaliente (>= 500 puntos en una sola misión)
    const misiones500 = expedientes.filter((exp) => {
      const pts = typeof exp.puntosTotales === "number" ? exp.puntosTotales : (exp.puntosTotalesDia || 0);
      return pts >= 500;
    });
    if (misiones500.length > 0) {
      aplicarLogro("logro_umbral_500", misiones500.length, misiones500[0].fecha || null);
    }

    // OP-03 (logro_pleno_700): Operativo Impecable (7 rondas de 100 pts con >= 700 pts)
    const misiones700 = expedientes.filter((exp) => {
      if (!Array.isArray(exp.rondas) || exp.rondas.length < 7) return false;
      const pts = typeof exp.puntosTotales === "number" ? exp.puntosTotales : (exp.puntosTotalesDia || 0);
      return pts >= 700 && exp.rondas.every(isAgenteDurmiente100);
    });
    if (misiones700.length > 0) {
      aplicarLogro("logro_pleno_700", misiones700.length, misiones700[0].fecha || null);
    }

    // OP-04 (logro_reflejos_frio): Gatillo Rápido (<2s)
    const misionesReflejosFrio = expedientes.filter((exp) => {
      if (!Array.isArray(exp.rondas)) return false;
      return exp.rondas.some((r) => r.reflejosFrio || (typeof r.elapsedMs === "number" && r.elapsedMs < 2000 && r.puntosObtenidos > 0));
    });
    if (misionesReflejosFrio.length > 0) {
      aplicarLogro("logro_reflejos_frio", misionesReflejosFrio.length, misionesReflejosFrio[0].fecha || null);
    }

    // OP-05 (logro_pleno_velocidad): Carrera de Espías (7/7 rondas con bonus de velocidad)
    const misionesPlenoVelocidad = expedientes.filter((exp) => {
      if (!Array.isArray(exp.rondas) || exp.rondas.length < 7) return false;
      return exp.rondas.every((r) => Boolean(r.bonusVelocidad || r.speedBonus));
    });
    if (misionesPlenoVelocidad.length > 0) {
      aplicarLogro("logro_pleno_velocidad", misionesPlenoVelocidad.length, misionesPlenoVelocidad[0].fecha || null);
    }

    // OP-06 (logro_tiro_limpio): Sin Rastro (7 rondas sin fallos, sin tiempo agotado y sin intentos no reconocidos)
    const misionesTiroLimpio = expedientes.filter((exp) => verificarElegibilidadOP06(exp));
    if (misionesTiroLimpio.length > 0) {
      aplicarLogro("logro_tiro_limpio", misionesTiroLimpio.length, misionesTiroLimpio[0].fecha || null);
    }

    // OP-07 (logro_al_limite): Extracción In Extremis (acierto con <= 1,0s restante)
    const misionesAlLimite = expedientes.filter((exp) => {
      if (!Array.isArray(exp.rondas)) return false;
      return exp.rondas.some((r) => r.alLimite || (typeof r.timeLeftMs === "number" && r.timeLeftMs <= 1000 && r.puntosObtenidos > 0));
    });
    if (misionesAlLimite.length > 0) {
      aplicarLogro("logro_al_limite", misionesAlLimite.length, misionesAlLimite[0].fecha || null);
    }

    // OP-08 (logro_comodin_dorado): Infiltración Duplicada (comodín exitoso con >= 65 pts)
    const misionesComodin = expedientes.filter((exp) => {
      if (!Array.isArray(exp.rondas)) return false;
      return exp.rondas.some((r) => r.wildcardDoubled || r.comodinDuplicado || (r.puntosObtenidos >= 130 && r.comodinUsado));
    });
    if (misionesComodin.length > 0) {
      aplicarLogro("logro_comodin_dorado", misionesComodin.length, misionesComodin[0].fecha || null);
    }

    // OP-09 (logro_veterano_red): Red Durmiente (>= 5 misiones completas y >= 2.000 pts totales)
    const stats = store.get("player_stats", { completedMissions: 0, totalHistoricalPoints: 0 });
    const dailyHist = store.get("daily_history", {}) || {};
    const ptsTotalesExpedientes = expedientes.reduce((acc, exp) => acc + (typeof exp.puntosTotales === "number" ? exp.puntosTotales : (exp.puntosTotalesDia || 0)), 0);
    const totalMisiones = Math.max(expedientes.length, stats.completedMissions || 0, Object.keys(dailyHist).length);
    const totalPuntos = Math.max(ptsTotalesExpedientes, getPuntosHistoricosTotales(), stats.totalHistoricalPoints || 0);
    if (totalMisiones >= 5 && totalPuntos >= 2000) {
      aplicarLogro("logro_veterano_red", 1);
    }

    // OP-10 (logro_criptografo): Desclasificación Total (Easter Eggs)
    const diasEESet = new Set();
    try {
      const rawEE = localStorage.getItem("spyle_easter_eggs_descubiertos");
      if (rawEE) JSON.parse(rawEE).forEach((d) => diasEESet.add(d));
    } catch {}

    expedientes.forEach((exp) => {
      if (!Array.isArray(exp.rondas)) return;
      const dNum = exp.diaId ? Number(String(exp.diaId).replace(/^dia_?/, "")) : null;
      const mission = (dNum && typeof obtenerMisionManual === "function")
        ? obtenerMisionManual(dNum)
        : ((dNum && typeof DAILY_MISSIONS !== "undefined") ? (DAILY_MISSIONS[dNum] || DAILY_MISSIONS[`dia_${dNum}`]) : null);
      const eeWord = mission && mission.easterEgg && typeof normalize === "function"
        ? normalize(mission.easterEgg.word)
        : (mission && mission.easterEgg ? mission.easterEgg.word.toLowerCase().trim() : null);

      const jugoEE = exp.rondas.some((r) => {
        if (!r) return false;
        if (r.esEasterEgg === true || r.isEasterEgg === true) return true;
        if (eeWord && r.respuestaDada) {
          const wNorm = typeof normalize === "function" ? normalize(r.respuestaDada) : r.respuestaDada.toLowerCase().trim();
          if (wNorm === eeWord) return true;
        }
        return false;
      });

      if (jugoEE && exp.diaId) {
        diasEESet.add(exp.diaId);
      }
    });

    if (localStorage.getItem("spyle_archivo_desbloqueado") === "true") {
      diasEESet.add("dia4");
    }

    const uniqueDays = Array.from(diasEESet);
    if (uniqueDays.length > 0 || localStorage.getItem("spyle_archivo_desbloqueado") === "true") {
      localStorage.setItem("spyle_easter_eggs_descubiertos", JSON.stringify(uniqueDays));
      const vecesEE = Math.max(1, uniqueDays.length);
      aplicarLogro("logro_criptografo", vecesEE);
      if (achs["logro_criptografo"]) {
        achs["logro_criptografo"].diasDescubiertos = uniqueDays;
      }
    }

    // 3. Persistir si hubo modificaciones
    if (huboCambios) {
      saveAchievements(achs);
      updateAchievementsStatus();
      console.log(`// MOTOR DE CONDECORACIONES: Auditoría histórica retroactiva completada sobre ${expedientes.length} expedientes.`);
    }
  } catch (err) {
    console.warn("Error en auditarLogrosRetroactivos:", err);
  }
}

function showUnlockToast(archive) {
  showAchievementToast(archive);
}

function updateAchievementsStatus() {
  const achs = getAchievements();
  let count = 0;
  ACHIEVEMENTS.forEach((a) => {
    if (achs[a.id] && achs[a.id].unlocked) count++;
  });

  const counterEl = $("archives-counter");
  if (counterEl) {
    counterEl.textContent = `ARCHIVOS DESCLASIFICADOS: [${count} / ${ACHIEVEMENTS.length}]`;
  }

  const menuStatusEl = $("bestiary-status");
  if (menuStatusEl) {
    menuStatusEl.textContent = `${count}/${ACHIEVEMENTS.length} condecoraciones desclasificadas`;
  }
}

function renderArchives() {
  sanearLogroOP06();
  sanearLogroOP10();
  auditarLogrosRetroactivos();
  const list = $("bestiary-list");
  if (!list) return;
  list.innerHTML = "";
  const achs = getAchievements();

  let unlockedCount = 0;

  ACHIEVEMENTS.forEach((item) => {
    const isUnlocked = Boolean(achs[item.id] && achs[item.id].unlocked);
    if (isUnlocked) unlockedCount++;

    const card = document.createElement("div");
    const isElite = item.id === "logro_pleno_700" || item.id === "logro_criptografo";
    card.className = `achievement-card tarjeta-condecoracion ${isUnlocked ? "unlocked desclasificado condecoracion-desbloqueada" : "locked clasificado"} ${isUnlocked && isElite ? "elite" : ""}`;

    // Cabecera superior
    const top = document.createElement("div");
    top.className = "ach-top";

    const code = document.createElement("div");
    code.className = "ach-code";
    code.textContent = item.codigo;

    const achData = achs[item.id] || achs[item.codigo];
    const veces = (achData && typeof achData.veces === "number") ? achData.veces : 1;
    if (isUnlocked && veces > 1) {
      const multBadge = document.createElement("span");
      multBadge.className = "ach-multiplier-badge";
      multBadge.textContent = `[ x${veces} ]`;
      code.appendChild(multBadge);
    }

    const icon = document.createElement("div");
    icon.className = `ach-icon icono-condecoracion ${item.id === "logro_criptografo" ? "key-icon" : ""}`;
    icon.textContent = isUnlocked ? item.icono : "🔒";

    top.append(code, icon);

    // Título de la condecoración
    const title = document.createElement("div");
    title.className = "ach-title";
    title.textContent = isUnlocked ? item.titulo : "EXPEDIENTE CENSURADO";

    // Descripción del mérito
    const desc = document.createElement("div");
    desc.className = "ach-desc";
    desc.textContent = isUnlocked ? item.desc : (item.censurada || "Autorización confidencial denegada.");

    // Pie con estado y fecha de desclasificación
    const footer = document.createElement("div");
    footer.className = "ach-footer";

    const badge = document.createElement("span");
    badge.className = "ach-status-badge";
    badge.textContent = isUnlocked ? "DESCLASIFICADO" : "CLASIFICADO";

    const dateSpan = document.createElement("span");
    dateSpan.className = "ach-date";
    if (isUnlocked && achs[item.id].unlockedAt) {
      try {
        const d = new Date(achs[item.id].unlockedAt);
        dateSpan.textContent = d.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric" });
      } catch {
        dateSpan.textContent = "AUTORIZADO";
      }
    } else {
      dateSpan.textContent = "[NIVEL RESTRINGIDO]";
    }

    footer.append(badge, dateSpan);
    card.append(top, title, desc, footer);

    if (item.id === "logro_criptografo" && isUnlocked) {
      card.classList.add("op10-unlocked");
      card.title = "Pulsa para acceder al Archivo Histórico y Calendario de Misiones";
      card.addEventListener("click", () => {
        renderCalendar();
        showScreen("calendar");
      });
      icon.addEventListener("click", (e) => {
        e.stopPropagation();
        renderCalendar();
        showScreen("calendar");
      });
    }

    list.appendChild(card);
  });

  const counterEl = $("archives-counter");
  if (counterEl) {
    counterEl.textContent = `ARCHIVOS DESCLASIFICADOS: [${unlockedCount} / ${ACHIEVEMENTS.length}]`;
  }
}

/* ===================== ESTRUCTURA DE RETOS DIARIOS, GENERADOR INFINITO Y CALENDARIO ===================== */
const PREFIJOS_EXPEDIENTE_MIXTO = ["pel", "dep", "geo", "mus", "pal", "gen", "vid"];
const VENTANA_ANTIRREPETICION_DIAS = 28;
const cacheExpedientesMixtos = new Map();

function normalizarNumeroDia(day = dayNumber()) {
  if (typeof day === "number") return Number.isFinite(day) && day > 0 ? Math.floor(day) : 1;
  const parsed = Number(String(day || "").replace(/^dia_?/i, ""));
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 1;
}

function obtenerMisionManual(day = dayNumber()) {
  if (typeof DAILY_MISSIONS === "undefined" || !DAILY_MISSIONS) return null;
  const d = normalizarNumeroDia(day);
  const mission = DAILY_MISSIONS[d] || DAILY_MISSIONS[`dia_${d}`] || DAILY_MISSIONS[`dia${d}`] || null;
  if (mission && Array.isArray(mission.prompts) && mission.prompts.length >= ROUNDS) {
    return mission;
  }
  return null;
}

function esDiaArchivoMixto(day = dayNumber()) {
  return !obtenerMisionManual(day);
}

function obtenerEtiquetaDia(day = dayNumber()) {
  const d = normalizarNumeroDia(day);
  return esDiaArchivoMixto(d)
    ? `[ ARCHIVO MIXTO // DÍA ${d} ]`
    : `Expediente Diario #${d}`;
}

function dateForDay(d) {
  const dt = new Date(EPOCH.getTime() + (d - 1) * 86400000);
  return dt.toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });
}

/** Contador interno oculto de apariciones acumuladas por categoría hasta el día indicado (exclusivo). */
function obtenerContadorAparicionesDiarias(hastaDiaExclusivo = dayNumber()) {
  const limite = normalizarNumeroDia(hastaDiaExclusivo);
  const completas = (typeof PROMPTS !== "undefined" ? PROMPTS : []).filter(esCategoriaCompleta);
  const conteo = {};
  for (const cat of completas) {
    conteo[cat.id] = 0;
  }
  for (let prev = 1; prev < limite; prev++) {
    const manualPrev = obtenerMisionManual(prev);
    const cachedPrev = !manualPrev ? cacheExpedientesMixtos.get(prev) : null;
    const prevIds = manualPrev ? manualPrev.prompts : (cachedPrev ? cachedPrev.prompts : []);
    if (!Array.isArray(prevIds)) continue;
    for (let i = 0; i < Math.min(ROUNDS, prevIds.length); i++) {
      const pid = prevIds[i];
      if (pid) conteo[pid] = (conteo[pid] || 0) + 1;
    }
  }
  return conteo;
}

function _construirExpedienteMixtoUnico(d) {
  const completas = (typeof PROMPTS !== "undefined" ? PROMPTS : []).filter(esCategoriaCompleta);
  if (completas.length === 0) {
    const emptyMix = {
      dia: d,
      id: `dia_${d}`,
      nombre: `[ ARCHIVO MIXTO // DÍA ${d} ]`,
      codigo: `[ ARCHIVO MIXTO // DÍA ${d} ]`,
      esArchivoMixto: true,
      prompts: [],
      promptObjects: []
    };
    cacheExpedientesMixtos.set(d, emptyMix);
    return emptyMix;
  }

  // PRNG determinista con semilla basada en el número de día (compartido por todos los jugadores)
  const seed = (d * 2654435761) >>> 0;
  const rnd = mulberry32(seed);

  // Contador interno oculto acumulado hasta d - 1 para equidad estricta por rondas
  const conteoApariciones = obtenerContadorAparicionesDiarias(d);

  // Ventana anti-repetición de ronda completa reciente (28 días adaptada al tamaño de cada dossier)
  const excluidasPorPrefijo = {};
  for (const pref of PREFIJOS_EXPEDIENTE_MIXTO) {
    const totalPref = completas.filter((p) => String(p.id).startsWith(pref + "-")).length;
    const ventanaPref = Math.min(VENTANA_ANTIRREPETICION_DIAS, Math.max(1, totalPref - 3));
    const setExcl = new Set();
    const minPrevPref = Math.max(1, d - ventanaPref);
    for (let prev = minPrevPref; prev < d; prev++) {
      const manualPrev = obtenerMisionManual(prev);
      const cachedPrev = !manualPrev ? cacheExpedientesMixtos.get(prev) : null;
      const prevIds = manualPrev ? manualPrev.prompts : (cachedPrev ? cachedPrev.prompts : []);
      prevIds.forEach((id) => {
        if (String(id).startsWith(pref + "-")) setExcl.add(id);
      });
    }
    excluidasPorPrefijo[pref] = setExcl;
  }

  const excluidasRecientes = new Set();
  const minPrev = Math.max(1, d - VENTANA_ANTIRREPETICION_DIAS);
  for (let prev = minPrev; prev < d; prev++) {
    const manualPrev = obtenerMisionManual(prev);
    const cachedPrev = !manualPrev ? cacheExpedientesMixtos.get(prev) : null;
    const prevIds = manualPrev ? manualPrev.prompts : (cachedPrev ? cachedPrev.prompts : []);
    prevIds.forEach((id) => excluidasRecientes.add(id));
  }

  // Registrar firmas de combinaciones históricas para no recrear ningún día previo completo
  const firmasDiasPasados = new Set();
  for (let prev = 1; prev < d; prev++) {
    const manualPrev = obtenerMisionManual(prev);
    const cachedPrev = !manualPrev ? cacheExpedientesMixtos.get(prev) : null;
    const prevIds = manualPrev ? manualPrev.prompts : (cachedPrev ? cachedPrev.prompts : []);
    if (Array.isArray(prevIds) && prevIds.length >= ROUNDS) {
      firmasDiasPasados.add(prevIds.slice(0, ROUNDS).slice().sort().join(","));
    }
  }

  const seleccionadas = [];
  const usadosHoy = new Set();

  // Rondas 1-7: 1 categoría completa por cada uno de los 7 dossiers (priorizando contador mínimo estricto)
  for (let idxPref = 0; idxPref < PREFIJOS_EXPEDIENTE_MIXTO.length; idxPref++) {
    const pref = PREFIJOS_EXPEDIENTE_MIXTO[idxPref];
    const delPrefijo = completas.filter((p) => String(p.id).startsWith(pref + "-") && !usadosHoy.has(p.id));
    let poolMin = [];
    if (delPrefijo.length > 0) {
      const minCountDossier = Math.min(...delPrefijo.map((p) => conteoApariciones[p.id] || 0));
      poolMin = delPrefijo.filter((p) => (conteoApariciones[p.id] || 0) === minCountDossier);
    } else {
      const restantes = completas.filter((p) => !usadosHoy.has(p.id));
      const minGlobal = restantes.length > 0 ? Math.min(...restantes.map((p) => conteoApariciones[p.id] || 0)) : 0;
      poolMin = restantes.filter((p) => (conteoApariciones[p.id] || 0) === minGlobal);
    }

    const exclPref = excluidasPorPrefijo[pref] || excluidasRecientes;
    let pool = poolMin.filter((p) => !exclPref.has(p.id));
    if (pool.length === 0) pool = poolMin;

    if (idxPref === PREFIJOS_EXPEDIENTE_MIXTO.length - 1 && seleccionadas.length === ROUNDS - 1 && pool.length > 1) {
      const baseIds = seleccionadas.map((p) => p.id);
      const sinClonarDia = pool.filter((cand) => {
        const firma = baseIds.concat(cand.id).sort().join(",");
        return !firmasDiasPasados.has(firma);
      });
      if (sinClonarDia.length > 0) pool = sinClonarDia;
    }
    if (pool.length > 0) {
      const elegido = pool[Math.floor(rnd() * pool.length)];
      seleccionadas.push(elegido);
      usadosHoy.add(elegido.id);
    }
  }

  // Fallback de seguridad si algún dossier estuviera vacío
  while (seleccionadas.length < ROUNDS) {
    const disponibles = completas.filter((p) => !usadosHoy.has(p.id));
    if (disponibles.length === 0) break;

    const minDisp = Math.min(...disponibles.map((p) => conteoApariciones[p.id] || 0));
    const poolMinDisp = disponibles.filter((p) => (conteoApariciones[p.id] || 0) === minDisp);
    let poolComodin = poolMinDisp.filter((p) => !excluidasRecientes.has(p.id));
    if (poolComodin.length === 0) poolComodin = poolMinDisp;

    const baseIds = seleccionadas.map((p) => p.id);
    const sinClonarDia = poolComodin.filter((cand) => {
      const firma = baseIds.concat(cand.id).sort().join(",");
      return !firmasDiasPasados.has(firma);
    });
    if (sinClonarDia.length > 0) {
      poolComodin = sinClonarDia;
    }

    const elegido = poolComodin[Math.floor(rnd() * poolComodin.length)];
    seleccionadas.push(elegido);
    usadosHoy.add(elegido.id);
  }

  const promptsFinales = shuffle(seleccionadas, rnd);
  const expedienteMixto = {
    dia: d,
    id: `dia_${d}`,
    nombre: `[ ARCHIVO MIXTO // DÍA ${d} ]`,
    codigo: `[ ARCHIVO MIXTO // DÍA ${d} ]`,
    esArchivoMixto: true,
    prompts: promptsFinales.map((p) => p.id),
    promptObjects: promptsFinales
  };
  cacheExpedientesMixtos.set(d, expedienteMixto);
  return expedienteMixto;
}

/** Genera de forma determinista con mulberry32 el Archivo Mixto de 7 rondas (1 por dossier) y ventana anti-repetición de 14 días. */
function generarExpedienteMixto(day = dayNumber()) {
  const d = normalizarNumeroDia(day);
  // Precalcular en orden ascendente para respetar la ventana de anti-repetición de los últimos 14 días
  for (let k = 1; k <= d; k++) {
    if (obtenerMisionManual(k)) {
      cacheExpedientesMixtos.delete(k);
    } else if (!cacheExpedientesMixtos.has(k)) {
      _construirExpedienteMixtoUnico(k);
    }
  }
  return cacheExpedientesMixtos.get(d) || _construirExpedienteMixtoUnico(d);
}

/** Prioriza la misión manual de DAILY_MISSIONS y recurre a generarExpedienteMixto si no existe entrada manual. */
function obtenerMisionDelDia(day = dayNumber()) {
  const d = normalizarNumeroDia(day);
  return obtenerMisionManual(d) || generarExpedienteMixto(d);
}

/* Lista original (sin sustituciones) de las 7 categorías asignadas a un día */
function dailyPromptsRaw(day = dayNumber()) {
  const d = normalizarNumeroDia(day);
  const manual = obtenerMisionManual(d);
  if (manual) {
    const list = manual.prompts
      .map((id) => PROMPTS.find((p) => p.id === id))
      .filter(Boolean);
    if (list.length >= ROUNDS) return list.slice(0, ROUNDS);
  }

  const mixto = generarExpedienteMixto(d);
  if (mixto && Array.isArray(mixto.promptObjects) && mixto.promptObjects.length >= ROUNDS) {
    return mixto.promptObjects.slice(0, ROUNDS);
  }
  if (mixto && Array.isArray(mixto.prompts) && mixto.prompts.length >= ROUNDS) {
    const list = mixto.prompts
      .map((id) => PROMPTS.find((p) => p.id === id))
      .filter(Boolean);
    if (list.length >= ROUNDS) return list.slice(0, ROUNDS);
  }

  // Fallback seguro en caso de banco incompleto
  const completas = PROMPTS.filter(esCategoriaCompleta);
  if (completas.length >= ROUNDS) return completas.slice(0, ROUNDS);
  return PROMPTS.slice(0, ROUNDS);
}

/* Un día es jugable solo si sus 7 categorías asignadas superan el umbral */
function diaEsCompleto(day) {
  const raw = dailyPromptsRaw(day);
  return raw.length >= ROUNDS && raw.every(esCategoriaCompleta);
}

function dailyPrompts(day = dayNumber()) {
  const d = normalizarNumeroDia(day);
  const raw = dailyPromptsRaw(d);
  if (raw.every(esCategoriaCompleta)) return raw;

  // Sustitución determinista de huecos incompletos por categorías activas (>= MIN_PALABRAS_CATEGORIA = 400)
  // del mismo prefijo usando semilla fija del día (sin depender de Math.random ni de localStorage)
  const fallbackRnd = mulberry32(((d * 2654435761) ^ 0x9E3779B9) >>> 0);
  const usados = new Set(raw.filter(esCategoriaCompleta).map((p) => p.id));
  return raw.map((p) => {
    if (esCategoriaCompleta(p)) return p;
    const prefijo = String(p.id).split("-")[0];
    const candidatos = PROMPTS.filter((c) => String(c.id).startsWith(prefijo + "-") && esCategoriaCompleta(c) && !usados.has(c.id));
    if (candidatos.length === 0) return p;
    const elegido = candidatos[Math.floor(fallbackRnd() * candidatos.length)];
    usados.add(elegido.id);
    return elegido;
  });
}

const sessionPlayed = new Set();
function unlimitedPrompts() {
  const completas = PROMPTS.filter(esCategoriaCompleta);
  let pool = completas.filter((p) => !sessionPlayed.has(p.id));
  if (pool.length < ROUNDS) {
    sessionPlayed.clear();
    pool = completas.slice();
  }
  const sel = shuffle(pool).slice(0, ROUNDS);
  sel.forEach((p) => sessionPlayed.add(p.id));
  return sel;
}

/* ---------- Estructura de Packs Temáticos por Capítulos ---------- */
function getPackProgress() {
  const prog = store.get("packChapters", {});
  PACKS.forEach((pk) => {
    if (!prog[pk.id]) prog[pk.id] = {};
    for (let c = 1; c <= CHAPTERS_PER_PACK; c++) {
      if (!prog[pk.id][c]) {
        prog[pk.id][c] = {
          unlocked: c === 1,
          passed: false,
          bestScore: 0
        };
      }
    }
  });
  return prog;
}

function savePackProgress(prog) {
  store.set("packChapters", prog);
}

const CHAPTER_TITLES = {
  1: "Infiltración",
  2: "Reconocimiento",
  3: "Extracción"
};

const PACK_PREFIX_MAP = {
  "peliculas": "pel",
  "deportes": "dep",
  "geografia": "geo",
  "musica": "mus",
  "palabras": "pal",
  "general": "gen",
  "videojuegos": "vid",
  "vid": "vid"
};

function getPackPlayablePrompts(packId) {
  const prefix = PACK_PREFIX_MAP[packId] || packId.slice(0, 3);
  return PROMPTS.filter((p) => String(p.id).startsWith(prefix + "-") && esCategoriaCompleta(p));
}

function getChapterPrompts(packId, chapterNum) {
  const validas = getPackPlayablePrompts(packId);
  const start = (chapterNum - 1) * ROUNDS;
  return validas.slice(start, start + ROUNDS);
}

function chapterIsPlayable(packId, chapterNum) {
  return getChapterPrompts(packId, chapterNum).length >= ROUNDS;
}

function renderPacks() {
  const list = $("pack-list");
  if (!list) return;
  list.innerHTML = "";
  const prog = getPackProgress();

  PACKS.forEach((pk) => {
    const pkProg = prog[pk.id] || {};
    let passedCount = 0;
    for (let c = 1; c <= CHAPTERS_PER_PACK; c++) {
      if (pkProg[c] && pkProg[c].passed) passedCount++;
    }

    const validas = getPackPlayablePrompts(pk.id).length;
    const enCalibracion = validas < ROUNDS;

    const card = document.createElement("button");
    card.type = "button";
    card.dataset.pack = pk.id;
    card.className = "btn big pack-card" + (enCalibracion ? " locked" : "");

    const title = document.createElement("div");
    title.className = "btn-main-line";
    title.textContent = `${pk.icono} ${pk.nombre}`;

    const sub = document.createElement("small");
    sub.textContent = enCalibracion
      ? `[ EN CALIBRACIÓN ] · ${validas} expedientes jugables (mín. ${ROUNDS})`
      : `${passedCount}/${CHAPTERS_PER_PACK} capítulos autorizados (requiere 250+ pts) · ${validas} expedientes jugables`;

    const bar = document.createElement("div");
    bar.className = "bar";
    const fill = document.createElement("div");
    fill.style.width = ((passedCount / CHAPTERS_PER_PACK) * 100) + "%";
    bar.appendChild(fill);

    card.append(title, sub, bar);
    if (enCalibracion) {
      card.disabled = true;
    } else {
      card.addEventListener("click", () => openPackChapters(pk.id));
    }
    list.appendChild(card);
  });
}

let activePackId = null;
function openPackChapters(packId) {
  activePackId = packId;
  const pk = PACKS.find((p) => p.id === packId);
  if (!pk) return;

  $("pack-title").textContent = `${pk.icono} ${pk.nombre} — Capítulos`;
  const list = $("chapter-list");
  list.innerHTML = "";
  const prog = getPackProgress();
  const pkProg = prog[packId];

  for (let c = 1; c <= CHAPTERS_PER_PACK; c++) {
    const chData = pkProg[c];
    const card = document.createElement("div");
    card.className = `chapter-card ${chData.unlocked ? "" : "locked"}`;

    const info = document.createElement("div");
    info.className = "chapter-info";
    const h4 = document.createElement("h4");
    const chapterName = CHAPTER_TITLES[c] || `Fase ${c}`;
    h4.textContent = `Capítulo 0${c}: ${chapterName} · 7 consultas`;
    const desc = document.createElement("small");

    if (chData.passed) {
      desc.textContent = `AUTORIZADO · Mejor aptitud: ${chData.bestScore} pts`;
    } else if (chData.unlocked) {
      desc.textContent = chData.bestScore > 0
        ? `Mejor registro: ${chData.bestScore} pts (Umbral requerido: 250 pts)`
        : "Pendiente de evaluación (Umbral: 250+ pts)";
    } else {
      desc.textContent = `🔒 Acceso restringido: supera el Capítulo 0${c - 1} con 250+ pts`;
    }
    info.append(h4, desc);

    const action = document.createElement("div");
    if (!chapterIsPlayable(packId, c)) {
      const badge = document.createElement("span");
      badge.className = "chapter-badge";
      badge.textContent = "[ EN CALIBRACIÓN ]";
      action.appendChild(badge);
    } else if (chData.unlocked) {
      const btnPlay = document.createElement("button");
      btnPlay.type = "button";
      btnPlay.className = "btn primary-action";
      btnPlay.textContent = chData.passed ? "Reevaluar" : "Iniciar";
      btnPlay.addEventListener("click", () => {
        openDeployModal(`DOSSIER: ${pk.nombre.toUpperCase()} - CAPÍTULO ${c}`, () => {
          const prompts = getChapterPrompts(packId, c);
          startGame("pack", prompts, {
            packId,
            chapter: c,
            label: `${pk.nombre} · Cap. 0${c}`
          });
        });
      });
      action.appendChild(btnPlay);
    } else {
      const badge = document.createElement("span");
      badge.className = "chapter-badge";
      badge.textContent = "Restringido";
      action.appendChild(badge);
    }

    card.append(info, action);
    list.appendChild(card);
  }

  showScreen("chapters");
}

/* ---------- Partículas Ambientales de Polvo Táctico (Canvas Ligero) ---------- */
function initAmbientDust() {
  const canvas = $("ambient-canvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  let width = (canvas.width = window.innerWidth);
  let height = (canvas.height = window.innerHeight);

  window.addEventListener("resize", () => {
    width = canvas.width = window.innerWidth;
    height = canvas.height = window.innerHeight;
  });

  const PARTICLE_COUNT = 26;
  const particles = Array.from({ length: PARTICLE_COUNT }, () => ({
    x: Math.random() * width,
    y: Math.random() * height,
    radius: Math.random() * 1.4 + 0.6,
    alpha: Math.random() * 0.35 + 0.1,
    vx: (Math.random() - 0.5) * 0.18,
    vy: -(Math.random() * 0.22 + 0.08)
  }));

  function loop() {
    ctx.clearRect(0, 0, width, height);
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.x += p.vx;
      p.y += p.vy;

      if (p.y < -10) {
        p.y = height + 10;
        p.x = Math.random() * width;
      }
      if (p.x < -10) p.x = width + 10;
      else if (p.x > width + 10) p.x = -10;

      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(218, 224, 233, ${p.alpha})`;
      ctx.fill();
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}

/* ---------- Modal de Manual de Evaluación (Reglas Operativas) ---------- */
function openRulesModal() {
  const modal = $("modal-rules");
  if (!modal) return;
  modal.classList.remove("hidden", "closing");
  sound.playTone(520, "sine", 0.08, 0.1);
}

function closeRulesModal() {
  const modal = $("modal-rules");
  if (!modal || modal.classList.contains("hidden")) return;
  try {
    localStorage.setItem("spyle_briefing_visto", "true");
  } catch {}
  modal.classList.add("closing");
  setTimeout(() => {
    modal.classList.remove("closing");
    modal.classList.add("hidden");
  }, 220);
}

function checkFirstVisitBriefing() {
  try {
    const visto = localStorage.getItem("spyle_briefing_visto") || localStorage.getItem("briefing_visto");
    if (!visto) {
      setTimeout(() => {
        openRulesModal();
      }, 350);
    }
  } catch {}
}

/* ---------- Modal de Protocolo de Despliegue Operativo (Confirmación) ---------- */
let pendingDeployAction = null;

function openDeployModal(modeSubtitle, onConfirm, isUnlimited = false) {
  const modal = $("modal-deploy");
  const subEl = $("deploy-mode-subtitle");
  const wcIntelEl = $("deploy-intel-wildcard");
  if (!modal) return;
  if (subEl) subEl.textContent = modeSubtitle;

  if (wcIntelEl) {
    if (isUnlimited) {
      wcIntelEl.innerHTML = "<strong>Comodín:</strong> Deshabilitado en este modo operativo.";
    } else {
      wcIntelEl.innerHTML = "<strong>Comodín:</strong> 1 uso disponible. Se quema si la respuesta es no catalogada.";
    }
  }

  pendingDeployAction = onConfirm;
  modal.classList.remove("hidden", "closing");
  sound.playTone(380, "triangle", 0.09, 0.14);
}

function closeDeployModal() {
  const modal = $("modal-deploy");
  if (!modal || modal.classList.contains("hidden")) return;
  modal.classList.add("closing");
  setTimeout(() => {
    modal.classList.remove("closing");
    modal.classList.add("hidden");
    pendingDeployAction = null;
  }, 220);
}

/* ---------- Modal de Confirmación de Aborto de Misión ---------- */
function openAbortModal() {
  const modal = $("modal-abort");
  if (!modal) return;

  const warningMsg = $("abort-warning-msg");
  const unrecContainer = $("abort-unrecognized-container");
  const unrecItems = $("abort-unrecognized-items");

  if (game && game.mode === "unlimited") {
    if (warningMsg) {
      warningMsg.textContent = "// ¿PAUSAR O ABANDONAR SIMULACRO? Puedes reclamar los términos no catalogados antes de volver al cuartel.";
    }
    // Collect all unrecognized attempts from the session
    const allUnrec = [];
    if (Array.isArray(game.prompts)) {
      game.prompts.forEach((p, idx) => {
        const attempts = Array.isArray(intentosNoReconocidosPorRonda[idx])
          ? intentosNoReconocidosPorRonda[idx]
          : (game.results && game.results[idx] && Array.isArray(game.results[idx].unrecognizedAttempts) ? game.results[idx].unrecognizedAttempts : []);
        attempts.forEach((palabra) => {
          allUnrec.push({ prompt: p, word: palabra });
        });
      });
    }

    if (unrecContainer && unrecItems) {
      if (allUnrec.length > 0) {
        unrecItems.innerHTML = "";
        allUnrec.forEach(({ prompt, word }) => {
          const row = document.createElement("div");
          row.className = "abort-unrecognized-row";

          const info = document.createElement("div");
          info.className = "abort-unrec-info";

          const pText = document.createElement("span");
          pText.className = "abort-unrec-prompt";
          pText.textContent = prompt.texto;

          const wText = document.createElement("span");
          wText.className = "abort-unrec-word";
          wText.textContent = `[${word}]`;

          info.append(pText, wText);

          const isClaimed = yaFueReclamadaGlobalmente(prompt.texto || prompt, word);
          const claimBtn = document.createElement("button");
          claimBtn.className = "btn-claim-inline" + (isClaimed ? " claimed" : "");
          claimBtn.type = "button";
          if (isClaimed) {
            claimBtn.textContent = "[ ✓ Reclamada ]";
            claimBtn.disabled = true;
          } else {
            claimBtn.textContent = "[ ✉️ Reclamar ]";
            claimBtn.addEventListener("click", () => {
              openSuggestionModal(prompt, word, claimBtn, null, game && game.day);
            });
          }

          row.append(info, claimBtn);
          unrecItems.appendChild(row);
        });
        unrecContainer.classList.remove("hidden");
      } else {
        unrecContainer.classList.add("hidden");
      }
    }
  } else {
    if (warningMsg) {
      warningMsg.textContent = "// ¿ABORTAR MISIÓN? El progreso no guardado de esta misión se perderá.";
    }
    if (unrecContainer) unrecContainer.classList.add("hidden");
  }

  modal.classList.remove("hidden", "closing");
  sound.playTone(280, "sawtooth", 0.12, 0.14);
}

function closeAbortModal() {
  const modal = $("modal-abort");
  if (!modal || modal.classList.contains("hidden")) return;
  modal.classList.add("closing");
  setTimeout(() => {
    modal.classList.remove("closing");
    modal.classList.add("hidden");
  }, 220);
}

function abortMissionAndReturnHome() {
  closeAbortModal();
  clearInterval(timerId);
  clearRejectFeedback();
  clearLiveAttempts();

  // Resetear estado de la partida activa
  if (game) {
    game.started = false;
    game.answered = true;
    game = null;
  }

  showScreen("menu");
  sound.playTone(440, "sine", 0.08, 0.1);
}

function handleHomeClick() {
  const activeScreen = document.querySelector(".screen.active");
  const isGameActive = activeScreen && activeScreen.id === "screen-game" && game && game.started && !game.answered;

  if (isGameActive) {
    openAbortModal();
  } else {
    abortMissionAndReturnHome();
  }
}

/* ---------- Dossier Clasificado de la Sesión (Panel Lateral) ---------- */
function renderSideDossier() {
  const list = $("side-dossier-list");
  if (!list || !game || !Array.isArray(game.prompts)) return;
  list.innerHTML = "";

  game.prompts.forEach((p, idx) => {
    const card = document.createElement("div");
    card.className = "side-round-card";

    const isCurrent = idx === game.idx && !game.answered;
    const res = game.results && game.results[idx];

    if (res) {
      const isFail = res.tier === "fail" || res.points === 0;
      card.classList.add(isFail ? "failed" : "completed");
    } else if (isCurrent) {
      card.classList.add("current");
    }

    const titleGroup = document.createElement("div");
    titleGroup.className = "side-round-title-group";

    const num = document.createElement("span");
    num.className = "side-round-num";
    num.textContent = `0${idx + 1}. `;

    const text = document.createElement("span");
    text.className = "side-round-text";
    text.textContent = p.texto;

    titleGroup.append(num, text);

    const stamp = document.createElement("span");
    stamp.className = "side-round-stamp";

    if (res) {
      const t = TIERS[res.tier] || TIERS.fail;
      stamp.classList.add(res.points > 0 ? "scored" : "failed");
      stamp.textContent = res.points > 0 ? `${t.emoji} +${res.points}` : "⬛ 0 PTS";
    } else if (isCurrent) {
      stamp.classList.add("in-progress");
      stamp.textContent = "EN CURSO";
    } else {
      stamp.classList.add("pending");
      stamp.textContent = "PENDIENTE";
    }

    card.append(titleGroup, stamp);
    list.appendChild(card);
  });
}
let game = null;
let timerId = null;
let deadline = 0;
let lastTickedSec = -1;
let intentosNoReconocidosPorRonda = [];
let rondaLimpia = true;
let rejectFeedbackTimer = null;
let rejectBorderTimer = null;
let roundEndedAt = 0;

function clearRejectFeedback() {
  clearTimeout(rejectFeedbackTimer);
  clearTimeout(rejectBorderTimer);
  const wrap = $("terminal-input-wrap");
  if (wrap) wrap.classList.remove("input-rejected");
  const fb = $("attempt-feedback");
  if (fb) {
    fb.textContent = "";
    fb.classList.remove("wildcard-burned");
    fb.classList.add("hidden");
  }
}

function triggerRejectFeedback(customMsg = null, isWildcardBurned = false) {
  const wrap = $("terminal-input-wrap");
  if (wrap) {
    wrap.classList.remove("input-rejected");
    void wrap.offsetWidth;
    wrap.classList.add("input-rejected");
    clearTimeout(rejectBorderTimer);
    rejectBorderTimer = setTimeout(() => {
      wrap.classList.remove("input-rejected");
    }, 420);
  }

  const fb = $("attempt-feedback");
  if (fb) {
    fb.textContent = customMsg || "// Término no catalogado - Sigue intentando";
    fb.classList.toggle("wildcard-burned", Boolean(isWildcardBurned));
    fb.classList.remove("hidden");
    clearTimeout(rejectFeedbackTimer);
    rejectFeedbackTimer = setTimeout(() => {
      fb.classList.add("hidden");
      fb.classList.remove("wildcard-burned");
    }, isWildcardBurned ? 3200 : 2000);
  }
}

function createLiveAttemptTag(palabra) {
  const tag = document.createElement("span");
  tag.className = "live-attempt-tag";

  const openX = document.createElement("span");
  openX.className = "live-attempt-x";
  openX.textContent = "[✕";

  const word = document.createElement("span");
  word.className = "live-attempt-word";
  word.textContent = palabra;

  const closeBracket = document.createElement("span");
  closeBracket.className = "live-attempt-x";
  closeBracket.textContent = "]";

  tag.append(openX, " ", word, closeBracket);
  return tag;
}

function clearLiveAttempts() {
  const box = $("intentos-en-vivo");
  if (!box) return;
  box.innerHTML = "";
  box.classList.add("hidden");
}

function renderLiveAttempts(rondaActual) {
  const box = $("intentos-en-vivo");
  if (!box) return;
  box.innerHTML = "";
  const list = Array.isArray(intentosNoReconocidosPorRonda[rondaActual])
    ? intentosNoReconocidosPorRonda[rondaActual]
    : [];
  if (list.length === 0) {
    box.classList.add("hidden");
    return;
  }
  list.forEach((palabra) => {
    box.appendChild(createLiveAttemptTag(palabra));
  });
  box.classList.remove("hidden");
}

function updateSpeedIndicator(leftMs) {
  const fill = $("timer-fill");
  const ind = $("speed-live-indicator");
  const marker = $("timer-speed-marker");
  const inWindow = leftMs >= SPEED_BONUS_MIN_LEFT_MS;

  if (fill) {
    fill.classList.toggle("speed-window", rondaLimpia && inWindow);
  }
  if (marker) {
    marker.classList.toggle("cancelled", !rondaLimpia);
  }
  if (ind) {
    if (!rondaLimpia) {
      ind.textContent = "⚡ +20% VELOCIDAD";
      ind.classList.remove("expired");
      ind.classList.add("cancelled");
    } else if (inWindow) {
      ind.textContent = "⚡ +20% VELOCIDAD";
      ind.classList.remove("expired", "cancelled");
    } else {
      ind.textContent = "⚡ +20% EXPIRADO";
      ind.classList.add("expired");
      ind.classList.remove("cancelled");
    }
  }

  // Sincronización de telemetría de escritorio
  const sideBox = $("side-speed-box");
  const sideText = $("side-speed-text");
  const sideSub = $("side-speed-sub");
  const sideBar = $("side-speed-bar");

  if (sideBox && sideText && sideSub && sideBar) {
    if (!rondaLimpia) {
      sideBox.className = "side-telemetry-box cancelled";
      sideText.textContent = "VELOCIDAD ANULADA";
      sideSub.textContent = "Tiro sucio · Bonificación cancelada";
      sideBar.style.width = "0%";
    } else if (inWindow) {
      const windowRemainingMs = leftMs - SPEED_BONUS_MIN_LEFT_MS;
      const windowPct = Math.max(0, Math.min(100, (windowRemainingMs / 6000) * 100));
      sideBox.className = "side-telemetry-box active";
      sideText.textContent = "+20% SPEED BONUS ACTIVO";
      sideSub.textContent = `Ventana abierta: ${(windowRemainingMs / 1000).toFixed(1)}s restantes`;
      sideBar.style.width = `${windowPct}%`;
    } else {
      sideBox.className = "side-telemetry-box expired";
      sideText.textContent = "VENTANA VELOCIDAD EXPIRADA";
      sideSub.textContent = "Puntuación en valor nominal (1.0x)";
      sideBar.style.width = "0%";
    }
  }
}

function setJudgeSeal(tierKeyOrIdle, customOpts = {}) {
  const seal = $("judge-seal");
  if (!seal) return;

  if (tierKeyOrIdle === "idle" || !TIERS[tierKeyOrIdle]) {
    seal.dataset.state = customOpts.overrideState || "idle";
    seal.classList.remove("stamped");
    $("stamp-icon").textContent = customOpts.icon || "🗂️";
    $("stamp-verdict").textContent = customOpts.stamp || "[ EN ESPERA DE INTERROGATORIO ]";
    $("seal-subtext").textContent = customOpts.subtext || "Estación de escucha activa · Evalúe la cobertura cultural del agente.";
    $("seal-channel").textContent = customOpts.channel || "CANAL DE VERIFICACIÓN // ACTIVO";
    $("seal-serial").textContent = customOpts.serial || `REF: K7-${String(dayNumber()).padStart(3, "0")}`;
    return;
  }

  const t = TIERS[tierKeyOrIdle];
  seal.dataset.state = t.state;
  $("stamp-icon").textContent = t.emoji;
  $("stamp-verdict").textContent = customOpts.timeout ? "[ TIEMPO AGOTADO · DELATADO ]" : t.stamp;
  $("seal-subtext").textContent = customOpts.timeout
    ? "Silencio sospechoso ante el interrogador. La tapadera ha caído."
    : t.subtext;
  $("seal-channel").textContent = t.channel;
  $("seal-serial").textContent = `DICTAMEN: +${customOpts.pts !== undefined ? customOpts.pts : t.pts} PTS`;

  // Reiniciar animación mecánica de impacto de sello
  seal.classList.remove("stamped");
  void seal.offsetWidth;
  seal.classList.add("stamped");
}

/* ---------- Micro-interacciones: cascada (staggered UI) y máquina de escribir ---------- */
const STAGGER_STEP_MS = 50;
let promptTypeRaf = null;

function applyStagger(container) {
  if (!container) return;
  Array.from(container.children).forEach((el, i) => {
    el.style.setProperty("--i", i);
    el.classList.add("stagger-in");
  });
}

function typewritePrompt(el, text, durationMs = 400) {
  cancelAnimationFrame(promptTypeRaf);
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce || !text) {
    el.textContent = text;
    return;
  }
  el.classList.remove("declassify");
  void el.offsetWidth;
  el.classList.add("declassify");
  const start = performance.now();
  const step = (now) => {
    const frac = Math.min(1, (now - start) / durationMs);
    el.textContent = text.slice(0, Math.ceil(text.length * frac));
    if (frac < 1) {
      promptTypeRaf = requestAnimationFrame(step);
    } else {
      el.textContent = text;
      el.classList.remove("declassify");
    }
  };
  el.textContent = "";
  promptTypeRaf = requestAnimationFrame(step);
}

function showScreen(name) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  const target = $("screen-" + name);
  if (target) target.classList.add("active");

  ["pack-list", "chapter-list", "bestiary-list", "calendar-grid"].forEach((id) => applyStagger($(id)));
  if (name === "menu") applyStagger(target && target.querySelector(".menu-actions"));

  if (name === "menu") {
    setJudgeSeal("idle");
    updateTelemetry(0, 0);
    refreshMenu();
  }
}

function obtenerAgenteDurmiente(answers) {
  if (!answers || Object.keys(answers).length === 0) return { palabra: "Desconocido", pts: 100 };

  const entradas = Object.entries(answers);

  // 1. Prioridad absoluta: buscar términos de 100 pts
  const candidatos100 = entradas.filter(([_, pts]) => Number(pts) === 100);
  if (candidatos100.length > 0) {
    // Elegir uno aleatorio de los de 100 para dar variedad si se consulta varias veces
    const elegido = candidatos100[Math.floor(Math.random() * candidatos100.length)];
    return { palabra: elegido[0], pts: 100 };
  }

  // 2. Si no hay de 100, buscar los de 85 pts
  const candidatos85 = entradas.filter(([_, pts]) => Number(pts) === 85);
  if (candidatos85.length > 0) {
    const elegido = candidatos85[Math.floor(Math.random() * candidatos85.length)];
    return { palabra: elegido[0], pts: 85 };
  }

  // 3. Fallback dinámico: obtener la palabra con el valor MÁXIMO real
  const maxPuntos = Math.max(...entradas.map(([_, pts]) => Number(pts)));
  const mejores = entradas.filter(([_, pts]) => Number(pts) === maxPuntos);
  const elegido = mejores[Math.floor(Math.random() * mejores.length)];
  return { palabra: elegido[0], pts: maxPuntos };
}

function roundPoints(r) {
  return typeof r.points === "number" ? r.points : TIERS[r.tier].pts;
}

function totalPoints() {
  if (game && typeof game._puntosTotalesDia === "number" && game._puntosTotalesDia > 0) {
    return game._puntosTotalesDia;
  }
  return game ? game.results.reduce((s, r) => s + roundPoints(r), 0) : 0;
}

function totalCoverUnits() {
  return game
    ? game.results.reduce((s, r) => s + (r.meters !== undefined ? r.meters : roundPoints(r) * COVER_UNITS_PER_POINT), 0)
    : 0;
}

function updateTelemetry(points, coverUnits = null) {
  const frac = Math.min(points / MAX_GAUGE_POINTS, 1);
  const pct = (frac * 100).toFixed(2);

  const fill = $("depthfill");
  const sub = $("depth-sub");
  if (fill) fill.style.height = pct + "%";
  if (sub) sub.style.bottom = pct + "%";

  const gaugeLabel = $("gauge-label");
  if (gaugeLabel) gaugeLabel.textContent = points + " pts";

  const coverEl = $("depthtext");
  const displayCover = coverUnits !== null ? coverUnits : points * COVER_UNITS_PER_POINT;
  if (coverEl) coverEl.textContent = String(displayCover).padStart(4, "0");
}

/* ---------- Persistencia Integral del Interrogatorio Diario (spyle_expediente_diaX) ---------- */
function getExpedienteKey(day = dayNumber()) {
  const dNum = typeof day === "string" ? day.replace(/^dia_?/, "") : day;
  return "spyle_expediente_dia" + dNum;
}

// Compatibilidad con claves previas
function getDailyStateStorageKey(day = dayNumber()) {
  return getExpedienteKey(day);
}

function getTodayISODate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getDailyState(day = dayNumber()) {
  const dNum = typeof day === "string" ? day.replace(/^dia_?/, "") : day;
  const canonicalKey = "spyle_expediente_dia" + dNum;
  const legacyKey = "spyle_daily_state_dia" + dNum;

  try {
    let raw = localStorage.getItem(canonicalKey);
    if (!raw) {
      raw = localStorage.getItem(legacyKey);
    }
    if (!raw) {
      // Fallback a daily_history si existiese
      const history = (typeof store !== "undefined" ? store.get("daily_history", {}) : null) || {};
      const h = history[dNum];
      if (h && h.done) {
        return {
          diaId: "dia" + dNum,
          fecha: getTodayISODate(),
          completado: true,
          puntosTotales: h.score || 0,
          puntosTotalesDia: h.score || 0,
          rondas: []
        };
      }
      return null;
    }

    const parsed = JSON.parse(raw);
    if (parsed) {
      // Normalizar campos (puntosTotales y puntosTotalesDia alineados)
      const pts = (typeof parsed.puntosTotales === "number")
        ? parsed.puntosTotales
        : (typeof parsed.puntosTotalesDia === "number" ? parsed.puntosTotalesDia : 0);
      parsed.puntosTotales = pts;
      parsed.puntosTotalesDia = pts;
      parsed.completado = parsed.completado !== false;
      if (!parsed.diaId) parsed.diaId = "dia" + dNum;
      if (!Array.isArray(parsed.rondas)) parsed.rondas = [];
    }
    return parsed;
  } catch (err) {
    console.warn("Error leyendo expediente diario:", err);
    return null;
  }
}

function saveDailyState(day = null) {
  if (!game || game.mode !== "daily") return null;
  const targetDay = day || game.day || dayNumber();
  const isDone = Array.isArray(game.results) && game.results.length >= (game.prompts ? game.prompts.length : ROUNDS);
  if (!isDone) return null;

  const rawSum = game ? game.results.reduce((s, r) => s + roundPoints(r), 0) : 0;
  const existingState = getDailyState(targetDay);
  let finalScore = (typeof game._puntosTotalesDia === "number" && game._puntosTotalesDia > 0)
    ? game._puntosTotalesDia
    : (rawSum > 0 ? rawSum : (existingState?.puntosTotales || existingState?.puntosTotalesDia || 0));

  game._puntosTotalesDia = finalScore;

  const existingRondasMap = {};
  if (existingState && Array.isArray(existingState.rondas)) {
    existingState.rondas.forEach((r) => {
      if (r && r.promptId) existingRondasMap[r.promptId] = r;
    });
  }

  const rondas = game.prompts.map((p, idx) => {
    const r = game.results[idx] || {};
    const existingR = existingRondasMap[p.id] || {};
    const unrec = Array.isArray(r.unrecognizedAttempts)
      ? r.unrecognizedAttempts
      : (Array.isArray(intentosNoReconocidosPorRonda[idx]) ? intentosNoReconocidosPorRonda[idx] : (existingR.intentosNoReconocidos || existingR.intentosFallidos || []));

    let mergedReclamaciones = [];
    if (Array.isArray(r.reclamaciones) && r.reclamaciones.length > 0) {
      mergedReclamaciones = r.reclamaciones.slice();
    } else if (Array.isArray(existingR.reclamaciones) && existingR.reclamaciones.length > 0) {
      mergedReclamaciones = existingR.reclamaciones.slice();
    } else {
      mergedReclamaciones = unrec.map((w) => ({ palabra: w, reclamada: false }));
    }

    const rPts = typeof r.points === "number" ? r.points : (existingR.puntosObtenidos !== undefined ? existingR.puntosObtenidos : roundPoints(r));
    const speed = r.speedBonus !== undefined ? Boolean(r.speedBonus) : Boolean(existingR.bonusVelocidad);
    const resp = r.answer !== undefined ? r.answer : (existingR.respuestaDada || "");
    const durmienteRef = (obtenerAgenteDurmiente(p.answers).palabra || existingR.referenciaDurmiente || p.ejemplo || "");

    return {
      promptId: p.id,
      promptTitle: p.texto,
      respuestaDada: resp,
      puntosObtenidos: rPts,
      bonusVelocidad: speed,
      referenciaDurmiente: durmienteRef,
      esEasterEgg: Boolean(r.esEasterEgg !== undefined ? r.esEasterEgg : existingR.esEasterEgg),
      intentosNoReconocidos: unrec.slice(),
      intentosFallidos: unrec.slice(),
      reclamaciones: mergedReclamaciones
    };
  });

  const expediente = {
    diaId: "dia" + targetDay,
    fecha: existingState?.fecha || getTodayISODate(),
    completado: true,
    puntosTotales: finalScore,
    puntosTotalesDia: finalScore,
    rondas: rondas
  };

  try {
    const canonicalKey = getExpedienteKey(targetDay);
    localStorage.setItem(canonicalKey, JSON.stringify(expediente));
    // Sincronizar clave heredada para máxima seguridad
    localStorage.setItem("spyle_daily_state_dia" + targetDay, JSON.stringify(expediente));
  } catch (err) {
    console.warn("Error guardando expediente diario:", err);
  }

  return expediente;
}

function restoreDailyStateAndRender(day = dayNumber()) {
  const state = getDailyState(day);
  if (!state || !state.completado) {
    return false;
  }

  renderizarInformeEvaluacion(state, day);
  return true;
}

function markWordAsClaimedInDailyState(word, roundIdx = null, dayOverride = null, promptObj = null) {
  if (!word) return;
  const cleanWord = String(word).trim();
  const normWord = normalizarTexto(cleanWord);
  const targetDay = dayOverride || ((game && game.day) ? game.day : dayNumber());

  const pObj = promptObj || currentSuggestingPrompt;
  const pId = pObj ? (pObj.id || pObj.promptId) : null;
  const pTitle = pObj ? (pObj.texto || pObj.promptTitle) : null;

  // Actualizar de forma exhaustiva las claves del expediente diario/histórico correspondiente
  const keysToUpdate = new Set([
    getExpedienteKey(targetDay),
    "spyle_daily_state_dia" + targetDay
  ]);

  // Si se está reclamando desde informe histórico o visor, incluir todas las claves existentes en localStorage
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && (k.startsWith("spyle_expediente_dia") || k.startsWith("spyle_daily_state_dia"))) {
      keysToUpdate.add(k);
    }
  }

  keysToUpdate.forEach((key) => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return;
      const state = JSON.parse(raw);
      if (!state || !Array.isArray(state.rondas)) return;

      let changed = false;
      const targetDayStr = String(targetDay).replace(/^dia_?/i, "");
      const isTargetDayKey = key === getExpedienteKey(targetDay) || key === "spyle_daily_state_dia" + targetDayStr;

      state.rondas.forEach((r, idx) => {
        if (!r) return;
        const unrecList = r.intentosNoReconocidos || r.intentosFallidos || [];
        const containsWord = unrecList.some((w) => normalizarTexto(w) === normWord);

        const matchesIdx = isTargetDayKey && (roundIdx !== null && roundIdx !== undefined && idx === roundIdx);
        const matchesPrompt = (pId && (r.promptId === pId || r.dailyId === pId)) ||
                              (pTitle && normalizarTexto(r.promptTitle) === normalizarTexto(pTitle));

        if (matchesIdx || (isTargetDayKey && matchesPrompt) || (isTargetDayKey && containsWord) || (matchesPrompt && containsWord)) {
          if (!Array.isArray(r.reclamaciones)) {
            r.reclamaciones = unrecList.map((w) => ({ palabra: w, reclamada: false }));
          }
          let found = false;
          r.reclamaciones.forEach((item) => {
            if (item && item.palabra && normalizarTexto(item.palabra) === normWord) {
              item.reclamada = true;
              found = true;
              changed = true;
            }
          });
          if (!found) {
            r.reclamaciones.push({ palabra: cleanWord, reclamada: true });
            changed = true;
          }
        }
      });

      if (changed) {
        localStorage.setItem(key, JSON.stringify(state));
        console.log(`[SPYLE // PERSISTENCIA] Expediente ${key} actualizado con reclamada: true para '${cleanWord}'.`);
      }
    } catch (err) {
      console.warn("Error persistiendo reclamación en", key, err);
    }
  });

  if (game && Array.isArray(game.results)) {
    game.results.forEach((res, idx) => {
      const isTargetRound = (roundIdx === null || roundIdx === undefined || idx === roundIdx);
      const unrec = res.unrecognizedAttempts || [];
      if (isTargetRound || unrec.some((w) => normalizarTexto(w) === normWord)) {
        if (!Array.isArray(res.reclamaciones)) {
          res.reclamaciones = unrec.map((w) => ({ palabra: w, reclamada: false }));
        }
        let f = false;
        res.reclamaciones.forEach((item) => {
          if (item && item.palabra && normalizarTexto(item.palabra) === normWord) {
            item.reclamada = true;
            f = true;
          }
        });
        if (!f) {
          res.reclamaciones.push({ palabra: cleanWord, reclamada: true });
        }
      }
    });
  }
}

function saveDaily() {
  if (!game || game.mode !== "daily") return;
  const isDone = game.results.length >= game.prompts.length;
  if (game.day === dayNumber()) {
    store.set("daily", {
      day: game.day,
      results: game.results,
      unrecognizedByRound: intentosNoReconocidosPorRonda,
      wildcardUsed: Boolean(game.wildcardUsed),
      idx: game.idx,
      started: game.started && !game.answered,
      done: isDone
    });
  }
  if (isDone && game.day) {
    saveDailyState(game.day);
    const scoreVal = (typeof game._puntosTotalesDia === "number" && game._puntosTotalesDia > 0)
      ? game._puntosTotalesDia
      : totalPoints();
    const history = store.get("daily_history", {}) || {};
    history[game.day] = {
      day: game.day,
      score: scoreVal,
      emojis: game.results.map(obtenerIconoRonda).join(""),
      done: true,
      timestamp: Date.now()
    };
    store.set("daily_history", history);
  }
}

function focusInput() {
  const input = $("answer-input");
  if (!input) return;
  input.focus({ preventScroll: true });
  requestAnimationFrame(() => input.focus({ preventScroll: true }));
  setTimeout(() => input.focus({ preventScroll: true }), 40);
}

/* ---------- Lógica del Comodín (Protocolo Doble Fondo) ---------- */
function updateWildcardUI() {
  const btn = $("btn-wildcard");
  const label = $("wc-label");
  const sideWcState = $("side-wc-state");
  const sideWcDisplay = $("side-wildcard-display");
  if (!btn || !label || !game) return;

  // Bloqueo exclusivo para Modo Ilimitado
  if (game.mode === "unlimited" || game.wildcardAvailable === false) {
    btn.className = "btn-wildcard disabled-mode";
    btn.disabled = true;
    label.textContent = "[ COMODÍN: NO DISPONIBLE EN ENTRENAMIENTO ]";
    if (sideWcState) {
      sideWcState.className = "side-wc-state disabled-mode";
      sideWcState.textContent = "NO DISPONIBLE";
    }
    if (sideWcDisplay) {
      sideWcDisplay.className = "side-wildcard-display disabled-mode";
    }
    return;
  }

  if (sideWcDisplay) {
    sideWcDisplay.classList.remove("disabled-mode");
  }

  if (game.wildcardBurnedThisRound) {
    btn.className = "btn-wildcard burned";
    btn.disabled = true;
    label.textContent = "[COMODÍN QUEMADO - FALLO DE INFILTRACIÓN]";
    if (sideWcState) {
      sideWcState.className = "side-wc-state burned";
      sideWcState.textContent = "COMODÍN QUEMADO";
    }
    if (sideWcDisplay) {
      sideWcDisplay.className = "side-wildcard-display burned";
    }
  } else if (game.wildcardUsed) {
    btn.className = "btn-wildcard used";
    btn.disabled = true;
    label.textContent = "Protocolo Doble Fondo: Consumido en esta sesión";
    if (sideWcState) {
      sideWcState.className = "side-wc-state used";
      sideWcState.textContent = "CONSUMIDO";
    }
    if (sideWcDisplay) {
      sideWcDisplay.className = "side-wildcard-display";
    }
  } else if (!rondaLimpia) {
    btn.className = "btn-wildcard locked-dirty";
    btn.disabled = true;
    label.textContent = "Protocolo Doble Fondo: Bloqueado en esta ronda (1.0x nominal)";
    if (sideWcState) {
      sideWcState.className = "side-wc-state locked";
      sideWcState.textContent = "BLOQUEADO EN ESTA RONDA";
    }
    if (sideWcDisplay) {
      sideWcDisplay.className = "side-wildcard-display";
    }
  } else if (game.wildcardActive) {
    btn.className = "btn-wildcard active";
    btn.disabled = false;
    label.textContent = "⚡ DOBLE FONDO ARMADO (x2 cobertura y desclasifica archivo con 65+ pts)";
    if (sideWcState) {
      sideWcState.className = "side-wc-state active";
      sideWcState.textContent = "⚡ DOBLE FONDO ARMADO";
    }
    if (sideWcDisplay) {
      sideWcDisplay.className = "side-wildcard-display active";
    }
  } else {
    btn.className = "btn-wildcard";
    btn.disabled = false;
    label.textContent = "🃏 Protocolo Doble Fondo: Disponible (Pulsa para armar)";
    if (sideWcState) {
      sideWcState.className = "side-wc-state ready";
      sideWcState.textContent = "DISPONIBLE PARA ACTIVAR";
    }
    if (sideWcDisplay) {
      sideWcDisplay.className = "side-wildcard-display";
    }
  }
}

function toggleWildcard() {
  if (!game || game.mode === "unlimited" || game.wildcardAvailable === false || game.answered || game.wildcardUsed || !rondaLimpia) return;
  game.wildcardActive = !game.wildcardActive;
  if (game.wildcardActive) {
    sound.playTone(840, "triangle", 0.1, 0.16);
  } else {
    sound.playTone(420, "sine", 0.07, 0.12);
  }
  updateWildcardUI();
  focusInput();
}

/* ---------- Flujo de Partida ---------- */
/** Comprueba por raíz canónica (sin artículo inicial) si un término ya puntuó en la sesión activa. */
function yaUsadaEnSesionActual(palabra, gameObj = game) {
  const canon = obtenerFormaCanonica(palabra);
  if (!canon || !gameObj) return false;

  if (gameObj.usedCanonicalAnswers instanceof Set && gameObj.usedCanonicalAnswers.has(canon)) {
    return true;
  }

  if (Array.isArray(gameObj.results)) {
    return gameObj.results.some((r) => {
      if (!r || !r.answer || r.tier === "fail") return false;
      const rPts = typeof r.points === "number" ? r.points : (r.puntosObtenidos || 0);
      if (rPts <= 0) return false;
      return obtenerFormaCanonica(r.answer) === canon;
    });
  }

  return false;
}

function startGame(mode, prompts, extra = {}) {
  intentosNoReconocidosPorRonda = prompts.map(() => []);
  rondaLimpia = true;
  const isUnlimitedMode = mode === "unlimited";
  game = {
    mode,
    prompts,
    results: [],
    usedCanonicalAnswers: new Set(),
    idx: 0,
    started: false,
    answered: false,
    wildcardAvailable: !isUnlimitedMode,
    wildcardUsed: isUnlimitedMode,
    wildcardActive: false,
    wildcardBurnedThisRound: false,
    ...extra
  };
  showScreen("game");
  $("mode-label").textContent = extra.label || "";
  startRound();
}

function startRound() {
  const rondaActual = game.idx;
  const p = game.prompts[rondaActual];
  if (!Array.isArray(intentosNoReconocidosPorRonda[rondaActual])) {
    intentosNoReconocidosPorRonda[rondaActual] = [];
  }

  game.started = true;
  game.answered = false;
  game.wildcardBurnedThisRound = false;
  rondaLimpia = intentosNoReconocidosPorRonda[rondaActual].length === 0;
  lastTickedSec = -1;
  clearRejectFeedback();
  renderLiveAttempts(rondaActual);
  saveDaily();

  $("round-label").textContent = `${rondaActual + 1}/${game.prompts.length}`;
  $("score-label").textContent = totalPoints() + " pts";
  typewritePrompt($("prompt-text"), p.texto, 400);
  $("result").classList.add("hidden");
  $("result-speed-bonus").classList.add("hidden");
  $("result-wildcard-note").classList.add("hidden");
  const btnClaimRoundInit = $("btn-claim-round");
  if (btnClaimRoundInit) btnClaimRoundInit.classList.add("hidden");

  const input = $("answer-input");
  input.value = "";
  input.disabled = false;
  $("btn-submit").disabled = false;

  updateWildcardUI();
  setJudgeSeal("idle", {
    stamp: `[ CONSULTA 0${rondaActual + 1}/0${game.prompts.length} · EN ESCUCHA ]`,
    subtext: "Transmita una referencia local creíble antes de que expire el tiempo.",
    channel: "INTERROGATORIO EN CURSO",
    serial: `EXP: ${p.id.toUpperCase()}`
  });
  updateTelemetry(totalPoints(), totalCoverUnits());

  // Actualizar telemetría lateral de escritorio
  const sideMissionDate = $("side-mission-date");
  if (sideMissionDate) {
    if (game.mode === "daily" && game.day) {
      sideMissionDate.textContent = esDiaArchivoMixto(game.day)
        ? obtenerEtiquetaDia(game.day)
        : `EXPEDIENTE #${game.day}`;
    } else {
      sideMissionDate.textContent = game.day ? `EXPEDIENTE #${game.day}` : "SIMULACRO CONTINUO";
    }
  }
  renderSideDossier();

  deadline = performance.now() + ROUND_SECONDS * 1000;
  clearInterval(timerId);
  timerId = setInterval(tick, 50);
  tick();

  focusInput();
  setTimeout(() => programarEncuadreTeclado(true), 450);
}

function tick() {
  const left = Math.max(0, deadline - performance.now());
  const sec = Math.ceil(left / 1000);

  const fill = $("timer-fill");
  if (fill) {
    fill.style.width = (left / (ROUND_SECONDS * 1000)) * 100 + "%";
    fill.classList.toggle("warn", left < 10000 && left >= 6000);
    fill.classList.toggle("low", left < 6000);
  }

  // Temporizador Circular Táctico (SVG)
  const cProgress = $("c-timer-progress");
  const cText = $("circular-timer-text");
  const CIRCLE_CIRCUMFERENCE = 339.292; // 2 * PI * 54
  if (cProgress) {
    const fraction = left / (ROUND_SECONDS * 1000);
    const strokeOffset = CIRCLE_CIRCUMFERENCE * (1 - fraction);
    cProgress.style.strokeDashoffset = strokeOffset;
    cProgress.classList.toggle("speed-window", rondaLimpia && left >= SPEED_BONUS_MIN_LEFT_MS);
    cProgress.classList.toggle("warn", left < 10000 && left >= 6000);
    cProgress.classList.toggle("low", left < 6000);
  }
  if (cText) {
    cText.textContent = sec + "s";
  }

  updateSpeedIndicator(left);
  const timerText = $("timer-text");
  if (timerText) timerText.textContent = sec + "s";

  if (sec <= 5 && sec > 0 && sec !== lastTickedSec) {
    lastTickedSec = sec;
    sound.tick(sec <= 2);
  }

  if (left <= 0) {
    submitAnswer(true);
  }
}

function submitAnswer(timeout = false) {
  if (!game || game.answered) return;

  const rondaActual = game.idx;
  const p = game.prompts[rondaActual];
  const input = $("answer-input");
  const palabraEscrita = input.value.trim();

  if (!Array.isArray(intentosNoReconocidosPorRonda[rondaActual])) {
    intentosNoReconocidosPorRonda[rondaActual] = [];
  }

  // Envío manual durante los 25 s: permitir intentos múltiples si no está catalogada
  if (!timeout) {
    if (!palabraEscrita) {
      input.focus({ preventScroll: true });
      return;
    }

    const candidateTier = evaluate(p, palabraEscrita);
    const canonEscrita = obtenerFormaCanonica(palabraEscrita);

    if (candidateTier === "fail") {
      // El temporizador NO se detiene: registrar palabra no reconocida y mostrar en #intentos-en-vivo
      const bucket = intentosNoReconocidosPorRonda[rondaActual];
      if (!bucket.some((w) => (obtenerFormaCanonica(w) || normalizarTexto(w)) === (canonEscrita || normalizarTexto(palabraEscrita)))) {
        intentosNoReconocidosPorRonda[rondaActual].push(palabraEscrita);
      }
      renderLiveAttempts(rondaActual);

      // Cláusula de Multiplicador Limpio / Tiro Único: anular bonificaciones tras primer fallo
      rondaLimpia = false;
      updateSpeedIndicator(Math.max(0, deadline - performance.now()));

      let burnedWildcardNow = false;
      if (game.wildcardActive) {
        game.wildcardActive = false;
        game.wildcardUsed = true;
        game.wildcardBurnedThisRound = true;
        burnedWildcardNow = true;
      }
      updateWildcardUI();
      saveDaily();

      input.value = "";
      input.focus({ preventScroll: true });
      sound.rejectBeep();
      if (burnedWildcardNow) {
        sound.playTone(150, "sawtooth", 0.18, 0.16);
        triggerRejectFeedback("[COMODÍN QUEMADO - FALLO DE INFILTRACIÓN]", true);
      } else {
        triggerRejectFeedback();
      }
      return;
    }

    // Evitar puntuar dos veces por la misma palabra canónica (con/sin artículo o variante ya usada en sesión)
    if (yaUsadaEnSesionActual(palabraEscrita, game)) {
      input.value = "";
      input.focus({ preventScroll: true });
      sound.rejectBeep();
      triggerRejectFeedback("// Término ya utilizado en esta sesión - Prueba otro");
      return;
    }

    if (canonEscrita) {
      if (!(game.usedCanonicalAnswers instanceof Set)) {
        game.usedCanonicalAnswers = new Set();
      }
      game.usedCanonicalAnswers.add(canonEscrita);
    }

    // Acierto (> 0 pts): detener inmediatamente el temporizador y puntuar
    game.answered = true;
    clearInterval(timerId);
    clearRejectFeedback();
    roundEndedAt = performance.now();

    const tier = candidateTier;
    const t = TIERS[tier];

    // Interceptar condición Easter Egg de desbloqueo criptográfico
    const isEE = Boolean(checkEasterEggUnlock(p, palabraEscrita));

    input.disabled = true;
    $("btn-submit").disabled = true;

    // Bonificación de velocidad (+20%) SOLO si rondaLimpia === true y quedan >= 19 s; si no, valor nominal 1.0x
    const timeLeftMs = deadline - performance.now();
    const elapsedMs = (ROUND_SECONDS * 1000) - timeLeftMs;
    const speedBonus = rondaLimpia && t.pts > 0 && timeLeftMs >= SPEED_BONUS_MIN_LEFT_MS;
    const roundPts = speedBonus ? Math.ceil(t.pts * SPEED_BONUS_MULT) : t.pts;

    // Evaluaciones tácticas inmediatas en la ronda activa:
    // 1. logro_reflejos_frio: Responde de forma válida en menos de 2,0 segundos
    if (elapsedMs < 2000 && t.pts > 0) {
      unlockAchievement("logro_reflejos_frio");
    }

    // 2. logro_al_limite: Acierta una palabra válida quedando menos de 1,0 segundo en el temporizador
    if (timeLeftMs <= 1000 && timeLeftMs > 0 && t.pts > 0) {
      unlockAchievement("logro_al_limite");
    }

    // Comprobar activación de Comodín (solo aplicable si rondaLimpia === true)
    let roundCover = roundPts * COVER_UNITS_PER_POINT;
    let isWildcardDoubled = false;
    let unlockedArchive = null;
    let wildcardFailedAttempt = false;

    if (rondaLimpia && game.wildcardActive) {
      game.wildcardUsed = true;
      game.wildcardActive = false;

      if (t.pts >= 65) {
        isWildcardDoubled = true;
        roundCover = roundCover * 2;
        unlockAchievement("logro_comodin_dorado");
      } else {
        wildcardFailedAttempt = true;
      }
    } else if (game.wildcardActive) {
      game.wildcardUsed = true;
      game.wildcardActive = false;
    }

    updateWildcardUI();

    game.results.push({
      tier,
      answer: palabraEscrita,
      points: roundPts,
      speedBonus,
      meters: roundCover,
      wildcardDoubled: isWildcardDoubled,
      esEasterEgg: isEE,
      unrecognizedAttempts: intentosNoReconocidosPorRonda[rondaActual].slice()
    });
    game.idx++;

    // En el momento exacto en que el jugador envía su última respuesta en vivo
    if (game.idx >= game.prompts.length) {
      comprobarLogros();
    }

    setJudgeSeal(tier, { timeout: false, pts: roundPts });
    sound.tierSound(tier);

    animarSubidaPuntuacion(t.pts, roundPts);
    updateTelemetry(totalPoints(), totalCoverUnits());
    $("score-label").textContent = totalPoints() + " pts";
    $("result-emoji").textContent = t.emoji;
    $("result-stamp-tag").textContent = t.stamp;
    $("result-text").textContent = `${t.nombre} · +${roundPts} pts (+${fmt(roundCover)} cob.)`;

    const speedEl = $("result-speed-bonus");
    if (speedEl) {
      if (speedBonus) {
        speedEl.textContent = `⚡ +20% Impulso de velocidad (${t.pts} → ${roundPts} pts)`;
        speedEl.classList.remove("hidden");
        speedEl.style.animation = "none";
        void speedEl.offsetWidth;
        speedEl.style.animation = "";
      } else {
        speedEl.classList.add("hidden");
      }
    }

    const wcNote = $("result-wildcard-note");
    if (wcNote) {
      if (isWildcardDoubled) {
        wcNote.textContent = `🃏 DOBLE FONDO EXITOSO: Cobertura x2 (+${fmt(roundCover)}) ${unlockedArchive ? `· Desclasificado: ${unlockedArchive.icono} ${unlockedArchive.nombre}` : ""}`;
        wcNote.classList.remove("hidden");
      } else if (game.wildcardBurnedThisRound) {
        wcNote.textContent = "🃏 [COMODÍN QUEMADO - FALLO DE INFILTRACIÓN] · Acreditado valor nominal base (1.0x).";
        wcNote.classList.remove("hidden");
      } else if (wildcardFailedAttempt) {
        wcNote.textContent = "🃏 Protocolo Doble Fondo agotado sin efecto (exigía nivel de 65+ pts).";
        wcNote.classList.remove("hidden");
      } else {
        wcNote.classList.add("hidden");
      }
    }

    const btnClaimRound = $("btn-claim-round");
    if (btnClaimRound) {
      const currentUnrec = Array.isArray(intentosNoReconocidosPorRonda[rondaActual]) ? intentosNoReconocidosPorRonda[rondaActual] : [];
      if (currentUnrec.length > 0) {
        const lastWord = currentUnrec[currentUnrec.length - 1] || "";
        const yaReclamada = lastWord ? yaFueReclamadaGlobalmente(p.texto || p.id, lastWord) : false;
        if (yaReclamada) {
          btnClaimRound.textContent = "[ ✓ Ya enviada anteriormente ]";
          btnClaimRound.disabled = true;
          btnClaimRound.classList.add("claimed");
          btnClaimRound.classList.remove("hidden");
          btnClaimRound.onclick = null;
        } else {
          btnClaimRound.textContent = "[ 📡 RECLAMAR TÉRMINO A CONTRAINTELIGENCIA ]";
          btnClaimRound.disabled = false;
          btnClaimRound.classList.remove("claimed", "hidden");
          btnClaimRound.onclick = () => {
            openSuggestionModal(p, lastWord, btnClaimRound, rondaActual, game && game.day);
          };
        }
      } else {
        btnClaimRound.classList.add("hidden");
      }
    }

    $("btn-next").textContent = game.idx >= game.prompts.length ? "Emitir expediente final ➔" : "Siguiente consulta ➔";
    $("result").classList.remove("hidden");

    renderSideDossier();
    saveDaily();
    $("btn-next").focus();
    return;
  }

  // Agotamiento del tiempo (0 s): calificar definitivamente con 0 pts (⬛ Tapadera caída)
  game.answered = true;
  clearInterval(timerId);
  clearRejectFeedback();
  roundEndedAt = performance.now();

  input.value = "";
  input.disabled = true;
  $("btn-submit").disabled = true;

  let wildcardFailedAttempt = false;
  if (game.wildcardActive) {
    game.wildcardUsed = true;
    game.wildcardActive = false;
    wildcardFailedAttempt = true;
  }
  updateWildcardUI();

  const roundAttempts = intentosNoReconocidosPorRonda[rondaActual].slice();
  const t = TIERS.fail;

  game.results.push({
    tier: "fail",
    answer: "",
    points: 0,
    speedBonus: false,
    meters: 0,
    wildcardDoubled: false,
    unrecognizedAttempts: roundAttempts
  });
  game.idx++;

  // En el momento exacto en que finaliza la última ronda en vivo por tiempo
  if (game.idx >= game.prompts.length) {
    comprobarLogros();
  }

  setJudgeSeal("fail", { timeout: true, pts: 0 });
  sound.tierSound("fail");

  updateTelemetry(totalPoints(), totalCoverUnits());
  $("score-label").textContent = totalPoints() + " pts";
  $("result-emoji").textContent = t.emoji;
  $("result-stamp-tag").textContent = "[ TIEMPO AGOTADO · TAPADERA CAÍDA ]";
  $("result-text").textContent = "⬛ Tapadera caída · 0 pts";
  $("result-speed-bonus").classList.add("hidden");

  const wcNote = $("result-wildcard-note");
  if (wcNote) {
    if (game.wildcardBurnedThisRound) {
      wcNote.textContent = "🃏 [COMODÍN QUEMADO - FALLO DE INFILTRACIÓN] · Tiempo agotado.";
      wcNote.classList.remove("hidden");
    } else if (wildcardFailedAttempt) {
      wcNote.textContent = "🃏 Protocolo Doble Fondo agotado sin efecto (tiempo expirado).";
      wcNote.classList.remove("hidden");
    } else {
      wcNote.classList.add("hidden");
    }
  }

  const btnClaimRound = $("btn-claim-round");
  if (btnClaimRound) {
    const currentUnrec = Array.isArray(intentosNoReconocidosPorRonda[rondaActual]) ? intentosNoReconocidosPorRonda[rondaActual] : [];
    if (currentUnrec.length > 0) {
      const lastWord = currentUnrec[currentUnrec.length - 1] || "";
      const yaReclamada = lastWord ? yaFueReclamadaGlobalmente(p.texto || p.id, lastWord) : false;
      if (yaReclamada) {
        btnClaimRound.textContent = "[ ✓ Ya enviada anteriormente ]";
        btnClaimRound.disabled = true;
        btnClaimRound.classList.add("claimed");
        btnClaimRound.classList.remove("hidden");
        btnClaimRound.onclick = null;
      } else {
        btnClaimRound.textContent = "[ 📡 RECLAMAR TÉRMINO A CONTRAINTELIGENCIA ]";
        btnClaimRound.disabled = false;
        btnClaimRound.classList.remove("claimed", "hidden");
        btnClaimRound.onclick = () => {
          openSuggestionModal(p, lastWord, btnClaimRound, rondaActual, game && game.day);
        };
      }
    } else {
      btnClaimRound.classList.add("hidden");
    }
  }

  $("btn-next").textContent = game.idx >= game.prompts.length ? "Emitir expediente final ➔" : "Siguiente consulta ➔";
  $("result").classList.remove("hidden");

  renderSideDossier();
  saveDaily();
  $("btn-next").focus();
}

function nextStep() {
  if (!game) return;
  if (game.idx >= game.prompts.length) {
    if (game.mode === "unlimited") {
      // In unlimited mode, fetch more prompts seamlessly to continue infinite streak!
      const morePrompts = unlimitedPrompts();
      morePrompts.forEach((p) => {
        game.prompts.push(p);
        intentosNoReconocidosPorRonda.push([]);
      });
      startRound();
      return;
    }
    return finish();
  }
  startRound();
}

function finish() {
  if (game && !game._readOnly && !game._isHistoricViewer) {
    comprobarLogros();
  }

  if (game.mode === "daily") {
    saveDaily();
    saveDailyState(game.day);
  }

  if (game.mode === "pack" && game.packId && game.chapter) {
    const pts = totalPoints();
    const prog = getPackProgress();
    const chData = prog[game.packId][game.chapter];

    chData.bestScore = Math.max(chData.bestScore, pts);
    if (pts >= CHAPTER_PASS_POINTS) {
      chData.passed = true;
      const nextCh = game.chapter + 1;
      if (prog[game.packId][nextCh]) {
        prog[game.packId][nextCh].unlocked = true;
      }
    }
    savePackProgress(prog);
  }

  renderFinal();
}

/* ---------- Tarjeta Final de Misión Compartible y Desglose ---------- */
function shareText() {
  const pts = totalPoints();
  const emojis = game.results.map(obtenerIconoRonda).join("");
  return `SPYLE #${game.day || dayNumber()} 🗂️\nAptitud de Infiltración: ${pts} pts\n${emojis}\nspyle.app`;
}

function renderizarInformeEvaluacion(expedienteParam = null, dayParam = null) {
  showScreen("final");

  // Si se pasa un expediente guardado, reconstruir el estado de la partida
  if (expedienteParam && expedienteParam.completado) {
    const dNum = dayParam || (expedienteParam.diaId ? Number(String(expedienteParam.diaId).replace(/^dia_?/, "")) : dayNumber());
    const prompts = dailyPrompts(dNum);
    const results = [];
    intentosNoReconocidosPorRonda = prompts.map(() => []);

    const ptsExp = (typeof expedienteParam.puntosTotales === "number")
      ? expedienteParam.puntosTotales
      : (typeof expedienteParam.puntosTotalesDia === "number" ? expedienteParam.puntosTotalesDia : 0);

    const hasRondas = Array.isArray(expedienteParam.rondas) && expedienteParam.rondas.length > 0;

    prompts.forEach((p, idx) => {
      const savedR = hasRondas
        ? (expedienteParam.rondas.find((r) => r && r.promptId === p.id) || expedienteParam.rondas[idx])
        : null;

      if (savedR) {
        const isFail = !savedR.respuestaDada && (savedR.puntosObtenidos === 0);
        const tierObj = Object.entries(TIERS).find(([k, v]) => v.pts === savedR.puntosObtenidos);
        const tierKey = isFail
          ? "fail"
          : (tierObj ? tierObj[0] : (savedR.puntosObtenidos >= 100 ? "trillion" : savedR.puntosObtenidos >= 65 ? "rare" : savedR.puntosObtenidos >= 45 ? "schooler" : savedR.puntosObtenidos >= 25 ? "tooclever" : "plankton"));

        const unrec = Array.isArray(savedR.intentosNoReconocidos)
          ? savedR.intentosNoReconocidos.slice()
          : (Array.isArray(savedR.intentosFallidos) ? savedR.intentosFallidos.slice() : []);

        intentosNoReconocidosPorRonda[idx] = unrec.slice();

        results.push({
          tier: tierKey,
          answer: savedR.respuestaDada || "",
          points: savedR.puntosObtenidos,
          speedBonus: Boolean(savedR.bonusVelocidad),
          meters: savedR.puntosObtenidos * COVER_UNITS_PER_POINT,
          wildcardDoubled: false,
          unrecognizedAttempts: unrec,
          reclamaciones: Array.isArray(savedR.reclamaciones) ? savedR.reclamaciones.slice() : []
        });
      } else {
        // Fallback táctico seguro si faltan rondas detalladas
        const estimatedPts = Math.round(ptsExp / ROUNDS);
        results.push({
          tier: ptsExp > 0 ? "schooler" : "fail",
          answer: ptsExp > 0 ? "(Registro consolidado)" : "",
          points: estimatedPts,
          speedBonus: false,
          meters: estimatedPts * COVER_UNITS_PER_POINT,
          wildcardDoubled: false,
          unrecognizedAttempts: [],
          reclamaciones: []
        });
      }
    });

    game = {
      mode: "daily",
      day: dNum,
      label: obtenerEtiquetaDia(dNum),
      prompts: prompts,
      results: results,
      idx: prompts.length,
      started: false,
      answered: true,
      wildcardUsed: true,
      wildcardActive: false,
      wildcardBurnedThisRound: false,
      _puntosTotalesDia: ptsExp,
      _historicalRecorded: true,
      _readOnly: true,
      _isHistoricViewer: true,
      _logrosEvaluados: true
    };
  }

  // Comprobar si existe expediente guardado para proteger la puntuación
  if (game && game.mode === "daily" && game.day) {
    const existingSt = getDailyState(game.day);
    const scoreGuard = (existingSt && typeof existingSt.puntosTotales === "number" && existingSt.puntosTotales > 0)
      ? existingSt.puntosTotales
      : (existingSt && typeof existingSt.puntosTotalesDia === "number" ? existingSt.puntosTotalesDia : null);
    if (scoreGuard !== null) {
      game._puntosTotalesDia = scoreGuard;
    }
  }

  const pts = (game && typeof game._puntosTotalesDia === "number" && game._puntosTotalesDia > 0)
    ? game._puntosTotalesDia
    : totalPoints();
  const cover = totalCoverUnits();

  // Actualizar sello del dictamen
  if (pts >= 500) {
    setJudgeSeal("trillion", { pts });
  } else if (pts >= 250) {
    setJudgeSeal("schooler", { pts });
  } else if (pts > 0) {
    setJudgeSeal("tooclever", { pts });
  } else {
    setJudgeSeal("fail", { pts: 0 });
  }

  updateTelemetry(pts, cover);

  // Aislamiento: renderizarInformeEvaluacion es estrictamente de solo lectura.
  // Prohibido evaluar o desbloquear condecoraciones al visualizar expedientes o historial.

  let title = game.label || "Informe de Misión";
  if (game.mode === "pack" && game.chapter) {
    title += pts >= CHAPTER_PASS_POINTS ? " — [CAPÍTULO AUTORIZADO]" : " — [ACCESO DENEGADO: <250 PTS]";
  }
  $("final-title").textContent = title;
  $("final-head").innerHTML = `SPYLE #${game.day || dayNumber()} <span class="tactical-icon">🗂️</span>`;
  $("final-score").textContent = `${pts} pts`;
  $("final-emojis").innerHTML = game.results.map((r) => {
    const icon = obtenerIconoRonda(r);
    const isGold = icon === "🔑" || icon === "🎖️";
    return `<span class="round-emoji${isGold ? " gold-emoji" : ""}">${icon}</span>`;
  }).join("");
  $("final-depth").textContent = `Índice de Cobertura Operativa: ${fmt(cover)} uds.${cover > pts * COVER_UNITS_PER_POINT ? " · [Doble Fondo x2 aplicado]" : ""}`;
  $("copy-msg").textContent = "";

  const box = $("breakdown");
  box.innerHTML = "";

  game.prompts.forEach((p, i) => {
    const r = game.results[i] || {};
    const t = TIERS[r.tier] || TIERS.fail;
    const rPts = roundPoints(r);
    const isFail = r.tier === "fail" || rPts === 0;
    const unrecognized = Array.isArray(r.unrecognizedAttempts)
      ? r.unrecognizedAttempts
      : (Array.isArray(intentosNoReconocidosPorRonda[i]) ? intentosNoReconocidosPorRonda[i] : []);

    const row = document.createElement("div");
    row.className = `row stagger-in ${isFail ? "row-fail" : ""} ${r.wildcardDoubled ? "row-wildcard" : ""}`;
    row.style.setProperty("--i", i);

    const headWrap = document.createElement("div");
    headWrap.className = "row-top";

    const head = document.createElement("div");
    head.className = "row-header";
    const tags = [
      r.speedBonus ? "⚡ +20% velocidad" : "",
      r.wildcardDoubled ? "🃏 x2 Doble Fondo" : ""
    ].filter(Boolean).join(" · ");
    const rIcon = obtenerIconoRonda(r);
    const isGold = rIcon === "🔑" || rIcon === "🎖️";
    const iconSpan = document.createElement("span");
    iconSpan.className = `tactical-icon${isGold ? " gold-icon" : ""}`;
    iconSpan.textContent = rIcon;
    head.append(iconSpan, ` ${p.texto} — ${rPts} pts${tags ? ` [${tags}]` : ""}`);
    headWrap.appendChild(head);

    const mine = document.createElement("div");
    mine.className = "row-answer";
    if (isFail) {
      mine.append("Estado: ");
      const b = document.createElement("b");
      b.textContent = "⬛ Tapadera caída (tiempo agotado)";
      mine.append(b);
    } else {
      mine.append("Respuesta validada: ");
      const b = document.createElement("b");
      b.textContent = r.answer;
      mine.append(b);
    }

    const durmiente = obtenerAgenteDurmiente(p.answers);
    const ex = document.createElement("div");
    ex.className = "row-example";
    ex.innerHTML = `🎖️ Referencia Agente Durmiente (${durmiente.pts} pts): <strong>${durmiente.palabra}</strong>`;

    row.append(headWrap, mine, ex);

    if (unrecognized.length > 0) {
      const unrecBlock = document.createElement("div");
      unrecBlock.className = "unrecognized-block";

      const unrecLabel = document.createElement("div");
      unrecLabel.className = "unrecognized-label";
      unrecLabel.textContent = "Intentos no reconocidos:";

      const unrecItems = document.createElement("div");
      unrecItems.className = "unrecognized-items";

      const roundReclamaciones = Array.isArray(r.reclamaciones) ? r.reclamaciones : [];
      const promptId = r.promptId || (p && p.id) || (r.promptTitle ? resolverPromptId(r.promptTitle) : "");
      const tituloCategoria = (p && p.texto) || r.promptTitle || "";
      unrecognized.forEach((palabra) => {
        const chip = document.createElement("span");
        chip.className = "unrecognized-chip";

        const wordSpan = document.createElement("span");
        wordSpan.className = "unrecognized-word";
        wordSpan.textContent = `[${palabra}]`;

        const isClaimedLocal = roundReclamaciones.some((rc) => rc && rc.palabra && normalizarTexto(rc.palabra) === normalizarTexto(palabra) && rc.reclamada === true);
        const isClaimedGlobal = yaFueReclamadaGlobalmente(tituloCategoria || promptId, palabra);
        const isClaimed = isClaimedLocal || isClaimedGlobal;

        const claimBtn = document.createElement("button");
        claimBtn.className = "btn-claim-inline" + (isClaimed ? " claimed" : "");
        claimBtn.type = "button";
        if (isClaimed) {
          claimBtn.textContent = "[ ✓ Reclamada ]";
          claimBtn.disabled = true;
        } else {
          claimBtn.textContent = "[ ✉️ Reclamar ]";
          claimBtn.addEventListener("click", () => openSuggestionModal(p, palabra, claimBtn, i, game && game.day));
        }

        chip.append(wordSpan, claimBtn);
        unrecItems.appendChild(chip);
      });

      unrecBlock.append(unrecLabel, unrecItems);
      row.appendChild(unrecBlock);
    }

    box.appendChild(row);
  });
}

function renderFinal() {
  renderizarInformeEvaluacion();
}

async function copyResult() {
  const text = shareText();
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.append(ta);
    ta.select();
    try { document.execCommand("copy"); } catch { /* sin portapapeles */ }
    ta.remove();
  }
  $("copy-msg").textContent = "✔ Expediente copiado al portapapeles.";
}

/* ---------- Sistema Blindado de Transmisión de Inteligencia de Campo ---------- */
let currentSuggestingPrompt = null;
let currentClaimButton = null;
let currentClaimRoundIdx = null;
let currentClaimDay = null;
let suggestionCloseTimer = null;
let modalHideTimer = null;

function openSuggestionModal(prompt, initialWord = "", triggerBtn = null, roundIdx = null, dayParam = null) {
  clearTimeout(suggestionCloseTimer);
  clearTimeout(modalHideTimer);
  $("modal-suggestion").classList.remove("closing");
  currentSuggestingPrompt = prompt;
  currentClaimButton = triggerBtn;
  currentClaimRoundIdx = (roundIdx !== null && roundIdx !== undefined) ? roundIdx : null;
  currentClaimDay = dayParam || ((game && game.day) ? game.day : dayNumber());

  const promptEl = $("modal-prompt-text");
  const promptText = (prompt && (prompt.texto || prompt.promptTitle)) || (typeof prompt === "string" ? prompt : "");
  if ("value" in promptEl) {
    promptEl.value = promptText;
  } else {
    promptEl.textContent = promptText;
  }

  const wordInput = $("sug-word");
  wordInput.value = initialWord || "";

  const submitBtn = $("btn-submit-sug");
  const statusEl = $("sug-status");

  const yaReclamada = initialWord ? yaFueReclamadaGlobalmente(promptText || prompt, initialWord) : false;

  if (yaReclamada) {
    wordInput.disabled = true;
    submitBtn.disabled = true;
    statusEl.textContent = "// TÉRMINO YA RECLAMADO ANTERIORMENTE";
    statusEl.classList.remove("hidden");
  } else {
    wordInput.disabled = false;
    submitBtn.disabled = false;
    statusEl.textContent = "";
    statusEl.classList.add("hidden");
  }

  $("modal-suggestion").classList.remove("hidden");
  wordInput.focus();
  wordInput.setSelectionRange(wordInput.value.length, wordInput.value.length);
}

function closeSuggestionModal() {
  clearTimeout(suggestionCloseTimer);
  const modal = $("modal-suggestion");
  currentSuggestingPrompt = null;
  currentClaimButton = null;
  currentClaimDay = null;
  if (modal.classList.contains("hidden")) return;
  modal.classList.add("closing");
  clearTimeout(modalHideTimer);
  modalHideTimer = setTimeout(() => {
    modal.classList.add("hidden");
    modal.classList.remove("closing");
  }, 180);
}

async function transmitirSugerencia(categoria, palabra) {
  const cleanWord = (palabra || "").trim();
  if (!cleanWord) {
    $("sug-word").focus();
    return;
  }

  const promptTitulo = (currentSuggestingPrompt && (currentSuggestingPrompt.texto || currentSuggestingPrompt.promptTitle)) || (typeof categoria === "string" ? categoria : "");
  const promptId = (currentSuggestingPrompt && (currentSuggestingPrompt.id || currentSuggestingPrompt.promptId)) || resolverPromptId(categoria);

  if (yaFueReclamadaGlobalmente(promptTitulo || promptId, cleanWord)) {
    $("sug-word").disabled = true;
    $("btn-submit-sug").disabled = true;
    const statusEl = $("sug-status");
    statusEl.textContent = "// TÉRMINO YA RECLAMADO ANTERIORMENTE";
    statusEl.classList.remove("hidden");
    if (currentClaimButton) {
      currentClaimButton.textContent = "[ ✓ Reclamada ]";
      currentClaimButton.disabled = true;
      currentClaimButton.classList.add("claimed");
      currentClaimButton.onclick = null;
    }
    clearTimeout(suggestionCloseTimer);
    suggestionCloseTimer = setTimeout(() => {
      closeSuggestionModal();
    }, 1500);
    return;
  }

  // Desactivar controles para impedir envíos dobles durante el vuelo del fetch
  $("sug-word").disabled = true;
  $("btn-submit-sug").disabled = true;

  // Transmisión centralizada y exclusiva a través de transmitirReclamacion
  const exito = await transmitirReclamacion(promptId, promptTitulo, cleanWord);

  if (exito) {
    // Respaldo local en localStorage
    const localLog = store.get("suggestions_log", []);
    localLog.push({
      promptId: promptId,
      promptTitle: promptTitulo,
      suggestedWord: cleanWord,
      suggestedTier: "Sugerido por agente",
      ts: new Date().toISOString()
    });
    store.set("suggestions_log", localLog.slice(-100));

    // Actualiza el botón en el DOM a [ ✓ Reclamada ] únicamente cuando transmitirReclamacion devuelva true
    if (currentClaimButton) {
      currentClaimButton.textContent = "[ ✓ Reclamada ]";
      currentClaimButton.disabled = true;
      currentClaimButton.classList.add("claimed");
      currentClaimButton.onclick = null;
    }

    markWordAsClaimedInDailyState(cleanWord, currentClaimRoundIdx, currentClaimDay, currentSuggestingPrompt);

    const statusEl = $("sug-status");
    statusEl.textContent = "// REPORTE TRANSMITIDO CON ÉXITO";
    statusEl.classList.remove("hidden");
    sound.playTone(760, "triangle", 0.08, 0.12);

    clearTimeout(suggestionCloseTimer);
    suggestionCloseTimer = setTimeout(() => {
      closeSuggestionModal();
    }, 1500);
  } else {
    // Si la transmisión falla, reactivar controles y notificar al agente
    $("sug-word").disabled = false;
    $("btn-submit-sug").disabled = false;
    const statusEl = $("sug-status");
    statusEl.textContent = "// ERROR EN LA TRANSMISIÓN. REINTENTAR.";
    statusEl.classList.remove("hidden");
  }
}

/* ---------- Menú Principal ---------- */
function refreshMenu() {
  const d = store.get("daily", null);
  const day = dayNumber();
  const isMixto = esDiaArchivoMixto(day);
  const prefixLabel = isMixto ? `[ ARCHIVO MIXTO // DÍA ${day} ]` : `Expediente #${day}`;
  $("daily-status").textContent = d && d.day === day
    ? (d.done
      ? `${prefixLabel} completado ✔ — ver informe`
      : `${isMixto ? prefixLabel : "Interrogatorio"} en curso (${d.results.length}/${ROUNDS})`)
    : `${prefixLabel} — listo para evaluación`;

  updateAchievementsStatus();
}

function startDaily() {
  const day = dayNumber();
  const prompts = dailyPrompts(day);
  const saved = store.get("daily", null);
  const extra = { day, label: obtenerEtiquetaDia(day) };

  if (saved && saved.day === day) {
    intentosNoReconocidosPorRonda = Array.isArray(saved.unrecognizedByRound)
      ? prompts.map((_, idx) => Array.isArray(saved.unrecognizedByRound[idx]) ? saved.unrecognizedByRound[idx].slice() : [])
      : prompts.map((_, idx) => (saved.results[idx] && Array.isArray(saved.results[idx].unrecognizedAttempts)) ? saved.results[idx].unrecognizedAttempts.slice() : []);

    const usedCanonSet = new Set();
    if (Array.isArray(saved.results)) {
      saved.results.forEach((r) => {
        if (r && r.answer && r.tier !== "fail" && (r.points > 0 || r.puntosObtenidos > 0)) {
          const canon = obtenerFormaCanonica(r.answer);
          if (canon) usedCanonSet.add(canon);
        }
      });
    }

    rondaLimpia = true;
    game = {
      mode: "daily",
      prompts,
      results: saved.results,
      usedCanonicalAnswers: usedCanonSet,
      idx: saved.idx,
      started: false,
      answered: false,
      wildcardUsed: Boolean(saved.wildcardUsed),
      wildcardActive: false,
      wildcardBurnedThisRound: false,
      ...extra
    };
    if (saved.done) {
      if (restoreDailyStateAndRender(day)) return;
      return renderFinal();
    }
    if (saved.started) {
      const prevUnrec = (intentosNoReconocidosPorRonda[game.idx] || []).slice();
      game.results.push({
        tier: "fail",
        answer: "",
        points: 0,
        speedBonus: false,
        meters: 0,
        wildcardDoubled: false,
        unrecognizedAttempts: prevUnrec
      });
      game.idx++;
      saveDaily();
      if (game.idx >= prompts.length) return renderFinal();
    }
    showScreen("game");
    $("mode-label").textContent = extra.label;
    return startRound();
  }
  startGame("daily", prompts, extra);
}


/* ---------- Sistema de Desbloqueo por Easter Egg (Estricto en Envío en Vivo) ---------- */
function checkEasterEggUnlock(prompt, word) {
  if (!prompt || !word) return false;
  // Aislamiento: estrictamente prohibido evaluar en modo visor o solo lectura
  if (!game || game._readOnly || game._isHistoricViewer) return false;

  const clean = normalize(word);
  const cleanRaw = normalizeInput(word);
  const lowerWord = word.toLowerCase().trim();

  let isMatch = false;

  // 1. Metadatos directos del prompt
  if (prompt.easterEgg) {
    const eeNorm = normalize(prompt.easterEgg);
    if (clean === eeNorm || cleanRaw === eeNorm || lowerWord === prompt.easterEgg.toLowerCase().trim()) {
      isMatch = true;
    }
  }

  // 2. Metadatos de la misión del día
  if (!isMatch && game && game.day) {
    const mission = obtenerMisionManual(game.day);
    if (mission && mission.easterEgg && mission.easterEgg.promptId === prompt.id) {
      const eeNorm = normalize(mission.easterEgg.word);
      if (clean === eeNorm || cleanRaw === eeNorm || lowerWord === mission.easterEgg.word.toLowerCase().trim()) {
        isMatch = true;
      }
    }
  }

  if (isMatch) {
    const currentDayId = (game && (game.diaId || (game.day ? ("dia" + game.day) : null))) || ("dia" + dayNumber());

    let diasDescubiertos = [];
    try {
      const rawEE = localStorage.getItem("spyle_easter_eggs_descubiertos");
      if (rawEE) diasDescubiertos = JSON.parse(rawEE);
    } catch {}
    if (!Array.isArray(diasDescubiertos)) diasDescubiertos = [];

    // Si ya se había descubierto en esta partida o día, NO incrementar veces ni volver a disparar alerta
    if (diasDescubiertos.includes(currentDayId)) {
      return true;
    }

    // Solo se incrementa el contador veces y muestra la alerta si es la primera vez que se descubre en sesión real de juego
    diasDescubiertos.push(currentDayId);
    try {
      localStorage.setItem("spyle_easter_eggs_descubiertos", JSON.stringify(diasDescubiertos));
    } catch {}

    triggerEasterEggUnlock(diasDescubiertos);
    return true;
  }
  return false;
}

function triggerEasterEggUnlock(diasDescubiertos = null) {
  localStorage.setItem("spyle_archivo_desbloqueado", "true");

  // Desbloqueo / revalidación en vivo de OP-10
  unlockAchievement("logro_criptografo");

  // Sincronizar contador de veces estrictamente con los días únicos descubiertos
  if (Array.isArray(diasDescubiertos) && diasDescubiertos.length > 0) {
    const achs = getAchievements();
    const op10 = achs["logro_criptografo"];
    if (op10) {
      op10.veces = diasDescubiertos.length;
      op10.diasDescubiertos = diasDescubiertos;
      saveAchievements(achs);
    }
  }

  updateCalendarVisibility();

  const modal = $("modal-easter-egg");
  if (!modal) return;
  modal.classList.remove("hidden", "closing");

  // Alarma acústica táctica
  sound.playTone(340, "sawtooth", 0.12, 0.2);
  setTimeout(() => sound.playTone(520, "sawtooth", 0.12, 0.2), 140);
  setTimeout(() => sound.playTone(880, "sawtooth", 0.15, 0.22), 280);
  setTimeout(() => sound.playTone(1320, "triangle", 0.25, 0.25), 440);
}

function closeEasterEggModal() {
  const modal = $("modal-easter-egg");
  if (!modal || modal.classList.contains("hidden")) return;
  modal.classList.add("closing");
  setTimeout(() => {
    modal.classList.remove("closing");
    modal.classList.add("hidden");
  }, 220);
}

function isHistoricalUnlocked() {
  try {
    if (localStorage.getItem("spyle_archivo_desbloqueado") === "true" ||
        localStorage.getItem("archivo_calendario_desbloqueado") === "true") {
      return true;
    }
    const achs = typeof getAchievements === "function" ? getAchievements() : {};
    return Boolean(achs["logro_criptografo"] && achs["logro_criptografo"].unlocked);
  } catch {
    return false;
  }
}

function updateCalendarVisibility() {
  const isUnlocked = isHistoricalUnlocked();
  const headerBtn = $("btn-header-calendar");
  const menuBtn = $("btn-archivo-historico") || $("btn-calendar");

  if (headerBtn) {
    headerBtn.style.display = isUnlocked ? "inline-flex" : "none";
  }
  if (menuBtn) {
    menuBtn.style.display = isUnlocked ? "flex" : "none";
  }
}

/* ---------- Terminal y Cuadrícula del Calendario Histórico ---------- */
function renderCalendar() {
  const grid = $("calendar-grid");
  if (!grid) return;
  grid.innerHTML = "";

  const today = dayNumber();
  const maxConfiguredDay = (typeof DAILY_MISSIONS !== "undefined")
    ? Math.max(
        ...Object.keys(DAILY_MISSIONS)
          .map((k) => {
            const m = String(k).match(/^(?:dia_?)?(\d+)$/i);
            return m ? Number(m[1]) : NaN;
          })
          .filter((n) => !isNaN(n) && n > 0),
        30
      )
    : 30;
  const totalDays = Math.max(today, maxConfiguredDay);
  const history = store.get("daily_history", {}) || {};
  const currentDaily = store.get("daily", null);

  // Sincronizar daily actual si ya está terminado
  if (currentDaily && currentDaily.day && currentDaily.done && !history[currentDaily.day]) {
    const pts = (currentDaily.results || []).reduce((acc, r) => acc + (roundPoints ? roundPoints(r) : (r.points || 0)), 0);
    const emojis = (currentDaily.results || []).map((r) => TIERS[r.tier]?.emoji || "⬛").join("");
    history[currentDaily.day] = {
      day: currentDaily.day,
      score: pts,
      emojis: emojis,
      done: true,
      timestamp: Date.now()
    };
    store.set("daily_history", history);
  }

  let completedCount = 0;

  for (let d = 1; d <= totalDays; d++) {
    const hist = history[d];
    const isSavedDone = Boolean(hist && hist.done);
    const persistentState = typeof getDailyState === "function" ? getDailyState(d) : null;
    const isCompleted = isSavedDone || Boolean(persistentState && persistentState.completado);

    if (isCompleted) completedCount++;

    const isFuture = d > today;
    const isPastUnplayed = !isCompleted && !isFuture;
    const isPastIncomplete = isPastUnplayed && d !== today && !diaEsCompleto(d);

    const card = document.createElement("div");
    let statusClass = "status-completed";
    if (isFuture) statusClass = "status-future";
    else if (isPastIncomplete) statusClass = "status-pending status-calibrating";
    else if (isPastUnplayed) statusClass = "status-pending";

    card.className = `calendar-day-card card-dia ${statusClass}${d === today ? " current-day" : ""}`;

    const header = document.createElement("div");
    header.className = "cal-day-header";

    const num = document.createElement("span");
    num.className = "cal-day-num";
    num.textContent = `DÍA #${d < 10 ? "0" + d : d}${d === today ? " [HOY]" : ""}`;

    const dtSpan = document.createElement("span");
    dtSpan.className = "cal-day-date";
    dtSpan.textContent = dateForDay(d);

    header.append(num, dtSpan);

    const mission = obtenerMisionDelDia(d);
    const titleDiv = document.createElement("div");
    titleDiv.className = "cal-day-title";
    titleDiv.textContent = mission ? mission.nombre : `[ ARCHIVO MIXTO // DÍA ${d} ]`;

    const statusRow = document.createElement("div");
    statusRow.className = "cal-day-status-row";

    const badge = document.createElement("span");
    const scoreSpan = document.createElement("span");
    scoreSpan.className = "cal-day-score";

    if (isCompleted) {
      badge.className = "cal-badge completed";
      badge.textContent = "[ COMPLETADO ]";
      const displayScore = (persistentState && typeof persistentState.puntosTotalesDia === "number" && persistentState.puntosTotalesDia > 0)
        ? persistentState.puntosTotalesDia
        : ((hist && hist.score) || 0);
      scoreSpan.textContent = `${displayScore} pts`;
    } else if (isPastIncomplete) {
      badge.className = "cal-badge unplayed";
      badge.textContent = "[ EN CALIBRACIÓN // ARCHIVO INCOMPLETO ]";
      scoreSpan.textContent = "—";
    } else if (isPastUnplayed) {
      badge.className = "cal-badge unplayed";
      badge.textContent = "[ NO REGISTRADO ]";
      scoreSpan.textContent = "—";
    } else {
      badge.className = "cal-badge future";
      badge.textContent = "🔒 [ ACCESO RESTRINGIDO // EN RESERVA ]";
      scoreSpan.textContent = "—";
    }

    statusRow.append(badge, scoreSpan);

    const emojisDiv = document.createElement("div");
    emojisDiv.className = "cal-day-emojis";
    if (isCompleted) {
      if (persistentState && Array.isArray(persistentState.rondas) && persistentState.rondas.length > 0) {
        emojisDiv.innerHTML = persistentState.rondas.map((r) => {
          const icon = obtenerIconoRonda(r);
          const isGold = icon === "🔑" || icon === "🎖️";
          return `<span class="round-emoji${isGold ? " gold-emoji" : ""}">${icon}</span>`;
        }).join("");
      } else if (hist && hist.emojis) {
        emojisDiv.innerHTML = Array.from(hist.emojis).map((icon) => {
          const isGold = icon === "🔑" || icon === "🎖️";
          return `<span class="round-emoji${isGold ? " gold-emoji" : ""}">${icon}</span>`;
        }).join("");
      } else {
        emojisDiv.textContent = "—";
      }
    } else if (isPastUnplayed) {
      emojisDiv.textContent = "—";
    } else {
      emojisDiv.textContent = "🔒 // ENCRIPTADO";
    }

    const footer = document.createElement("div");
    footer.className = "cal-day-footer";

    const footInfo = document.createElement("span");
    footInfo.textContent = "7 consultas / 25s";

    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "cal-btn-action";

    if (isCompleted) {
      actionBtn.classList.add("btn-view");
      actionBtn.textContent = "[ VER EXPEDIENTE ]";
      actionBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const exp = getDailyState(d);
        if (exp && exp.completado) {
          renderizarInformeEvaluacion(exp, d);
          return;
        }
        if (typeof restoreDailyStateAndRender === "function" && restoreDailyStateAndRender(d)) {
          return;
        }
        if (hist && hist.done) {
          renderizarInformeEvaluacion({ completado: true, puntosTotales: hist.score || 0, diaId: "dia" + d }, d);
        }
      });
    } else if (isPastIncomplete) {
      actionBtn.classList.add("btn-infiltrate", "btn-locked");
      actionBtn.disabled = true;
      actionBtn.textContent = "[ INFILTRARSE ]";
    } else if (isPastUnplayed) {
      actionBtn.classList.add("btn-infiltrate");
      actionBtn.textContent = "[ INFILTRARSE ]";
      actionBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const dStr = dateForDay(d);
        const labelDia = obtenerEtiquetaDia(d);
        const deployTitle = esDiaArchivoMixto(d)
          ? `ENTRENAMIENTO HISTÓRICO: ${labelDia} (${dStr.toUpperCase()})`
          : `ENTRENAMIENTO HISTÓRICO: DÍA #${d} (${dStr.toUpperCase()})`;
        openDeployModal(deployTitle, () => {
          const prompts = dailyPrompts(d);
          startGame("daily", prompts, { day: d, label: labelDia });
        });
      });
    } else {
      actionBtn.classList.add("btn-locked");
      actionBtn.disabled = true;
      actionBtn.textContent = "🔒 BLOQUEADO";
    }

    footer.append(footInfo, actionBtn);
    card.append(header, titleDiv, statusRow, emojisDiv, footer);
    grid.appendChild(card);
  }

  const summary = $("calendar-summary-text");
  if (summary) {
    summary.textContent = `${completedCount}/${totalDays} expedientes completados`;
  }
}

/* ---------- Eventos e Interacción ---------- */
function requestDailyStart() {
  const day = dayNumber();
  const expediente = getDailyState(day);
  if (expediente && expediente.completado) {
    renderizarInformeEvaluacion(expediente, day);
    return;
  }
  const saved = store.get("daily", null);
  if (saved && saved.day === day && saved.done) {
    if (restoreDailyStateAndRender(day)) return;
    renderFinal();
    return;
  }
  const deploySubtitle = esDiaArchivoMixto(day)
    ? `MODO DIARIO: ${obtenerEtiquetaDia(day)}`
    : "MODO DIARIO: OPERACIÓN ACTIVA";
  openDeployModal(deploySubtitle, () => {
    startDaily();
  });
}

$("btn-daily").addEventListener("click", requestDailyStart);
$("btn-unlimited").addEventListener("click", () => {
  openDeployModal("ENTRENAMIENTO ILIMITADO", () => {
    startGame("unlimited", unlimitedPrompts(), { day: dayNumber(), label: "Simulacro Continuo" });
  }, true);
});
$("btn-packs").addEventListener("click", () => { renderPacks(); showScreen("packs"); });
$("btn-back-packs").addEventListener("click", () => { renderPacks(); showScreen("packs"); });
$("btn-bestiary").addEventListener("click", () => { renderArchives(); showScreen("bestiary"); });
$("btn-view-bestiary").addEventListener("click", () => { renderArchives(); showScreen("bestiary"); });
$("btn-mute").addEventListener("click", () => sound.toggleMute());
$("btn-wildcard").addEventListener("click", toggleWildcard);

$("answer-form").addEventListener("submit", (e) => {
  e.preventDefault();
  submitAnswer(false);
});

// Avance rápido conservando foco del teclado móvil
const btnNext = $("btn-next");
const handleNext = (e) => {
  if (e && e.type === "touchend") e.preventDefault();
  nextStep();
  focusInput();
};
btnNext.addEventListener("click", handleNext);
btnNext.addEventListener("touchend", handleNext, { passive: false });

window.addEventListener("keydown", (e) => {
  const modalEE = $("modal-easter-egg");
  if (modalEE && !modalEE.classList.contains("hidden")) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeEasterEggModal();
    }
    return;
  }

  const modalDeploy = $("modal-deploy");
  if (modalDeploy && !modalDeploy.classList.contains("hidden")) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeDeployModal();
    }
    return;
  }

  const modalAbort = $("modal-abort");
  if (modalAbort && !modalAbort.classList.contains("hidden")) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeAbortModal();
    }
    return;
  }

  const modalRules = $("modal-rules");
  if (modalRules && !modalRules.classList.contains("hidden")) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeRulesModal();
    }
    return;
  }

  const modal = $("modal-suggestion");
  if (modal && !modal.classList.contains("hidden")) {
    if (e.key === "Escape") {
      e.preventDefault();
      closeSuggestionModal();
    }
    return;
  }

  if (e.key === "Enter") {
    const res = $("result");
    if (res && !res.classList.contains("hidden") && performance.now() - roundEndedAt > 300) {
      e.preventDefault();
      handleNext();
    }
  }
});

$("btn-copy").addEventListener("click", copyResult);
document.querySelectorAll("[data-goto]").forEach((b) => {
  b.addEventListener("click", () => {
    clearInterval(timerId);
    clearRejectFeedback();
    clearLiveAttempts();
    showScreen(b.dataset.goto);
  });
});

// Botón de Retorno al Cuartel General y Modal de Aborto
const stampFrameBtn = $("stamp-frame");
if (stampFrameBtn) stampFrameBtn.addEventListener("click", handleHomeClick);

// Botón de interrogación [ ? ] (Directiva de Operaciones // Briefing)
const btnHelp = $("btn-help");
if (btnHelp) btnHelp.addEventListener("click", openRulesModal);

const btnCloseAbort = $("btn-close-abort");
if (btnCloseAbort) btnCloseAbort.addEventListener("click", closeAbortModal);

const btnCancelAbort = $("btn-cancel-abort");
if (btnCancelAbort) btnCancelAbort.addEventListener("click", closeAbortModal);

const btnConfirmAbort = $("btn-confirm-abort");
if (btnConfirmAbort) btnConfirmAbort.addEventListener("click", abortMissionAndReturnHome);

const modalAbortEl = $("modal-abort");
if (modalAbortEl) {
  modalAbortEl.addEventListener("click", (e) => {
    if (e.target === modalAbortEl) closeAbortModal();
  });
}

// Modal de Protocolo de Despliegue Operativo
const btnCloseDeploy = $("btn-close-deploy");
if (btnCloseDeploy) btnCloseDeploy.addEventListener("click", () => {
  sound.playTone(280, "sine", 0.08, 0.1);
  closeDeployModal();
});

const btnAbortDeploy = $("btn-abort-deploy");
if (btnAbortDeploy) btnAbortDeploy.addEventListener("click", () => {
  sound.playTone(280, "sine", 0.08, 0.1);
  closeDeployModal();
});

const btnConfirmDeploy = $("btn-confirm-deploy");
if (btnConfirmDeploy) btnConfirmDeploy.addEventListener("click", () => {
  const action = pendingDeployAction;
  closeDeployModal();
  sound.playTone(620, "triangle", 0.1, 0.16);
  if (typeof action === "function") {
    action();
  }
});

const modalDeployEl = $("modal-deploy");
if (modalDeployEl) {
  modalDeployEl.addEventListener("click", (e) => {
    if (e.target === modalDeployEl) {
      sound.playTone(280, "sine", 0.08, 0.1);
      closeDeployModal();
    }
  });
}

// Modal del Manual de Reglas / Briefing
const btnCloseRules = $("btn-close-rules");
if (btnCloseRules) btnCloseRules.addEventListener("click", closeRulesModal);
const btnAckRules = $("btn-ack-rules");
if (btnAckRules) btnAckRules.addEventListener("click", closeRulesModal);
const modalRulesEl = $("modal-rules");
if (modalRulesEl) {
  modalRulesEl.addEventListener("click", (e) => {
    if (e.target === modalRulesEl) closeRulesModal();
  });
}

// Modal táctico de transmisión de inteligencia de campo
$("btn-close-modal").addEventListener("click", closeSuggestionModal);
$("modal-suggestion").addEventListener("click", (e) => {
  if (e.target === $("modal-suggestion")) closeSuggestionModal();
});
$("suggestion-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!currentSuggestingPrompt) return;
  transmitirSugerencia(currentSuggestingPrompt.texto, $("sug-word").value);
});

/* ---------- Auditor de Densidad Oculto (EXCLUSIVO DESARROLLADOR) ---------- */
const DEV_TIERS = [10, 25, 45, 65, 85, 100];

let auditFilterState = {
  sort: "dia-asc",
  density: "todas",
  theme: "todas"
};

function auditPrompts() {
  return PROMPTS.map((p) => {
    const values = Object.values(p.answers || {});
    const byTier = {};
    DEV_TIERS.forEach((t) => { byTier[t] = values.filter((v) => v === t).length; });
    const total = Object.keys(p.answers || {}).length;
    const light = total >= MIN_PALABRAS_CATEGORIA ? "🟢" : total >= 130 ? "🟡" : total >= 50 ? "🔴" : "⚪";
    return {
      id: p.id,
      dailyId: p.dailyId || "",
      title: p.texto,
      titulo: p.texto,
      total,
      byTier,
      light,
      answers: p.answers || {}
    };
  });
}

function filtrarYOrdenarAuditor() {
  const bancoCategorias = auditPrompts();
  const totalExpedientes = bancoCategorias.length;

  const sortSelect = $("audit-sort");
  const densitySelect = $("audit-density");
  const themeSelect = $("audit-theme");

  if (sortSelect) auditFilterState.sort = sortSelect.value;
  if (densitySelect) auditFilterState.density = densitySelect.value;
  if (themeSelect) auditFilterState.theme = themeSelect.value;

  let categoriasFiltradas = [...bancoCategorias];

  // 1. Filtrar por rango de palabras (densidad)
  if (auditFilterState.density === "completas") {
    categoriasFiltradas = categoriasFiltradas.filter((c) => Object.keys(c.answers || {}).length >= MIN_PALABRAS_CATEGORIA);
  } else if (auditFilterState.density === "medias") {
    categoriasFiltradas = categoriasFiltradas.filter((c) => {
      const l = Object.keys(c.answers || {}).length;
      return l >= 130 && l < MIN_PALABRAS_CATEGORIA;
    });
  } else if (auditFilterState.density === "bajas") {
    categoriasFiltradas = categoriasFiltradas.filter((c) => {
      const l = Object.keys(c.answers || {}).length;
      return l >= 50 && l < 130;
    });
  } else if (auditFilterState.density === "vacias") {
    categoriasFiltradas = categoriasFiltradas.filter((c) => Object.keys(c.answers || {}).length < 50);
  }

  // 2. Filtrar por temática / dossier
  if (auditFilterState.theme !== "todas") {
    categoriasFiltradas = categoriasFiltradas.filter((c) => c.id.startsWith(auditFilterState.theme));
  }

  // 3. Ordenar
  categoriasFiltradas.sort((a, b) => {
    const lenA = Object.keys(a.answers || {}).length;
    const lenB = Object.keys(b.answers || {}).length;
    const diaA = parseInt((a.dailyId || "dia999").replace(/\D/g, "")) || 999;
    const diaB = parseInt((b.dailyId || "dia999").replace(/\D/g, "")) || 999;

    if (auditFilterState.sort === "dia-asc") return diaA - diaB || a.id.localeCompare(b.id, "es", { numeric: true });
    if (auditFilterState.sort === "dia-desc") return diaB - diaA || b.id.localeCompare(a.id, "es", { numeric: true });
    if (auditFilterState.sort === "palabras-desc") return lenB - lenA || a.id.localeCompare(b.id, "es", { numeric: true });
    if (auditFilterState.sort === "palabras-asc") return lenA - lenB || a.id.localeCompare(b.id, "es", { numeric: true });
    if (auditFilterState.sort === "alfa-asc") return (a.title || a.titulo || "").localeCompare(b.title || b.titulo || "", "es");
    if (auditFilterState.sort === "alfa-desc") return (b.title || b.titulo || "").localeCompare(a.title || a.titulo || "", "es");
    if (auditFilterState.sort === "tematica") return a.id.localeCompare(b.id, "es", { numeric: true });
    return 0;
  });

  // Actualizar indicador numérico de resultados visibles
  const counterEl = $("dev-audit-counter");
  if (counterEl) {
    counterEl.textContent = `Mostrando: ${categoriasFiltradas.length}/${totalExpedientes} expedientes`;
  }

  // Renderizar filas en el body
  const body = $("dev-audit-body");
  if (!body) return;
  body.innerHTML = "";

  if (categoriasFiltradas.length === 0) {
    const emptyRow = document.createElement("div");
    emptyRow.style.padding = "24px 10px";
    emptyRow.style.textAlign = "center";
    emptyRow.style.color = "var(--fg-muted)";
    emptyRow.style.fontSize = "0.72rem";
    emptyRow.textContent = "// NO SE ENCONTRARON EXPEDIENTES CON ESTOS CRITERIOS DE BÚSQUEDA";
    body.appendChild(emptyRow);
    return;
  }

  categoriasFiltradas.forEach((a) => {
    const row = document.createElement("div");
    row.className = "dev-row";

    const head = document.createElement("div");
    head.className = "dev-row-head";
    const dailyTag = a.dailyId ? ` · [${a.dailyId}]` : "";
    head.textContent = `${a.light} [${a.id}]${dailyTag} — ${a.title}`;

    const stats = document.createElement("div");
    stats.className = "dev-row-stats";
    stats.textContent = `[${a.id}] · Total: ${a.total} | ` + DEV_TIERS.map((t) => `${t}: ${a.byTier[t]}`).join(" · ");

    row.append(head, stats);
    body.appendChild(row);
  });
}

function obtenerMaxDiaConfigurado() {
  if (typeof DAILY_MISSIONS === "undefined" || !DAILY_MISSIONS) return 1;
  const promptById = new Map(
    (typeof PROMPTS !== "undefined" && Array.isArray(PROMPTS) ? PROMPTS : []).map((p) => [p.id, p])
  );
  const diasCompletosSet = new Set();
  const todosDiasNumericos = [];

  for (const [key, mission] of Object.entries(DAILY_MISSIONS)) {
    const match = String(key).match(/^(?:dia_?)?(\d+)$/i);
    const keyNum = match ? Number(match[1]) : NaN;
    const diaNum = (mission && typeof mission.dia === "number" && mission.dia > 0)
      ? Math.floor(mission.dia)
      : (Number.isFinite(keyNum) && keyNum > 0 ? Math.floor(keyNum) : NaN);

    if (!Number.isFinite(diaNum) || diaNum <= 0) continue;
    todosDiasNumericos.push(diaNum);

    if (mission && Array.isArray(mission.prompts) && mission.prompts.length >= ROUNDS) {
      const sonCompletas = mission.prompts.slice(0, ROUNDS).every((pid) => {
        const pObj = promptById.get(pid);
        return pObj && esCategoriaCompleta(pObj);
      });
      if (sonCompletas) {
        diasCompletosSet.add(diaNum);
      }
    }
  }

  if (diasCompletosSet.size > 0) return Math.max(...diasCompletosSet);
  if (todosDiasNumericos.length > 0) return Math.max(...todosDiasNumericos);
  return 1;
}

function actualizarEtiquetasAuditor(totalExpedientes = null) {
  const total = typeof totalExpedientes === "number"
    ? totalExpedientes
    : (typeof PROMPTS !== "undefined"
      ? (Array.isArray(PROMPTS) ? PROMPTS.length : Object.keys(PROMPTS).length)
      : 0);

  const densitySelect = $("audit-density");
  if (densitySelect) {
    const optTodas = densitySelect.querySelector('option[value="todas"]');
    if (optTodas) optTodas.textContent = `Todas (${total})`;
  }

  const maxDia = obtenerMaxDiaConfigurado();
  const maxDiaFmt = String(maxDia).padStart(2, "0");
  const sortSelect = $("audit-sort");
  if (sortSelect) {
    const optAsc = sortSelect.querySelector('option[value="dia-asc"]');
    const optDesc = sortSelect.querySelector('option[value="dia-desc"]');
    if (optAsc) optAsc.textContent = `Día (01 ➔ ${maxDiaFmt})`;
    if (optDesc) optDesc.textContent = `Día (${maxDiaFmt} ➔ 01)`;
  }
}

function initAuditControls() {
  actualizarEtiquetasAuditor();

  const sortSelect = $("audit-sort");
  const densitySelect = $("audit-density");
  const themeSelect = $("audit-theme");

  if (sortSelect && !sortSelect._hasAuditListener) {
    sortSelect._hasAuditListener = true;
    sortSelect.value = auditFilterState.sort;
    sortSelect.addEventListener("change", () => filtrarYOrdenarAuditor());
  }
  if (densitySelect && !densitySelect._hasAuditListener) {
    densitySelect._hasAuditListener = true;
    densitySelect.value = auditFilterState.density;
    densitySelect.addEventListener("change", () => filtrarYOrdenarAuditor());
  }
  if (themeSelect && !themeSelect._hasAuditListener) {
    themeSelect._hasAuditListener = true;
    themeSelect.value = auditFilterState.theme;
    themeSelect.addEventListener("change", () => filtrarYOrdenarAuditor());
  }
}

function logAuditToConsole() {
  const table = {};
  const categoriasOrdenadas = [...auditPrompts()].sort((a, b) =>
    a.id.localeCompare(b.id, 'es', { numeric: true, sensitivity: 'base' })
  );
  categoriasOrdenadas.forEach((a) => {
    table[a.id] = { titulo: a.titulo, total: a.total, ...a.byTier, estado: a.light };
  });
  console.table(table);
}

function renderDevAudit() {
  initAuditControls();

  const bancoCategorias = auditPrompts();
  const totalExpedientes = bancoCategorias.length;
  actualizarEtiquetasAuditor(totalExpedientes);
  const diasCompletos = Math.floor(totalExpedientes / ROUNDS);
  const count = (l) => bancoCategorias.filter((a) => a.light === l).length;

  $("dev-audit-summary").innerHTML = `<div style="font-weight:700;letter-spacing:0.04em;color:var(--gold-elite, #e5a93c);margin-bottom:3px;">RESERVA OPERATIVA: ${diasCompletos} DÍAS COMPLETOS (${totalExpedientes} EXPEDIENTES TOTALES)</div><div>${totalExpedientes} categorías · 🟢 ${count("🟢")} · 🟡 ${count("🟡")} · 🔴 ${count("🔴")} · ⚪ ${count("⚪")}</div>`;

  filtrarYOrdenarAuditor();
}

function toggleDevAudit(force = null) {
  const panel = $("dev-audit-panel");
  if (!panel) return;
  const open = force !== null ? force : panel.classList.contains("hidden");
  if (open) {
    renderDevAudit();
    panel.classList.remove("hidden");
  } else {
    panel.classList.add("hidden");
  }
}

window.addEventListener("keydown", (e) => {
  if (e.altKey && !e.ctrlKey && !e.metaKey && e.key && e.key.toLowerCase() === "d") {
    e.preventDefault();
    toggleDevAudit();
  } else if (e.key === "Escape" && !$("dev-audit-panel").classList.contains("hidden")) {
    toggleDevAudit(false);
  }
});
$("btn-close-dev-audit").addEventListener("click", () => toggleDevAudit(false));

if (new URLSearchParams(window.location.search).get("dev") === "1") {
  toggleDevAudit(true);
}
logAuditToConsole();

/* ---------- Inicialización ---------- */
initAmbientDust();
sound.updateButton();
setJudgeSeal("idle");
refreshMenu();
updateTelemetry(0, 0);
actualizarEtiquetasAuditor();

// Navegación al Calendario Histórico
const btnArchivoHistorico = $("btn-archivo-historico") || $("btn-calendar");
if (btnArchivoHistorico) {
  btnArchivoHistorico.addEventListener("click", () => {
    renderCalendar();
    showScreen("calendar");
  });
}

const btnHeaderCalendar = $("btn-header-calendar");
if (btnHeaderCalendar) {
  btnHeaderCalendar.addEventListener("click", () => {
    renderCalendar();
    showScreen("calendar");
  });
}

// Modal de Desbloqueo Easter Egg
const btnAckEasterEgg = $("btn-ack-easter-egg");
if (btnAckEasterEgg) {
  btnAckEasterEgg.addEventListener("click", closeEasterEggModal);
}

const modalEasterEggEl = $("modal-easter-egg");
if (modalEasterEggEl) {
  modalEasterEggEl.addEventListener("click", (e) => {
    if (e.target === modalEasterEggEl) closeEasterEggModal();
  });
}

updateCalendarVisibility();
// Si el archivo histórico ya estaba desbloqueado previamente, sincronizar silenciosamente sin disparar toasts ni incrementar veces
if (localStorage.getItem("spyle_archivo_desbloqueado") === "true") {
  const achs = getAchievements();
  if (!achs["logro_criptografo"] || !achs["logro_criptografo"].unlocked) {
    achs["logro_criptografo"] = {
      id: "CONDECORACIÓN // OP-10",
      unlocked: true,
      desbloqueado: true,
      veces: 1,
      historialFechas: [new Date().toISOString().slice(0, 10)],
      unlockedAt: new Date().toISOString()
    };
    saveAchievements(achs);
  }
}
// Sincronizar estadísticas iniciales y marcador persistente con historial previo
(function syncInitialPlayerStats() {
  const history = store.get("daily_history", {});
  const stats = store.get("player_stats", { completedMissions: 0, totalHistoricalPoints: 0 });
  let historyCount = 0;
  let historyPts = 0;
  Object.values(history).forEach((h) => {
    if (h && h.done) {
      historyCount++;
      historyPts += (h.score || 0);
    }
  });

  let currentSavedPoints = getPuntosHistoricosTotales();
  if (currentSavedPoints === 0 && historyPts > 0) {
    currentSavedPoints = historyPts;
    try {
      localStorage.setItem("spyle_puntos_totales", currentSavedPoints.toString());
    } catch { /* noop */ }
  }

  if (historyCount > stats.completedMissions) {
    stats.completedMissions = historyCount;
  }
  stats.totalHistoricalPoints = Math.max(stats.totalHistoricalPoints || 0, currentSavedPoints);
  store.set("player_stats", stats);

  actualizarMarcadorPuntosTotales(currentSavedPoints, false);

  if (stats.completedMissions >= 5 && currentSavedPoints >= 2000) {
    if (!isAchievementUnlocked("logro_veterano_red")) {
      const achs = getAchievements();
      achs["logro_veterano_red"] = {
        id: "CONDECORACIÓN // OP-09",
        unlocked: true,
        desbloqueado: true,
        veces: 1,
        historialFechas: [new Date().toISOString().slice(0, 10)],
        unlockedAt: new Date().toISOString()
      };
      saveAchievements(achs);
    }
  }
})();
/* ==========================================================================
   RECONSTRUCCIÓN DEL EXPEDIENTE REAL DEL DÍA 4 (7 RONDAS AUTÉNTICAS)
   ========================================================================== */
(function asegurarExpedienteRealDia4() {
  const canonicalKey = "spyle_expediente_dia4";
  const legacyKey = "spyle_daily_state_dia4";

  let exp = null;
  try {
    const raw = localStorage.getItem(canonicalKey) || localStorage.getItem(legacyKey);
    if (raw) exp = JSON.parse(raw);
  } catch {}

  const necesitaInyeccion = !exp ||
    !Array.isArray(exp.rondas) ||
    exp.rondas.length < 7 ||
    exp.rondas.some((r) => r && r.respuestaDada === "(Registro consolidado)") ||
    (exp.puntosTotalesDia === 151 && (!exp.rondas[0] || !exp.rondas[0].respuestaDada));

  if (necesitaInyeccion) {
    const realDia4 = {
      diaId: "dia4",
      fecha: "2026-11-10",
      completado: true,
      puntosTotales: 151,
      puntosTotalesDia: 151,
      rondas: [
        {
          promptId: "gen-027",
          dailyId: "dia4-01",
          promptTitle: "País o territorio soberano que tenga un sol en su bandera",
          respuestaDada: "malaui",
          puntosObtenidos: 54,
          puntosBase: 45,
          bonusVelocidad: true,
          esEasterEgg: false,
          referenciaDurmiente: "nepal",
          intentosNoReconocidos: [],
          intentosFallidos: [],
          reclamaciones: []
        },
        {
          promptId: "gen-028",
          dailyId: "dia4-02",
          promptTitle: "Palabra que contenga la letra «X» y empiece por vocal",
          respuestaDada: "excelso",
          puntosObtenidos: 25,
          puntosBase: 25,
          bonusVelocidad: false,
          esEasterEgg: false,
          referenciaDurmiente: "exuvia",
          intentosNoReconocidos: [],
          intentosFallidos: [],
          reclamaciones: []
        },
        {
          promptId: "gen-022",
          dailyId: "dia4-03",
          promptTitle: "Videojuego o saga de temática zombi o supervivencia",
          respuestaDada: "dying light",
          puntosObtenidos: 10,
          puntosBase: 10,
          bonusVelocidad: false,
          esEasterEgg: false,
          referenciaDurmiente: "project zomboid",
          intentosNoReconocidos: [],
          intentosFallidos: [],
          reclamaciones: []
        },
        {
          promptId: "gen-023",
          dailyId: "dia4-04",
          promptTitle: "Plato o receta tradicional de cuchara de la gastronomía española",
          respuestaDada: "puchero",
          puntosObtenidos: 12,
          puntosBase: 10,
          bonusVelocidad: true,
          esEasterEgg: false,
          referenciaDurmiente: "morteruelo",
          intentosNoReconocidos: [],
          intentosFallidos: [],
          reclamaciones: []
        },
        {
          promptId: "gen-024",
          dailyId: "dia4-05",
          promptTitle: "Raza de perro reconocida oficialmente",
          respuestaDada: "",
          puntosObtenidos: 0,
          puntosBase: 0,
          bonusVelocidad: false,
          esEasterEgg: false,
          referenciaDurmiente: "alano español",
          intentosNoReconocidos: ["miton", "mongol", "exegesis"],
          intentosFallidos: ["miton", "mongol", "exegesis"],
          reclamaciones: [
            { palabra: "miton", reclamada: false },
            { palabra: "mongol", reclamada: false },
            { palabra: "exegesis", reclamada: false }
          ]
        },
        {
          promptId: "gen-025",
          dailyId: "dia4-06",
          promptTitle: "Prenda de ropa o calzado de invierno",
          respuestaDada: "botas",
          puntosObtenidos: 25,
          puntosBase: 25,
          bonusVelocidad: false,
          esEasterEgg: false,
          referenciaDurmiente: "pasamontañas",
          intentosNoReconocidos: [],
          intentosFallidos: [],
          reclamaciones: []
        },
        {
          promptId: "gen-026",
          dailyId: "dia4-07",
          promptTitle: "Elemento químico de la tabla periódica con símbolo de una o dos letras",
          respuestaDada: "wolframio",
          puntosObtenidos: 25,
          puntosBase: 25,
          bonusVelocidad: false,
          esEasterEgg: false,
          referenciaDurmiente: "oganeson",
          intentosNoReconocidos: [],
          intentosFallidos: [],
          reclamaciones: []
        }
      ]
    };

    try {
      localStorage.setItem(canonicalKey, JSON.stringify(realDia4));
      localStorage.setItem(legacyKey, JSON.stringify(realDia4));
      const hist = store.get("daily_history", {}) || {};
      hist[4] = {
        day: 4,
        score: 151,
        emojis: realDia4.rondas.map(obtenerIconoRonda).join(""),
        done: true,
        timestamp: Date.now()
      };
      store.set("daily_history", hist);
    } catch (e) {
      console.warn("Error inyectando expediente real Día 4:", e);
    }
  }
})();

sanearLogroOP06();
sanearLogroOP10();
sanearReclamacionesBloqueadas();
sincronizarReclamacionesDesdeExpedientes();
auditarLogrosRetroactivos();
updateAchievementsStatus();
checkFirstVisitBriefing();

// Restaurar automáticamente el Interrogatorio Diario si el día de hoy ya está finalizado
(function checkInitialDailyRestoration() {
  const today = dayNumber();
  const expediente = getDailyState(today);
  const savedDaily = store.get("daily", null);
  if (expediente && expediente.completado) {
    renderizarInformeEvaluacion(expediente, today);
  } else if (savedDaily && savedDaily.day === today && savedDaily.done) {
    restoreDailyStateAndRender(today);
  }
})();

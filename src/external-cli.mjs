// Lo que ve y decide el usuario al instalar skills externas (tk new, wizard, tk skills add):
// el plan antes de ejecutar nada, el valor de --install, la ejecución con informe y el inventario.
// No lanza procesos por su cuenta: todo pasa por runApproved (src/external.mjs), que reconstruye los
// argumentos desde el catálogo aprobado y exige consentimiento.
import { existsSync, lstatSync, readFileSync, chmodSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { CONSENTS, consentAllows, runApproved, summarizeResults, exitCodeFor, knownAgents } from "./external.mjs";
import { SKILLS_VERSION } from "./external-stage.mjs";
import { inspectLinks } from "./links.mjs";
import { readLockFile, writeLockAtomic, writeAtomicExclusive, installedLockEntry, updateExternalPending, pendingInstallLine, resolveInside } from "./project.mjs";

const AGENT_NAMES = { "claude-code": "Claude Code", codex: "Codex", "hermes-agent": "Hermes" };

// memory/pending.md lo lee el agente: ahí solo entran un código y un mensaje PROPIO de tk, nunca texto que viene del
// instalador, del contenido recibido o del lock (salida de error, nombres de ficheros, rutas...). El detalle sale por consola.
const MOTIVOS = {
  "not-approved": "sin revisión aprobada en el catálogo de esta versión de tk",
  "node-version": "la versión de Node no basta para el instalador fijado",
  "installer-unavailable": "el instalador fijado no está disponible",
  "installer-version": "el instalador incluido no es la versión fijada",
  "git-unavailable": "no se encontró git",
  timeout: "el instalador superó el tiempo máximo",
  process: "el instalador falló",
  "lock-missing": "el resultado del instalador no trae lo esperado",
  "lock-invalid": "el resultado del instalador no trae lo esperado",
  "lock-entry": "el resultado del instalador no trae lo esperado",
  "source-mismatch": "el origen del resultado no es el aprobado",
  "commit-mismatch": "la revisión del resultado no es la aprobada",
  "path-mismatch": "la ruta del resultado no es la aprobada",
  layout: "el resultado del instalador trae contenido inesperado",
  structure: "el contenido recibido tiene una estructura no admitida",
  "hash-mismatch": "la huella recibida no es la aprobada",
  "unsafe-tmp": "la carpeta temporal no es segura",
  internal: "error inesperado preparando la skill",
  activation: "no se pudo activar la skill",
  persist: "no se pudo guardar el inventario del proyecto",
  "in-progress": "Conflicto: hay una activación en curso o interrumpida (tk doctor la muestra)",
  "unsafe-destination": "Conflicto: el destino no es una carpeta real",
  "foreign-residue": "Conflicto: hay un residuo ajeno en .agents/.tk-tx",
  "local-conflict": "Conflicto: ya hay una copia local distinta",
  "global-conflict": "Conflicto: ya existe una copia global distinta; resuélvelo en la máquina (tk no la sustituye)",
};
/** Motivo que se guarda en pending.md: un mensaje propio según el código del resultado, y el código. */
export function persistedReason(r) {
  const code = typeof r?.code === "string" && Object.hasOwn(MOTIVOS, r.code) ? r.code : "desconocido";
  return `${Object.hasOwn(MOTIVOS, code) ? MOTIVOS[code] : "no se pudo completar"} [${code}]`;
}
/** Comando seguro de tk para reintentar una externa (el permiso lo da quien lo escribe). */
export const retryCommand = (step) => `tk skills add ${step.id} --install ${step.scope === "global" ? "todos" : "proyecto"}`;

/**
 * Valor de --install. Sin él, "ninguno": ni --yes ni ninguna otra bandera conceden permiso de instalar.
 * @returns {{ ok: boolean, consent: string, explicit: boolean, message: string }}
 */
export function parseInstall(value) {
  if (value === undefined) return { ok: true, consent: "ninguno", explicit: false, message: "" };
  if (typeof value === "string" && CONSENTS.includes(value)) return { ok: true, consent: value, explicit: true, message: "" };
  return { ok: false, consent: "ninguno", explicit: false, message: `--install: ${CONSENTS.join(" | ")} (recibido ${JSON.stringify(value)})` };
}

/**
 * Qué agentes verán DE VERDAD la copia de una externa, para enseñarlo antes del consentimiento. La carpeta canónica
 * (.agents/skills) la lee Codex; Claude Code la ve por el enlace compartido `.claude/skills -> ../.agents/skills`
 * (el que crea `tk new` siempre, y el que activa crea si no existe) aunque use su plugin; Hermes, por su enlace.
 * @param {any} step  paso `run` del plan (scope, id, agents = agentes a los que tk enlaza)
 * @param {{ cwd?: string, home?: string, newProject?: boolean }} [ctx]  newProject: `tk new` va a crear .claude/skills
 * @returns {Array<{ agent: string, via: string }>}
 */
export function visibleAgents(step, { cwd = undefined, home = undefined, newProject = false } = {}) {
  const global = step.scope === "global";
  const pre = global ? "~/" : "";
  const out = [];
  // La misma inspección que usa la activación: visible / se creará / bloqueado (y un enlace equivalente cuenta como el esperado)
  const v = inspectLinks({ scope: step.scope, id: step.id, targets: step.agents ?? [], base: global ? home : cwd, newProject });
  const comparte = `${pre}.claude/skills, enlace compartido con ${pre}.agents/skills`;
  const claudeEsDestino = v.claude.wanted && (step.agents ?? []).includes("claude-code");
  const nota = claudeEsDestino || global ? "" : ": también la verá aunque uses su plugin";
  if (v.claude.state === "visible" || v.claude.state === "create") {
    const compartido = v.claude.shared || v.claude.via === "parent";
    out.push({ agent: "claude-code", via: compartido ? `${comparte}${nota}` : `${pre}.claude/skills/${step.id}${nota}` });
  }
  out.push({ agent: "codex", via: `${pre}.agents/skills` });
  if (v.hermes.state === "visible" || v.hermes.state === "create") out.push({ agent: "hermes-agent", via: `${pre}.hermes/skills/${step.id}` });
  return out;
}

/** Una línea para decir con qué permiso se actúa: sale siempre, también cuando es "ninguno". */
export const describeConsent = (p) => (p.consent === "ninguno"
  ? `Instalaciones de terceros: ninguna autorizada${p.explicit ? "" : " (sin --install; --yes no concede permiso de instalar)"}`
  : `Instalaciones de terceros: autorizadas con --install ${p.consent}`);

/** Aviso cuando hay skills externas pero ningún agente conocido: no se inventan agentes ni se actúa en silencio. */
export function noAgentsNote(catalog, skills, agents) {
  const hay = skills.some((s) => catalog.skills[s.id]?.origen === "externa" && !s.usarGlobal);
  if (!hay || knownAgents(agents).length) return null;
  return "! No se ha detectado ningún agente (Claude Code, Codex o Hermes) en esta máquina: tk no instala ni apunta skills externas sin un agente que las use. Instala tu agente y repite, o añádelas luego con tk skills add <id>.";
}

/** Opciones de la pregunta de consentimiento. Ninguno es el valor inicial: elegir instalar es un acto. */
export function consentChoices(steps) {
  const auto = steps.filter((s) => s.kind === "run" && s.pinned);
  const n = (f) => auto.filter(f).length;
  const options = [
    { value: "todos", label: "Todos, incluidas las globales", hint: `${auto.length} skill(s); las globales quedan en tu máquina y las verán otros proyectos` },
    { value: "proyecto", label: "Solo las del proyecto", hint: `${n((s) => s.scope === "proyecto")} skill(s)` },
    { value: "obligatorios", label: "Solo las obligatorias del proyecto", hint: `${n((s) => s.scope === "proyecto" && s.obligatoria)} skill(s)` },
    { value: "ninguno", label: "Ninguna", hint: "no se descarga ni se ejecuta nada de terceros" },
  ];
  return { options, initialValue: "ninguno", askable: auto.length > 0 };
}

/**
 * El plan: lo que tk va a ejecutar (o no) con origen, revisión, huella, destino y comando exacto.
 * Los avisos del catálogo salen antes del comando. Solo texto: no escribe ni ejecuta nada.
 * @param {any[]} steps  resultado de externalSteps
 * @param {{ consent?: string, visibility?: { cwd?: string, home?: string, newProject?: boolean } }} [o]  con `consent`, cada skill dice si ese valor la autoriza; con `visibility`, quién verá cada copia
 * @returns {string[]}
 */
export function formatPlan(steps, { consent, visibility } = {}) {
  const lines = [];
  const auto = steps.filter((s) => s.kind === "run" && s.pinned);
  const sinFijar = steps.filter((s) => s.kind === "run" && !s.pinned);
  const manual = steps.filter((s) => s.kind === "manual");
  const reused = steps.filter((s) => s.kind === "reused");

  if (auto.length) {
    lines.push("Skills externas que tk puede instalar y verificar");
    lines.push(`  tk las descarga con el instalador skills@${SKILLS_VERSION} que viaja con tk, en una carpeta temporal, y solo las activa`);
    lines.push("  si el origen, la revisión y el contenido coinciden con el catálogo aprobado. No es un aislamiento absoluto del sistema.");
    lines.push("  El agente `codex` del comando es solo el formato de preparación: no hace falta tener Codex.");
    for (const s of auto) {
      lines.push("");
      lines.push(`  ${s.id} · ${s.scope === "global" ? "máquina (global)" : "proyecto"} · ${s.nivel}`);
      lines.push(`    Origen: ${s.repo}`);
      lines.push(`    Revisión aprobada: ${s.revision}`);
      lines.push(`    Integridad: ${String(s.integridad).slice(0, "sha256-v1-".length + 16)}…`);
      lines.push(`    Destino: ${s.scope === "global" ? "~/.agents/skills/" : ".agents/skills/"}${s.id}`);
      if (s.scope === "global") lines.push("    Esta instalación quedará en tu máquina y podrán verla otros proyectos.");
      lines.push(`    Agentes: ${s.agents.map((a) => AGENT_NAMES[a] ?? a).join(", ") || "ninguno detectado (queda solo la copia canónica)"}`);
      lines.push(`    Los verán: ${visibleAgents(s, visibility).map((v) => `${AGENT_NAMES[v.agent] ?? v.agent} (${v.via})`).join(", ")}`);
      if (s.aviso) lines.push(`  ! aviso de ${s.id}: ${s.aviso}`);
      if (consent !== undefined) lines.push(`    Autorización: ${consentAllows(consent, s) ? `sí, con --install ${consent}` : `no (--install ${consent}); no se ejecutará`}`);
      lines.push("    Ejecutará en una carpeta temporal:");
      lines.push(`      ${s.text}`);
    }
  }
  if (sinFijar.length) {
    if (lines.length) lines.push("");
    lines.push("Sin revisión aprobada en esta versión de tk (tk no las ejecuta; instálalas a mano si las quieres)");
    for (const s of sinFijar) {
      if (s.aviso) lines.push(`  ! aviso de ${s.id}: ${s.aviso}`);
      lines.push(`  · instalación manual (tk no la ejecuta ni ha verificado ese contenido): ${s.text}`);
    }
  }
  if (manual.length) {
    if (lines.length) lines.push("");
    lines.push("Pasos manuales (tk no los ejecutará)");
    const avisados = new Set();
    for (const m of manual) {
      // El aviso sale una vez por skill, aunque tenga paso de plugin y paso manual a la vez
      if (m.aviso && !avisados.has(m.id)) { avisados.add(m.id); lines.push(`  ! aviso de ${m.id}: ${m.aviso}`); }
      lines.push(`  · paso manual: ${m.text}`);
      if (m.motivo) lines.push(`    motivo: ${m.motivo}`);
    }
  }
  if (reused.length) {
    if (lines.length) lines.push("");
    for (const r of reused) lines.push(`  = ${r.id}: ya está en la máquina (global); tk no la instala ni la actualiza`);
  }
  return lines;
}

/** Resumen final con cantidades derivadas de los resultados, nunca del plan. */
export function summaryLines(steps, results, { dryRun = false } = {}) {
  const c = { verified: 0, reused: 0, sinFijar: 0, consentimiento: 0, dryRun: 0, manual: 0, failed: 0, conflict: 0 };
  results.forEach((r, i) => {
    const pinned = steps[i]?.pinned === true;
    if (r.status === "skipped") c[!pinned ? "sinFijar" : dryRun ? "dryRun" : "consentimiento"]++;
    else c[r.status]++;
  });
  const out = [dryRun ? "Resumen (dry-run: no se ha ejecutado ni escrito nada)" : "Resumen"];
  out.push(`  Instaladas y verificadas: ${c.verified}`);
  out.push(`  Reutilizadas: ${c.reused}`);
  out.push(`  Sin fijar en el catálogo (instalación manual): ${c.sinFijar}`);
  out.push(dryRun ? `  No ejecutadas (dry-run) y sujetas a permiso: ${c.dryRun}` : `  Pendientes por consentimiento: ${c.consentimiento}`);
  out.push(`  Pasos manuales: ${c.manual}`);
  out.push(`  Fallidas: ${c.failed}`);
  out.push(`  Conflictos: ${c.conflict}`);
  return out;
}

export const pendienteEntry = (cat) => ({ id: cat.id, scope: cat.scope, origen: "externa", nivel: cat.nivel, repo: cat.repo, estado: "pendiente", revision: null, hash: null, instalado: null });
export const upsertSkill = (lock, entry) => {
  const skills = lock.skills ?? [];
  const i = skills.findIndex((x) => x.id === entry.id);
  lock.skills = i >= 0 ? skills.map((x, j) => (j === i ? entry : x)) : [...skills, entry]; // en su sitio: el lock conserva su orden
};
const upsert = upsertSkill;

// Texto de ficheros del proyecto antes de tocarlos (solo ficheros regulares dentro del proyecto) y su restauración.
// El inventario son tres ficheros: el lock, pending.md y el bloque público de AGENTS.md. Los tres se escriben de forma
// atómica (temporal exclusivo + rename), así que un fallo a medias deja el anterior; la restauración se comprueba leyendo
// de vuelta, y lo que no se pueda devolver a su estado se devuelve en la lista (nunca se silencia).
const INVENTARIO = ["toolkit.lock.json", "memory/pending.md", "AGENTS.md"];
function snapshotFiles(cwd, rels) {
  return rels.map((rel) => {
    const p = resolveInside(cwd, rel);
    let st;
    try { st = lstatSync(p); } catch (e) {
      // Ausente no es error: no había nada que copiar. Un fallo de lectura sí lo es y se aborta.
      if (/** @type {any} */ (e).code === "ENOENT" || /** @type {any} */ (e).code === "ENOTDIR") return { rel, bytes: null, mode: 0 };
      throw new Error(`no se puede tomar una copia fiable de ${rel} (${/** @type {any} */ (e).code ?? /** @type {any} */ (e).message})`, { cause: e });
    }
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`no se puede tomar una copia fiable de ${rel}: no es un fichero regular`);
    try { return { rel, bytes: readFileSync(p), mode: st.mode & 0o777 }; } catch (e) {
      throw new Error(`no se puede tomar una copia fiable de ${rel} (${/** @type {any} */ (e).code ?? /** @type {any} */ (e).message})`, { cause: e });
    }
  });
}
/** @returns {string[]} los ficheros que NO se pudieron dejar como estaban */
function restoreFiles(cwd, snap) {
  const fallos = [];
  for (const s of snap) {
    const rel = s.rel, bytes = s.bytes, mode = s.mode;
    try {
      const p = resolveInside(cwd, rel);
      if (bytes === null) {
        // Antes no existía: si la confirmación lo creó, se retira para dejar el estado como estaba.
        try { lstatSync(p); } catch (e) { if (/** @type {any} */ (e).code === "ENOENT" || /** @type {any} */ (e).code === "ENOTDIR") continue; throw e; }
        unlinkSync(p);
        continue;
      }
      let actual = null;
      try { actual = readFileSync(p); } catch (e) { if (/** @type {any} */ (e).code !== "ENOENT") throw e; }
      if (actual !== null && actual.equals(bytes) && (lstatSync(p).mode & 0o777) === mode) continue;
      writeAtomicExclusive(p, bytes);
      chmodSync(p, mode);
      if (!readFileSync(p).equals(bytes) || (lstatSync(p).mode & 0o777) !== mode) throw new Error("no coincide tras restaurar");
    } catch { fallos.push(rel); }
  }
  return fallos;
}

/**
 * Ejecuta lo autorizado, informa de cada paso y deja el inventario (toolkit.lock.json y pending.md) con el
 * resultado final. El plan ya se ha enseñado antes (formatPlan); aquí solo se ejecuta y se resume.
 * @returns {{ results: any[], summary: any, code: number }}
 */
export function installExternals({ steps, catalog, cwd, home, consent = "ninguno", dryRun = false, reinstall = false, runner = undefined, log = /** @type {(l: string) => void} */ (() => {}), now = undefined, refreshAgents = undefined }) {
  const installer = `skills@${SKILLS_VERSION}`;
  const hasLock = existsSync(join(cwd, "toolkit.lock.json"));
  // Se llama con la skill ya activada y verificada, ANTES de confirmarla: el inventario (lock, pending.md y el bloque
  // de AGENTS.md) forma parte de la confirmación. Si cualquier paso falla se devuelve lo que se tocó a su estado
  // anterior y se relanza: runApproved revierte entonces la skill, sin dejarla activa con un inventario a medias.
  const persist = (result) => {
    const snap = snapshotFiles(cwd, INVENTARIO);
    try {
      const lock = readLockFile(cwd);
      upsert(lock, installedLockEntry(catalog.skills[result.id], result, installer));
      writeLockAtomic(cwd, lock);
      updateExternalPending(cwd, { drop: [result.id] });
      const warn = refreshAgents?.(lock); // atómico: si falla, AGENTS.md sigue como estaba
      if (warn) log(`! ${warn}`);
    } catch (e) {
      const incoherentes = restoreFiles(cwd, snap);
      if (!incoherentes.length) throw e;
      // Una restauración que falla no se silencia: se dice qué fichero quedó incoherente (runApproved conserva el diario)
      throw Object.assign(new Error(`${e.message}. El inventario quedó incoherente: no se pudo restaurar ${incoherentes.join(", ")}`, { cause: e }), { incoherent: incoherentes });
    }
  };
  const results = runApproved(steps, { catalog, cwd, home, consent, dryRun, reinstall, runner, log, now, persist: dryRun ? undefined : persist });

  if (!dryRun && hasLock) {
    const lock = readLockFile(cwd);
    const drop = [], add = [];
    let changed = false;
    steps.forEach((step, i) => {
      const r = results[i];
      const cat = catalog.skills[step.id];
      const prev = lock.skills.find((x) => x.id === step.id);
      if (step.kind === "manual") {
        if (!prev) { upsert(lock, pendienteEntry(cat)); changed = true; }
        add.push(`- Paso manual: ${step.text}`);
        return;
      }
      if (step.kind !== "run") return;
      if (r.status === "verified") { drop.push(step.id); return; }
      if (r.status === "reused") {
        // Contenido idéntico al aprobado: se anota la coincidencia, no una instalación ni una procedencia que no consta
        if (!(prev?.estado === "instalada" && prev.hash === r.hash)) {
          upsert(lock, { ...(prev ?? pendienteEntry(cat)), estado: cat.scope === "global" ? "global" : "instalada", hash: r.hash, coincide: true });
          changed = true;
        }
        drop.push(step.id);
        return;
      }
      if (prev?.estado === "instalada") return; // una reinstalación que no se hizo deja el registro anterior intacto
      if (!prev) { upsert(lock, pendienteEntry(cat)); changed = true; }
      if (r.status === "skipped") add.push(pendingInstallLine(step.id, step.pinned ? retryCommand(step) : step.text, step.pinned));
      else if (r.status === "failed") add.push(`- Reintentar la skill \`${step.id}\`: ${persistedReason(r)} (\`${retryCommand(step)}\`)`);
      else add.push(`- Revisar la skill \`${step.id}\`: ${persistedReason(r)}`);
    });
    if (changed) writeLockAtomic(cwd, lock);
    updateExternalPending(cwd, { drop, add });
  }

  for (const l of summaryLines(steps, results, { dryRun })) log(l);
  for (const r of results) for (const n of r.notes ?? []) log(`  · ${r.id}: ${n}`);
  for (const r of results) if (r.status === "verified" && r.previous) log(`  · ${r.id}: la copia anterior se conserva fuera de las rutas de los agentes (${r.previous}).`);
  return { results, summary: summarizeResults(results), code: exitCodeFor(results) };
}

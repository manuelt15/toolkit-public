// Skills externas: plan, aprobación, consentimiento y ejecución. Es la entrada pública para el resto
// de tk; el trabajo se reparte en tres módulos:
//   external-integrity.mjs  metadatos del catálogo y huella sha256-v1 completa
//   external-stage.mjs      instalación aislada con el `skills` fijado y verificación de lo recibido
//   external-activate.mjs   activación transaccional (rename), copia anterior y rollback
//
// Regla de oro: tk solo ejecuta lo que el catálogo publicado en el paquete aprueba (modo automática,
// SHA completo e integridad válidos) y solo con consentimiento explícito. Los argumentos del
// instalador se reconstruyen SIEMPRE desde el catálogo: ni el paso recibido, ni el lock de un
// proyecto, ni el campo `instalar` (texto informativo) son prueba de aprobación.
import { validateExternalEntry } from "./external-integrity.mjs";
import { defaultRunner, resolveSkillsCli, buildAddArgv, stageExternal } from "./external-stage.mjs";
import { activateExternal, precheckDestination } from "./external-activate.mjs";

export { defaultRunner };

// Solo agentes conocidos: la lista puede venir de un lock que viaja con un repo ajeno
export const AGENT_IDS = ["claude-code", "codex", "hermes-agent"];
export const knownAgents = (agents) => (agents ?? []).filter((a) => AGENT_IDS.includes(a));
const agentFlags = (agents) => agents.flatMap((a) => ["-a", a]);

export const CONSENTS = ["todos", "proyecto", "obligatorios", "ninguno"];

/**
 * Qué autoriza cada valor de --install (6.2). Solo cuentan las cadenas exactas: `true`, `undefined`
 * o cualquier otra cosa equivale a "ninguno". --yes no concede nada por sí mismo.
 * @param {unknown} consent
 * @param {{ scope?: string, nivel?: string }} entry
 */
export function consentAllows(consent, entry) {
  if (consent === "todos") return true;
  if (consent === "proyecto") return entry?.scope === "proyecto";
  if (consent === "obligatorios") return entry?.scope === "proyecto" && entry?.nivel === "obligatoria";
  return false;
}

// Instrucción manual de siempre (texto informativo del catálogo): lo que se enseña cuando tk no ejecuta
const manualText = (s, targets) => (s.instalar ? s.instalar.replace("{agentes}", agentFlags(targets).join(" ")) : `Ver ${s.repo}`);

/**
 * Plan de pasos para lo elegido en el proyecto.
 * @param catalog  catálogo (catalog.json)
 * @param skills   [{ id, scope, usarGlobal }]
 * @param agentsIn agentes detectados (claude-code, codex, hermes-agent)
 * @returns [{ id, kind: "run"|"manual"|"reused", scope, nivel, obligatoria, text, ... }]
 *   run: automática. Con revisión e integridad completas trae `argv` (solo informativo: runApproved lo
 *   reconstruye) y `pinned: true`; sin ellas es una instrucción manual (`argv: null`, `pinned: false`).
 */
export function externalSteps(catalog, skills, agentsIn) {
  const steps = /** @type {any[]} */ ([]);
  const agents = knownAgents(agentsIn);
  for (const sel of skills) {
    if (!Object.hasOwn(catalog.skills, sel.id)) continue;
    const s = catalog.skills[sel.id];
    if (s.origen !== "externa") continue;
    const obligatoria = s.nivel === "obligatoria";
    if (sel.usarGlobal) {
      steps.push({ id: s.id, kind: "reused", scope: "global", nivel: s.nivel, obligatoria, text: `${s.id}: ya está en la máquina (global); tk no la instala ni la actualiza` });
      continue;
    }
    let targets = agents;
    if (s.plugin_claude && agents.includes("claude-code")) {
      steps.push({ id: s.id, kind: "manual", scope: s.scope, nivel: s.nivel, obligatoria, aviso: s.aviso ?? null, text: `En Claude Code: /plugin install ${s.plugin_claude} (si pide marketplace, ver docs/toolkit/modulos)` });
      targets = agents.filter((a) => a !== "claude-code");
    }
    if (!targets.length) continue;
    if (!s.instalar && s.modo !== "automatica") continue; // solo existe como plugin de Claude (security-guidance)
    if (s.modo !== "automatica") {
      steps.push({ id: s.id, kind: "manual", scope: s.scope, nivel: s.nivel, obligatoria, aviso: s.aviso ?? null, motivo: s.motivo_manual ?? null, text: manualText(s, targets) });
      continue;
    }
    const check = validateExternalEntry(s, { strict: true });
    const step = {
      id: s.id, kind: "run", scope: s.scope, nivel: s.nivel, obligatoria, global: s.scope === "global", aviso: s.aviso ?? null,
      repo: s.repo, ruta: s.ruta ?? null, revision: check.complete ? s.revision : null, integridad: check.complete ? s.integridad : null,
      agents: targets, pinned: check.complete, argv: null, text: manualText(s, targets),
    };
    if (check.complete) {
      try {
        step.argv = buildAddArgv({ cli: resolveSkillsCli().cli, repo: s.repo, revision: s.revision, id: s.id });
        step.text = step.argv.join(" ");
      } catch { /* instalador no disponible: se avisa al ejecutar; el plan sigue siendo legible */ }
    }
    steps.push(step);
  }
  return steps;
}

/** Ejecución antigua por argv (`runner(argv, cwd)`), solo para el retiro de locales antiguas. */
export function runSteps(steps, { cwd, runner = /** @type {any} */ (defaultRunner) }) {
  return steps.filter((s) => s.kind === "run").map((s) => {
    console.log(`  → ejecutando: ${s.argv.join(" ")}`); // siempre se ve el comando completo antes
    return { ...s, ok: runner(s.argv, cwd) };
  });
}

/**
 * ¿Puede ejecutarse este paso? Elegibilidad estructural y coincidencia con el catálogo: la entrada
 * tiene que ser automática con revisión e integridad completas y válidas, y el paso tiene que
 * describir exactamente esa entrada. No mira el consentimiento (eso lo decide runApproved).
 */
export function installApproved(step, catalog) {
  if (step?.kind !== "run" || !catalog?.skills || !Object.hasOwn(catalog.skills, step.id)) return false;
  const e = catalog.skills[step.id];
  if (e.origen !== "externa" || e.modo !== "automatica") return false;
  if (!validateExternalEntry(e, { strict: true }).complete) return false;
  return step.repo === e.repo && step.revision === e.revision && step.ruta === e.ruta && step.integridad === e.integridad && step.scope === e.scope;
}

const short = (sha) => (typeof sha === "string" ? sha.slice(0, 7) : "");

/**
 * Único camino por el que tk instala una externa. Devuelve un resultado por paso, en orden:
 *   { id, scope, status: verified|reused|skipped|manual|failed|conflict, revision, hash, installedAt, reason }
 * (más code, links, notes y previous cuando aplica). Nunca lanza por un fallo de una skill: lo devuelve.
 *
 * options: { catalog, cwd, home, consent, dryRun, reinstall, runner, log, now, persist, agents }
 *  - runner(spec): único punto que lanza procesos; los tests inyectan uno falso. Recibe { argv, cwd, env, timeoutMs, maxBuffer }.
 *  - persist(result, step): se llama tras activar y verificar; si lanza, se revierte esa skill (copia anterior incluida).
 *    Sin persist, el resultado se confirma al momento.
 *  - dryRun: ni carpeta temporal, ni proceso, ni escritura.
 * @param {any[]} steps
 * @param {any} [options]
 * @returns {any[]}
 */
export function runApproved(steps, options = {}) {
  const { catalog, cwd, home, consent, dryRun = false, reinstall = false, runner = defaultRunner, log = () => {}, now = () => new Date(), persist, tmpBase, resolve, nodeVersion } = options;
  const results = [];
  for (const step of steps) {
    const base = { id: step.id, scope: step.scope ?? null, status: "skipped", revision: null, hash: null, installedAt: null, reason: "" };
    const done = (status, reason, extra = {}) => { results.push({ ...base, status, reason, ...extra }); };

    if (step.kind === "manual") { done("manual", step.motivo ?? "paso manual: tk no lo ejecuta"); continue; }
    if (step.kind === "reused") { done("reused", "ya está en la máquina (global); tk no la instala ni la actualiza"); continue; }
    if (step.kind !== "run") { done("skipped", "paso desconocido"); continue; }

    // Se parte siempre del catálogo, nunca del paso: cualquier campo del paso que no case lo invalida
    if (!installApproved(step, catalog)) { done("skipped", "sin revisión e integridad aprobadas en el catálogo: instalación manual"); continue; }
    const entry = catalog.skills[step.id];
    if (!consentAllows(consent, entry)) { done("skipped", "pendiente: sin consentimiento para instalaciones de terceros"); continue; }
    if (dryRun) { done("skipped", "dry-run: no se descarga ni se escribe nada"); continue; }
    if (entry.scope === "global" ? !home : !cwd) { done("failed", entry.scope === "global" ? "no hay HOME donde activar una skill global" : "no hay proyecto donde activar la skill", { code: "activation" }); continue; }

    let cli;
    try { cli = resolveSkillsCli(resolve ? { resolve } : {}).cli; } catch (e) { done("failed", e.message, { code: e.code ?? "installer-unavailable" }); continue; }

    // Estado del destino antes de descargar nada: lo idéntico se reutiliza y los conflictos no tocan la red
    const pre = precheckDestination({ entry, cwd, home, reinstall });
    if (pre.outcome === "reused") { log(`= ${entry.id}: ya está en ${entry.scope === "global" ? "la máquina" : "el proyecto"} con el contenido aprobado; no se sobrescribe`); done("reused", "la copia existente coincide con el contenido aprobado", { hash: entry.integridad }); continue; }
    if (pre.outcome === "conflict") { log(`✗ ${entry.id}: ${pre.reason}`); done("conflict", pre.reason, { code: pre.code }); continue; }

    const argv = buildAddArgv({ cli, repo: entry.repo, revision: entry.revision, id: entry.id });
    if (entry.aviso) log(`! aviso de ${entry.id}: ${entry.aviso}`);
    log(`→ Ejecutando: ${argv.join(" ")}`);
    log("  Descargando revisión aprobada…");
    const staged = stageExternal(entry, { runner, tmpBase, cwd, resolve, nodeVersion });
    if (!staged.ok) { log(`✗ ${entry.id}: ${staged.reason}`); done("failed", staged.reason, { code: staged.code }); continue; }
    try {
      log("  Verificando origen, revisión y contenido…");
      log(`  Activando en .agents/skills/${entry.id}…`);
      const act = activateExternal({ entry, stagedDir: staged.skillDir, cwd, home, agents: step.agents ?? [], reinstall, now });
      if (act.status !== "verified") {
        const mark = act.status === "reused" ? "=" : "✗";
        log(`${mark} ${entry.id}: ${act.reason}`);
        done(act.status, act.reason, { code: act.code, hash: act.hash, notes: act.notes });
        continue;
      }
      const result = { ...base, status: "verified", reason: act.reason, revision: act.revision, hash: act.hash, installedAt: act.installedAt, links: act.links, notes: act.notes, previous: act.previous };
      if (persist) {
        try { persist(result, step); } catch (e) {
          if (Array.isArray(e?.incoherent) && e.incoherent.length) {
            // No se pudo devolver el inventario a su estado: la skill no se toca y la reserva con su diario quedan de evidencia.
            // Si retain no pudo actualizar el diario, el llamador lo sabe y no anuncia que quedó evidencia.
            const kept = act.retain(e.incoherent);
            const evidencia = kept?.retained === false
              ? `Tampoco se pudo anotar el inventario incoherente en el diario de la reserva (${kept.reason ?? "error al actualizar el diario"}): revisa ${entry.id} y .agents/.tk-tx/ a mano.`
              : "La skill queda como estaba y la reserva y el diario de .agents/.tk-tx/ se conservan como evidencia (tk doctor los muestra).";
            const reason = `No se pudo guardar el registro de ${entry.id}: ${e.message}. ${evidencia}`;
            log(`✗ ${entry.id}: ${reason}`);
            done("failed", reason, { code: "persist" });
            continue;
          }
          const back = act.rollback();
          const reason = `No se pudo guardar el registro de ${entry.id}: ${e.message}. ${back.restored ? "Se ha restaurado la copia anterior." : back.reason}`;
          log(`✗ ${entry.id}: ${reason}`);
          done("failed", reason, { code: "persist" });
          continue;
        }
      }
      act.commit();
      log(`✓ ${entry.id} instalada y verificada · ${entry.scope} · ${short(act.revision)}`);
      results.push(result);
    } finally {
      staged.cleanup();
    }
  }
  return results;
}

/** Recuento por estado, para el resumen final (las cantidades salen de los resultados, nunca del plan). */
export function summarizeResults(results) {
  const n = (s) => results.filter((r) => r.status === s).length;
  return { verified: n("verified"), reused: n("reused"), skipped: n("skipped"), manual: n("manual"), failed: n("failed"), conflict: n("conflict") };
}

/** 1 si alguna operación autorizada falló o hay conflicto de integridad; 0 si no (pasos manuales y omisiones elegidas no cuentan). */
export const exitCodeFor = (results) => (results.some((r) => r.status === "failed" || r.status === "conflict") ? 1 : 0);

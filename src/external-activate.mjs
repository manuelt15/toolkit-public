// Activación transaccional de una skill externa ya verificada. Recibe la carpeta preparada por
// external-stage.mjs (la que casó con la huella aprobada) y la deja en su sitio definitivo:
//   proyecto  <cwd>/.agents/skills/<id>      + .claude/skills -> ../.agents/skills y .hermes/skills/<id>
//   global    <home>/.agents/skills/<id>     + ~/.claude/skills/<id> y ~/.hermes/skills/<id> (relativos)
// Una transacción por skill: o queda activada y verificada, o el árbol queda como estaba.
// El llamador (carril B) decide cuándo confirmar: activa, persiste su lock y llama a commit();
// si persistir falla, llama a rollback() y se recupera la copia anterior.
//
// No escribe skills-lock.json ni ~/.agents/.skill-lock.json (son de otra herramienta): el dueño
// del resultado definitivo es toolkit.lock.json, que escribe el llamador.
import {
  lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, mkdirSync, rmSync, renameSync, writeFileSync, symlinkSync, chmodSync, rmdirSync,
  openSync, writeSync, closeSync, constants,
} from "node:fs";
import { join, dirname, relative } from "node:path";
import { inventoryExternalDirV1, hashExternalDirV1, validateExternalEntry, isCanonicalId, ExternalIntegrityError } from "./external-integrity.mjs";
import { resolveInside } from "./project.mjs";
import { sanitizeOutput } from "./external-stage.mjs";

const TX = ".agents/.tk-tx";
const BACKUP = ".agents/.tk-backup";
const CANON = ".agents/skills";
// Dentro de la reserva `<id>.lock` (que crea tk con mkdir exclusivo, 0700): el diario y la copia de trabajo.
const JOURNAL = "journal.json";
const WORK = "new";

class Unsafe extends Error {}
const lst = (p) => { try { return lstatSync(p); } catch { return null; } };

// Escritura exclusiva y sin seguir enlaces: falla si la ruta ya existe (también si es un enlace).
function writeExclusive(path, data, mode = 0o600) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), mode);
  try { writeSync(fd, data); } finally { closeSync(fd); }
}
// Diario: temporal exclusivo dentro de la reserva propia y renombrado encima del diario.
function putJournal(path, text) {
  const tmpPath = `${path}.tmp`;
  rmSync(tmpPath, { force: true });
  writeExclusive(tmpPath, text);
  renameSync(tmpPath, path);
}

const baseOf = (scope, cwd, home) => (scope === "global" ? home : cwd);

// Cada componente que exista debajo de `base` tiene que ser una carpeta real: un enlace (a fuera, roto
// o a otra carpeta) o un fichero en medio no se atraviesa nunca. Devuelve el motivo o null.
function chainProblem(base, rel) {
  try { resolveInside(base, rel); } catch (e) { return `${rel}: ${e.message}`; }
  let cur = base;
  for (const part of rel.split("/")) {
    cur = join(cur, part);
    const st = lst(cur);
    if (!st) return null;
    if (st.isSymbolicLink()) return `${relative(base, cur)} es un enlace: no se atraviesa ni se sustituye`;
    if (!st.isDirectory()) return `${relative(base, cur)} existe y no es una carpeta`;
  }
  return null;
}

/**
 * Mira el destino sin escribir nada.
 * @returns {{ state: "absent" | "same" | "different" | "unsafe", dest: string, reason: string }}
 */
export function inspectDestination({ entry, cwd, home }) {
  const base = baseOf(entry.scope, cwd, home);
  const rel = `${CANON}/${entry.id}`;
  const dest = base ? join(base, rel) : "";
  if (!base) return { state: "unsafe", dest, reason: entry.scope === "global" ? "no hay HOME" : "no hay proyecto" };
  const problem = chainProblem(base, CANON);
  if (problem) return { state: "unsafe", dest, reason: problem };
  const st = lst(dest);
  if (!st) return { state: "absent", dest, reason: "" };
  if (st.isSymbolicLink()) return { state: "unsafe", dest, reason: `${rel} es un enlace: no se sustituye` };
  if (!st.isDirectory()) return { state: "unsafe", dest, reason: `${rel} existe y no es una carpeta` };
  try {
    return hashExternalDirV1(dest) === entry.integridad
      ? { state: "same", dest, reason: "" }
      : { state: "different", dest, reason: `${rel} no coincide con el contenido aprobado` };
  } catch (e) {
    if (e instanceof ExternalIntegrityError) return { state: "different", dest, reason: `${rel} está incompleta o no es una skill válida (${e.message})` };
    throw e;
  }
}

/** Transacciones de activación que no llegaron a cerrarse (para doctor). El diario vive DENTRO de la reserva
 * (`<id>.lock/journal.json`, carpeta que creó tk): nunca se lee a través de un enlace ni se muestra una ruta ajena.
 * @returns {Array<{ id: string, lock: string, journal: any, backup: string | null, problem?: string }>} */
export function findIncompleteTransactions(base) {
  const dir = join(base, TX);
  const problem = chainProblem(base, TX);
  if (problem) return [{ id: "(desconocida)", lock: TX, journal: null, backup: null, problem }];
  if (!lst(dir)?.isDirectory()) return [];
  const out = /** @type {any[]} */ ([]);
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".lock")) continue;
    const id = name.slice(0, -".lock".length);
    // tk solo crea reservas con el id de una skill del catálogo: cualquier otro nombre (controles, bidi, ruta rara) es un
    // residuo ajeno. Se muestra con el nombre saneado y su diario no se lee.
    if (!isCanonicalId(id)) {
      out.push({ id: "(nombre no canónico)", lock: `${TX}/${sanitizeOutput(name, 80)}`, journal: null, backup: null, problem: "nombre no canónico: tk no lo creó y no se lee su diario" });
      continue;
    }
    let journal = null;
    if (lst(join(dir, name))?.isDirectory()) {
      const jp = join(dir, name, JOURNAL);
      const st = lst(jp);
      if (st?.isFile() && st.size <= 64 * 1024) { try { journal = JSON.parse(readFileSync(jp, "utf8")); } catch { /* sin diario legible */ } }
    }
    const backup = typeof journal?.backup === "string" && /^\.agents\/\.tk-backup\/[A-Za-z0-9._-]+$/.test(journal.backup) ? journal.backup : null;
    out.push({ id, lock: `${TX}/${name}`, journal, backup });
  }
  return out;
}

const noop = { commit: () => {}, rollback: () => ({ restored: false, reason: "no había nada que revertir" }), retain: () => ({ retained: false }) };

/**
 * Decide qué se haría con el destino, sin escribir nada y sin tocar la red: reutilizar lo idéntico,
 * negarse ante conflictos o seguir adelante. runApproved lo consulta ANTES de descargar.
 * @returns {{ outcome: "reused" | "conflict" | "proceed", reason: string, code?: string, state: string }}
 */
export function precheckDestination({ entry, cwd, home, reinstall = false }) {
  const base = baseOf(entry.scope, cwd, home);
  const insp = inspectDestination({ entry, cwd, home });
  if (!base) return { outcome: "conflict", state: "unsafe", code: "activation", reason: insp.reason };
  if (insp.state === "unsafe") return { outcome: "conflict", state: insp.state, code: "unsafe-destination", reason: `Conflicto: ${insp.reason}. No se activa nada.` };
  const lockRel = `${TX}/${entry.id}.lock`;
  const txProblem = chainProblem(base, TX);
  if (txProblem) return { outcome: "conflict", state: "unsafe", code: "unsafe-destination", reason: `Conflicto: ${txProblem}. No se activa nada.` };
  if (lst(join(base, lockRel))) return { outcome: "conflict", state: insp.state, code: "in-progress", reason: `Hay una transacción en curso o incompleta para ${entry.id} (${lockRel}): no se toca nada hasta resolverla (tk doctor la muestra).` };
  // Residuos que tk no crea (un diario o una copia de trabajo sueltos, quizá un enlace que trae el repo): no se
  // usan, no se siguen y no se borran; se pide a la persona que los revise.
  for (const ajeno of [`${entry.id}.journal.json`, `${entry.id}.new`]) {
    if (lst(join(base, TX, ajeno))) return { outcome: "conflict", state: insp.state, code: "foreign-residue", reason: `Conflicto: ${TX}/${ajeno} existe y no lo creó tk. No se usa ni se borra; revísalo y bórralo tú si no es tuyo.` };
  }
  if (insp.state === "same") return { outcome: "reused", state: insp.state, reason: "La copia existente coincide con el contenido aprobado; no se sobrescribe." };
  if (insp.state === "different") {
    if (entry.scope === "global") return { outcome: "conflict", state: insp.state, code: "global-conflict", reason: `Conflicto: la copia global de ${entry.id} existe con contenido distinto o incompleto (${insp.reason}). tk no la sustituye ni con --reinstall: resuélvelo en la máquina.` };
    if (!reinstall) return { outcome: "conflict", state: insp.state, code: "local-conflict", reason: `Conflicto: ${insp.reason}. Para reemplazarla conservando la anterior: tk skills add ${entry.id} --reinstall --install proyecto.` };
  }
  return { outcome: "proceed", state: insp.state, reason: "" };
}

/**
 * @param {{ entry: any, stagedDir: string, cwd: string, home?: string, agents?: string[], reinstall?: boolean, now?: () => Date, fsops?: any }} o
 * @returns {any} { status: "verified"|"reused"|"conflict"|"failed", reason, code?, id, scope, revision, hash, installedAt,
 *   dest, links, notes, previous, commit(), rollback() }
 */
export function activateExternal({ entry, stagedDir, cwd, home, agents = [], reinstall = false, now = () => new Date(), fsops = {} }) {
  const F = { mkdirSync, renameSync, writeFileSync, symlinkSync, rmSync, ...fsops };
  const scope = entry?.scope;
  const id = entry?.id;
  const result = (status, reason, extra = {}) => ({
    status, reason, id, scope, revision: null, hash: null, installedAt: null, dest: `${CANON}/${id}`, links: [], notes: [], previous: null, ...noop, ...extra,
  });

  const check = validateExternalEntry(entry, { strict: true });
  if (entry?.origen !== "externa" || !check.complete) return result("failed", `${id}: entrada sin pins completos y válidos`, { code: "not-approved" });
  const base = baseOf(scope, cwd, home);
  if (!base) return result("failed", scope === "global" ? "no hay HOME donde activar una skill global" : "no hay proyecto donde activar", { code: "activation" });

  // 1. destino y ancestros: nada que sea un enlace ajeno, ninguna reserva viva, nada que sobrescribir
  const pre = precheckDestination({ entry, cwd, home, reinstall });
  if (pre.outcome === "conflict") return result("conflict", pre.reason, { code: pre.code });
  if (pre.outcome === "reused") return result("reused", pre.reason, { hash: entry.integridad });
  const insp = { state: pre.state };
  const lockRel = `${TX}/${id}.lock`;
  const lockDir = join(base, lockRel);

  // 2. el contenido preparado se vuelve a comprobar: no se fía de lo verificado antes
  let inv;
  try { inv = inventoryExternalDirV1(stagedDir); } catch (e) {
    if (e instanceof ExternalIntegrityError) return result("failed", `Rechazo de estructura: ${sanitizeOutput(e.message, 600)}. No se ha activado contenido nuevo.`, { code: "structure" });
    throw e;
  }
  if (inv.hash !== entry.integridad) return result("failed", `La huella del contenido preparado (${inv.hash}) ya no coincide con la aprobada (${entry.integridad}): se descarta. No se ha activado contenido nuevo.`, { code: "hash-mismatch" });

  // 3. estado de la transacción, para poder deshacerla
  const createdDirs = [];
  const createdLinks = []; // { abs, target }
  const rel = (p) => relative(base, p);
  const dest = join(base, CANON, id);
  const workDir = join(lockDir, WORK);
  const journalPath = join(lockDir, JOURNAL);
  let backupAbs = null, destCreated = false, lockHeld = false, closed = false;
  const journal = { id, scope, dest: `${CANON}/${id}`, backup: null, startedAt: now().toISOString(), phase: "start" };
  const writeJournal = (phase) => { journal.phase = phase; journal.backup = backupAbs ? rel(backupAbs) : null; putJournal(journalPath, JSON.stringify(journal, null, 2) + "\n"); };

  const mkdirp = (dirAbs) => {
    const parts = relative(base, dirAbs).split("/").filter(Boolean);
    let cur = base;
    for (const part of parts) {
      cur = join(cur, part);
      const st = lst(cur);
      if (!st) { F.mkdirSync(cur); createdDirs.push(cur); } else if (st.isSymbolicLink() || !st.isDirectory()) throw new Unsafe(`${rel(cur)} no es una carpeta real`);
    }
  };

  const undo = (over = {}) => {
    const G = { ...F, ...over };
    for (const l of [...createdLinks].reverse()) {
      const st = lst(l.abs);
      if (st?.isSymbolicLink() && readlinkSync(l.abs) === l.target) G.rmSync(l.abs);
    }
    createdLinks.length = 0;
    if (destCreated && lst(dest)?.isDirectory()) G.rmSync(dest, { recursive: true, force: true });
    destCreated = false;
    if (backupAbs && lst(backupAbs)) { G.renameSync(backupAbs, dest); backupAbs = null; }
    G.rmSync(workDir, { recursive: true, force: true });
    G.rmSync(journalPath, { force: true });
    if (lockHeld) { G.rmSync(lockDir, { recursive: true, force: true }); lockHeld = false; }
    for (const d of [...createdDirs].reverse()) { try { rmdirSync(d); } catch { /* no está vacía: no es nuestra */ } }
    createdDirs.length = 0;
  };
  const rollbackWith = (over) => {
    if (closed) return { restored: false, reason: "ya cerrada" };
    try { undo(over); closed = true; return { restored: true }; } catch (e) {
      try { putJournal(journalPath, JSON.stringify({ ...journal, phase: `rollback-failed: ${e.message}` }, null, 2) + "\n"); } catch { /* sin diario */ }
      return { restored: false, reason: `La reversión no pudo completarse (${e.message}); la reserva y el diario de ${TX}/ quedan como evidencia.` };
    }
  };
  const fail = (code, reason) => {
    const r = rollbackWith({});
    return result("failed", r.restored ? reason : `${reason} ${r.reason}`, { code });
  };

  try {
    // 4. reservar el destino (mkdir es atómico: dos activaciones no pueden ganar a la vez)
    mkdirp(join(base, TX));
    try { F.mkdirSync(lockDir, { mode: 0o700 }); lockHeld = true; } catch (e) {
      if (e.code === "EEXIST") return result("conflict", `Otra activación de ${id} está en curso (${lockRel}).`, { code: "in-progress" });
      throw e;
    }
    writeJournal("copying");

    // 5. copia privada, hermana del destino (mismo sistema de archivos), y nueva huella sobre la copia
    F.mkdirSync(workDir);
    for (const f of inv.files) {
      const to = join(workDir, f.path);
      F.mkdirSync(dirname(to), { recursive: true });
      const data = readFileSync(join(stagedDir, f.path));
      if (data.length !== f.size) throw new ExternalIntegrityError(`${f.path} cambió mientras se copiaba`, "hash-mismatch");
      F.writeFileSync(to, data, { mode: f.exec ? 0o755 : 0o644, flag: "wx" });
      chmodSync(to, f.exec ? 0o755 : 0o644);
    }
    const copied = hashExternalDirV1(workDir);
    if (copied !== entry.integridad) throw new ExternalIntegrityError(`La copia hecha (${copied}) no coincide con la huella aprobada (${entry.integridad})`, "hash-mismatch");

    // 6. conservar la anterior (solo reinstalación local autorizada) y activar con rename
    mkdirp(join(base, CANON));
    if (insp.state === "different") {
      const stamp = now().toISOString().replace(/[:.]/g, "");
      let n = 1, b = join(base, BACKUP, `${id}-${stamp}`);
      while (lst(b)) b = join(base, BACKUP, `${id}-${stamp}-${++n}`);
      mkdirp(join(base, BACKUP));
      backupAbs = b;
      writeJournal("backup");
      F.renameSync(dest, backupAbs);
    }
    writeJournal("swapping");
    F.renameSync(workDir, dest);
    destCreated = true;

    // 7. verificar el destino definitivo
    const final = hashExternalDirV1(dest);
    if (final !== entry.integridad) throw new ExternalIntegrityError(`El destino (${final}) no coincide con la huella aprobada (${entry.integridad})`, "hash-mismatch");

    // 8. enlaces, solo los autorizados, nunca sobre algo que ya exista
    const notes = [];
    for (const l of linkPlan(scope, id, agents)) {
      const abs = join(base, l.rel);
      const parent = dirname(abs);
      const pst = lst(parent);
      if (pst?.isSymbolicLink()) {
        let same = false;
        try { same = realpathSync(parent) === realpathSync(join(base, CANON)); } catch { /* enlace roto */ }
        notes.push(same ? `${rel(parent)} ya apunta a ${CANON}: la skill es visible sin enlace propio.` : `${rel(parent)} es un enlace ajeno: no se crea ${l.rel}.`);
        continue;
      }
      const cur = lst(abs);
      if (cur?.isSymbolicLink() && readlinkSync(abs) === l.target) { if (l.shared) notes.push(sharedNote(l.rel)); continue; }
      if (cur) { notes.push(`${l.rel} ya existe y no es el enlace esperado a ${l.target}: no se toca${l.shared ? "; Claude no verá esta skill por ahí" : ""}.`); continue; }
      try { chainOk(base, dirname(l.rel)); } catch (e) { notes.push(`${l.rel}: ${e.message}; no se crea el enlace.`); continue; }
      mkdirp(parent);
      F.symlinkSync(l.target, abs);
      createdLinks.push({ abs, target: l.target, rel: l.rel });
      if (l.shared) notes.push(sharedNote(l.rel));
    }
    writeJournal("linked");

    return result("verified", "Activada y verificada.", {
      revision: entry.revision, hash: final, installedAt: now().toISOString(), links: createdLinks.map((l) => l.rel), notes,
      previous: backupAbs ? rel(backupAbs) : null,
      commit: () => {
        if (closed) return;
        closed = true;
        rmSync(lockDir, { recursive: true, force: true }); // diario y copia de trabajo viven dentro de la reserva
        lockHeld = false;
        try { rmdirSync(join(base, TX)); } catch { /* hay otras reservas */ }
      },
      rollback: (over) => rollbackWith(over ?? {}),
      // El inventario quedó incoherente y no se pudo restaurar: no se revierte nada (revertir borraría el diario); se anota en
      // el diario qué ficheros son y la reserva queda como evidencia, que `tk doctor` muestra como activación interrumpida.
      retain: (files) => {
        if (closed) return { retained: false };
        closed = true;
        try { putJournal(journalPath, JSON.stringify({ ...journal, phase: `inventario incoherente: ${files.join(", ")}` }, null, 2) + "\n"); return { retained: true }; } catch { return { retained: true, journal: false }; }
      },
    });
  } catch (e) {
    if (e instanceof ExternalIntegrityError) return fail(e.code === "hash-mismatch" ? "hash-mismatch" : "structure", `${e.code === "hash-mismatch" ? "Rechazo de integridad" : "Rechazo de estructura"}: ${sanitizeOutput(e.message, 600)}. Se conserva la copia anterior.`);
    if (e instanceof Unsafe) return fail("unsafe-destination", `Conflicto: ${sanitizeOutput(e.message, 300)}.`);
    return fail("activation", `No se pudo activar ${id}: ${sanitizeOutput(e.message, 300)}. Se conserva la copia anterior.`);
  }
}

const sharedNote = (relPath) => `Claude Code también podrá ver esta skill: ${relPath} comparte la carpeta .agents/skills, aunque uses su plugin.`;

function chainOk(base, relDir) {
  let cur = base;
  for (const part of relDir.split("/").filter(Boolean)) {
    cur = join(cur, part);
    const st = lst(cur);
    if (!st) return;
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Unsafe(`${relative(base, cur)} no es una carpeta real`);
  }
}

function linkPlan(scope, id, agents) {
  const plan = [];
  if (scope === "proyecto") {
    if (agents.includes("claude-code")) plan.push({ rel: ".claude/skills", target: "../.agents/skills", shared: true });
    if (agents.includes("hermes-agent")) plan.push({ rel: `.hermes/skills/${id}`, target: `../../.agents/skills/${id}` });
  } else {
    if (agents.includes("claude-code")) plan.push({ rel: `.claude/skills/${id}`, target: `../../.agents/skills/${id}` });
    if (agents.includes("hermes-agent")) plan.push({ rel: `.hermes/skills/${id}`, target: `../../.agents/skills/${id}` });
  }
  return plan;
}


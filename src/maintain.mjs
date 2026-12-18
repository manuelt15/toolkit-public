// Mantenimiento de un proyecto ya montado: `tk skills` (catálogo con estado y add) y
// `tk doctor` (lock contra disco; --fix repara lo local). Todo parte de toolkit.lock.json.
import { existsSync, readFileSync, writeFileSync, mkdirSync, cpSync, symlinkSync, lstatSync, readlinkSync, rmSync, unlinkSync, realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import { agentsMd, hashDir, tryHashDir, resolveInside, hookCommand, writeLockAtomic, writeAtomicExclusive, updateExternalPending } from "./project.mjs";
import { externalSteps, knownAgents, consentAllows } from "./external.mjs";
import { isValidFingerprint, isFullSha, hashExternalDirV1, validateExternalEntry } from "./external-integrity.mjs";
import { findIncompleteTransactions } from "./external-activate.mjs";
import { sanitizeOutput, sanitizeLine } from "./external-stage.mjs";
import { formatPlan, installExternals, pendienteEntry, retryCommand, noAgentsNote } from "./external-cli.mjs";
import { hasUsableCopy } from "./detect.mjs";

const lockPath = (cwd) => join(cwd, "toolkit.lock.json");
// El lock viaja con el repo: puede venir de otra persona. Un id solo vale si está en el
// catálogo y tiene forma de nombre de skill; origen y scope salen del catálogo, no del lock.
const SAFE_ID = /^[a-z0-9][a-z0-9-]*$/;
const trusted = (catalog, id) => typeof id === "string" && SAFE_ID.test(id) && Object.hasOwn(catalog.skills, id);
export function readLock(cwd) {
  if (!existsSync(lockPath(cwd))) throw new Error("No hay toolkit.lock.json: este no es un proyecto montado con tk.");
  return JSON.parse(readFileSync(lockPath(cwd), "utf8"));
}
const writeLock = (cwd, lock) => writeLockAtomic(cwd, lock);
// Entrada del catálogo con revisión e integridad completas y válidas: lo único que tk instala y verifica
const approvedPin = (cat) => (cat?.origen === "externa" && cat.modo === "automatica" && validateExternalEntry(cat, { strict: true }).complete ? cat : null);
const hasSkillMd = (cwd, id) => existsSync(join(cwd, ".agents/skills", id, "SKILL.md"));
const isLink = (p, target) => { try { return lstatSync(p).isSymbolicLink() && readlinkSync(p) === target; } catch { return false; } };
const exists = (p) => { try { lstatSync(p); return true; } catch { return false; } };
// Ruta de reparación contenida: si sale del proyecto no se toca y se informa, sin abortar doctor.
const insideOr = (res, cwd, rel) => {
  try { return resolveInside(cwd, rel); } catch (e) { res.errors.push(`No se repara ${rel}: ${e.message}`); return null; }
};

// Config mínima para regenerar el bloque público de AGENTS.md desde el lock
function configFromLock(lock) {
  return {
    architecture: lock.arquitectura,
    modules: lock.modulos,
    options: lock.opciones,
    skills: lock.skills.map((s) => ({ id: s.id, scope: s.scope, estado: s.estado })),
    description: "",
  };
}

// Reescribe solo el bloque <!-- toolkit:public --> de AGENTS.md; el resto no se toca
export function refreshAgentsPublic(cwd, lock, catalog, version) {
  const p = resolveInside(cwd, "AGENTS.md");
  if (!existsSync(p)) return "AGENTS.md no existe";
  const current = readFileSync(p, "utf8");
  const re = /<!-- toolkit:public[^>]*-->[\s\S]*?<!-- \/toolkit:public -->/;
  if (!re.test(current)) return "AGENTS.md sin marcadores toolkit:public: no se toca";
  const fresh = agentsMd(configFromLock(lock), catalog, version).match(re)[0];
  if (fresh === current.match(re)[0]) return null;
  writeAtomicExclusive(p, current.replace(re, fresh)); // atómico: un fallo a medias deja el AGENTS.md anterior
  return null;
}

// ── tk skills ───────────────────────────────────────────────────────────────

function groupOf(catalog, s) {
  if (s.origen === "propia") return "Flujo (propias)";
  if (s.scope === "global") return "De máquina (global)";
  if (s.cuando?.siempre) return "Calidad y método";
  const m = s.cuando?.modulos?.[0];
  return m ? `Módulo ${catalog.modules[m]?.title ?? m}` : "Otras";
}

export function listSkills(catalog, { cwd, globalSkills }) {
  const lock = existsSync(lockPath(cwd)) ? readLock(cwd) : null;
  const inLock = new Map((lock?.skills ?? []).map((s) => [s.id, s]));
  const groups = new Map();
  for (const s of Object.values(catalog.skills)) {
    const l = inLock.get(s.id);
    let mark = "○", note = "";
    if (l?.scope === "proyecto" && hasSkillMd(cwd, s.id)) mark = "✓";
    else if (hasUsableCopy(globalSkills[s.id])) mark = "●"; // instalada en global después de anotarla como pendiente
    else if (l?.estado === "pendiente") { mark = "…"; note = "pendiente de instalar"; }
    const g = groupOf(catalog, s);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(`   ${mark} ${s.id.padEnd(34)} ${s.para_que}${note ? `  (${note})` : ""}${s.aviso ? `\n     aviso: ${s.aviso}` : ""}`);
  }
  const out = [];
  for (const [g, lines] of groups) out.push(`  ${g.toUpperCase()}`, ...lines, "");
  out.push("  ✓ en el proyecto   ● global, no en el proyecto   … pendiente   ○ sin instalar");
  out.push("  tk skills add <id>   añade una al proyecto (te avisa si ya la tienes en global)");
  return out.join("\n");
}

/**
 * Añade una skill al proyecto. Las propias se copian. Las externas pasan por el flujo seguro: plan visible,
 * permiso (`consent` = valor de --install, "ninguno" por defecto), instalación aislada, verificación contra el
 * catálogo aprobado y activación; `reinstall` permite reemplazar una copia local distinta conservando la anterior.
 * @returns {{ changed: boolean, entry?: any, results?: any[], code?: number }}
 */
export function addSkill(cwd, id, { catalog, root, version, globalSkills = {}, home = undefined, consent = "ninguno", reinstall = false, dryRun = false, runner = undefined, now = undefined, log = console.log }) {
  const lock = readLock(cwd);
  const s = trusted(catalog, id) ? catalog.skills[id] : null;
  if (!s) throw new Error(`"${id}" no está en el catálogo. Mira \`tk skills\` o busca con la skill find-skills.`);
  const prev = lock.skills.find((x) => x.id === id);
  if (prev?.scope === "proyecto" && (prev.origen === "propia" ? hasSkillMd(cwd, id) : prev.estado === "instalada") && !(reinstall && s.origen === "externa")) {
    log(`= ${id} ya está en el proyecto.${s.origen === "externa" ? ` Para reemplazarla con la versión aprobada: tk skills add ${id} --reinstall --install proyecto` : ""}`);
    return { changed: false };
  }
  if (hasUsableCopy(globalSkills[id])) log(`· ${id} ya está en global (${globalSkills[id].dirs.join(", ")}); se añade también al proyecto, para que viaje con el repo.`);

  if (s.origen === "externa") {
    const steps = externalSteps(catalog, [{ id }], lock.agentes ?? []);
    // El plan (avisos, origen, revisión y comando exacto) sale antes de cualquier ejecución
    const plan = formatPlan(steps, { consent, visibility: { cwd, home } });
    const sinAgentes = noAgentsNote(catalog, [{ id }], lock.agentes ?? []);
    if (sinAgentes) plan.push(sinAgentes);
    if (plan.length) log(plan.join("\n"));
    if (reinstall) log(`↻ --reinstall: si la copia de ${id} difiere de la aprobada, se reemplaza y la anterior se conserva en .agents/.tk-backup/; una global distinta nunca se sobrescribe.`);
    const out = installExternals({ steps, catalog, cwd, home, consent, dryRun, reinstall, runner, log, now, refreshAgents: (lock) => refreshAgentsPublic(cwd, lock, catalog, version) });
    if (dryRun) return { changed: false, results: out.results, code: out.code };
    const fresh = readLock(cwd);
    let entry = fresh.skills.find((x) => x.id === id);
    if (!entry) { entry = pendienteEntry(s); fresh.skills = [...fresh.skills, entry]; writeLock(cwd, fresh); }
    const warn = refreshAgentsPublic(cwd, fresh, catalog, version);
    if (warn) log(`! ${warn}`);
    if (entry.estado === "pendiente") log(`… ${id} queda pendiente (apuntada en memory/pending.md)`);
    return { changed: entry !== prev, entry, results: out.results, code: out.code };
  }

  if (s.aviso) log(`! aviso de ${id}: ${s.aviso}`);
  const dest = resolveInside(cwd, join(".agents/skills", id));
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(join(root, "assets/skills", id), dest, { recursive: true });
  const hermes = resolveInside(cwd, join(".hermes/skills", id));
  if ((lock.agentes ?? []).includes("hermes-agent") && !exists(hermes)) {
    mkdirSync(dirname(hermes), { recursive: true });
    symlinkSync(`../../.agents/skills/${id}`, hermes);
  }
  const entry = { id, scope: "proyecto", origen: "propia", nivel: s.nivel, version, hash: hashDir(join(root, "assets/skills", id)) };
  log(`+ .agents/skills/${id}`);
  lock.skills = [...lock.skills.filter((x) => x.id !== id), entry];
  writeLock(cwd, lock);
  const warn = refreshAgentsPublic(cwd, lock, catalog, version);
  if (warn) log(`! ${warn}`);
  return { changed: true, entry, code: 0 };
}

// Quita una skill del proyecto. Las incluidas y obligatorias propias no se quitan (son el flujo).
// Nunca lanza un proceso: ni desinstala una global, ni usa `npx`. Una externa local solo se borra si la
// instaló tk, está intacta y hay permiso (--install proyecto|todos); lo demás se conserva y se explica.
/** @returns {{ changed: boolean, conflict?: boolean, code: number }} */
export function removeSkill(cwd, id, { catalog, version, consent = "ninguno", log = console.log }) {
  const lock = readLock(cwd);
  const s = trusted(catalog, id) ? catalog.skills[id] : null;
  if (!s) throw new Error(`"${id}" no está en el catálogo.`);
  const prev = lock.skills.find((x) => x.id === id);
  if (!prev) { log(`= ${id} no está en este proyecto.`); return { changed: false, code: 0 }; }
  if (s.nivel === "incluida" || (s.nivel === "obligatoria" && s.origen === "propia")) {
    throw new Error(`${id} es parte del flujo (${s.nivel}) y no se quita.`);
  }
  if (s.origen === "propia") {
    rmSync(resolveInside(cwd, join(".agents/skills", id)), { recursive: true, force: true });
    const hermes = resolveInside(cwd, join(".hermes/skills", id));
    if (isLink(hermes, `../../.agents/skills/${id}`)) unlinkSync(hermes);
    log(`- .agents/skills/${id}`);
  } else if (s.scope === "global" || prev.scope === "global") {
    // Una skill de máquina la usan otros proyectos: tk nunca la desinstala, ni con consentimiento.
    if (prev.estado !== "pendiente") log(`! ${id} sigue instalada en la máquina (global); tk no la desinstala. Aquí solo se retira la referencia; si quieres quitarla de la máquina, hazlo tú a mano.`);
  } else if (prev.estado === "instalada") {
    const r = removeLocalExternal(cwd, id, prev, s, consent, log);
    if (!r.remove) return { changed: false, conflict: r.conflict, code: r.conflict ? 1 : 0 };
  }
  lock.skills = lock.skills.filter((x) => x.id !== id);
  writeLock(cwd, lock);
  updateExternalPending(cwd, { drop: [id] });
  const warn = refreshAgentsPublic(cwd, lock, catalog, version);
  if (warn) log(`! ${warn}`);
  log(`- ${id} quitada del proyecto`);
  return { changed: true, code: 0 };
}

// Externa local anotada como instalada. Devuelve { remove: true } cuando el lock ya puede soltarla.
function removeLocalExternal(cwd, id, prev, cat, consent, log) {
  const rel = join(".agents/skills", id);
  const dir = resolveInside(cwd, rel);
  const st = (() => { try { return lstatSync(dir); } catch { return null; } })();
  if (!st) { log(`· ${id}: no hay copia en ${rel}; solo se retira del lock.`); return { remove: true }; }
  const mio = prev.gestor === "tk" && isValidFingerprint(prev.hash);
  if (!mio) {
    // Una copia de antes (la dejó `npx skills`) o ajena: tk no puede demostrar de quién es. No se borra ni se
    // ejecuta ninguna herramienta; se desvincula y la retirada de la carpeta queda en manos del usuario.
    log(`! ${id}: tk no puede demostrar que ${rel} sea suya (no la instaló tk con huella verificada). No la borra ni ejecuta nada: solo la retira del lock y de AGENTS.md. Si quieres quitar la carpeta, hazlo tú a mano.`);
    return { remove: true };
  }
  let actual = null;
  if (st.isDirectory() && !st.isSymbolicLink()) { try { actual = hashExternalDirV1(dir); } catch { actual = null; } }
  if (actual !== prev.hash) {
    log(`✗ ${id}: ${rel} no coincide con lo que instaló tk (modificada, incompleta o sustituida). No se borra tu contenido ni se retira del lock; revísala o bórrala tú.`);
    return { remove: false, conflict: true };
  }
  // El lock viaja con el repo: que diga «gestor tk» y la huella de la carpeta no prueba de quién es. Solo se borra lo que
  // es exactamente el contenido aprobado que publica este tk en su catálogo (reinstalable, sin nada del usuario dentro).
  const pin = approvedPin(cat);
  if (!pin || actual !== pin.integridad) {
    log(`! ${id}: tk no puede acreditar que ${rel} sea el contenido aprobado de su catálogo (el lock lo anota, pero el lock viaja con el repo). No la borra: solo la retira del lock y de AGENTS.md. Si quieres quitar la carpeta, hazlo tú a mano.`);
    return { remove: true };
  }
  if (!consentAllows(consent, { scope: "proyecto", nivel: cat.nivel })) {
    log(`· ${id}: copia de tk intacta en ${rel}. No se borra sin tu permiso: tk skills remove ${id} --install proyecto`);
    return { remove: false, conflict: false };
  }
  const hermes = resolveInside(cwd, join(".hermes/skills", id)); // antes de borrar: su enlace apunta a la carpeta que se va
  rmSync(dir, { recursive: true });
  if (isLink(hermes, `../../.agents/skills/${id}`)) unlinkSync(hermes);
  log(`- ${rel}`);
  return { remove: true };
}

/** Código de salida de `tk doctor`: 1 ante errores; con --strict, también ante avisos. */
export const doctorExit = (r, { strict = false } = {}) => (r.errors.length || (strict && r.warnings.length) ? 1 : 0);

// ── tk doctor ───────────────────────────────────────────────────────────────

// Huella completa de una carpeta (siguiendo el enlace de la raíz, que es como llegan las copias de máquina de los
// agentes); null si no se puede calcular (árbol no admitido, carpeta rota). Solo para copias GLOBALES.
function fullHashOf(dir) {
  try { return hashExternalDirV1(realpathSync(dir)); } catch { return null; }
}

// Ancestros de las copias locales (`.agents`, `.agents/skills`): cada uno que exista tiene que ser una carpeta real. Un enlace
// ahí mueve toda la carpeta de skills fuera de la vista del repo y la huella se calcularía sobre contenido de otro sitio.
// Devuelve el motivo o null. La propia carpeta de la skill la comprueba cada caso (un enlace en la raíz tiene su aviso propio).
function ancestrosProblema(cwd) {
  let cur = cwd;
  for (const part of [".agents", "skills"]) {
    cur = join(cur, part);
    let st;
    try { st = lstatSync(cur); } catch { return null; }
    if (st.isSymbolicLink()) return `${cur.slice(cwd.length + 1)} es un enlace`;
    if (!st.isDirectory()) return `${cur.slice(cwd.length + 1)} existe y no es una carpeta`;
  }
  return null;
}

// La copia de proyecto de una externa que el lock da por instalada: ¿es, sin enlaces de por medio, exactamente el
// contenido que aprueba el catálogo de este tk (revisión e integridad)? El lock viaja con el repo: lo que anota no basta.
function isApprovedLocalCopy(cwd, s, cat) {
  const pin = approvedPin(cat);
  if (!pin || s.revision !== pin.revision || s.hash !== pin.integridad) return false;
  const rel = join(".agents/skills", s.id);
  try { resolveInside(cwd, rel); } catch { return false; }
  let cur = cwd;
  for (const part of rel.split("/")) { // cada componente, una carpeta real: ni enlace ni fichero
    cur = join(cur, part);
    try { const st = lstatSync(cur); if (st.isSymbolicLink() || !st.isDirectory()) return false; } catch { return false; }
  }
  try { return hashExternalDirV1(cur) === pin.integridad; } catch { return false; }
}

// Una externa de proyecto que el lock da por instalada y cuya carpeta existe. Solo una huella completa se comprueba.
function checkExternalCopy(res, s, cat, dir, full, cwd) {
  if (!full) return; // sin huella completa ya se avisó arriba: no hay nada que verificar ni se da por buena
  const rel = `.agents/skills/${s.id}`;
  const ancestro = ancestrosProblema(cwd);
  if (ancestro) {
    res.errors.push(`Skill ${s.id}: ${rel} no se comprueba: ${ancestro}; la integridad no se puede verificar (tk no lee ni calcula la huella de lo que hay detrás de un enlace)`);
    return;
  }
  let disk;
  try { disk = hashExternalDirV1(dir); } catch (e) {
    res.errors.push(`Skill ${s.id}: ${rel} no es una copia válida (${sanitizeOutput(e.message, 300)}); la integridad no se puede comprobar`);
    return;
  }
  if (disk !== s.hash) {
    res.errors.push(`Skill ${s.id}: ${rel} ya no coincide con la huella que anotó tk (modificada o sustituida). doctor no la repara ni la da por buena`);
    return;
  }
  const pin = approvedPin(cat);
  if (!pin) {
    res.warnings.push(`Skill ${s.id}: huella completa sin aprobación correspondiente en el catálogo de esta versión de tk; revisión no reconocida`);
    return;
  }
  if (s.revision === pin.revision && s.hash !== pin.integridad) {
    res.errors.push(`Skill ${s.id}: el lock anota la revisión aprobada ${s.revision.slice(0, 7)} pero con otra huella que la del catálogo. No pueden ser las dos`);
  } else if (s.revision === pin.revision) {
    res.ok.push(`${s.id} verificada: revisión ${s.revision.slice(0, 7)}, contenido igual al aprobado`);
  } else if (s.hash === pin.integridad) {
    res.warnings.push(`Skill ${s.id}: el contenido coincide con el aprobado, pero el lock no anota la revisión (${s.coincide ? "la copia ya estaba ahí" : "lock antiguo"}): procedencia no verificable; tk no afirma quién la instaló`);
  } else {
    res.warnings.push(`Skill ${s.id}: revisión no reconocida (el lock anota ${isFullSha(s.revision) ? s.revision.slice(0, 7) : "ninguna"} y el catálogo aprueba ${pin.revision.slice(0, 7)})`);
  }
}

// Una skill anotada como global (con copia global utilizable) que ADEMÁS tiene copia local: los agentes ven las dos, así
// que la local también se comprueba (propia: contra lo que reparte tk; externa: contra el contenido aprobado).
function checkLocalBesideGlobal(res, cwd, root, s, cat) {
  const rel = `.agents/skills/${s.id}`;
  const dir = join(cwd, rel);
  const aviso = (motivo) => res.warnings.push(`Skill ${s.id}: además de la copia global hay una copia local en ${rel} (el agente ve las dos) y ${motivo}`);
  // Los ancestros se validan antes de consultar la hoja: si .agents o .agents/skills son un enlace no se mira nada detrás.
  const ancestro = ancestrosProblema(cwd);
  if (ancestro) return aviso(`no es verificable: ${ancestro}; tk no lee ni calcula la huella de lo que hay detrás de un enlace`);
  let st;
  try { st = lstatSync(dir); } catch { return; }
  if (st.isSymbolicLink() || !st.isDirectory()) return aviso("no es una carpeta real; tk no la comprueba");
  if (cat.origen === "propia") {
    if (hashDir(dir) === hashDir(join(root, "assets/skills", s.id))) res.ok.push(`${s.id}: la copia local coincide con la que reparte tk`);
    else aviso("no es la que reparte tk (editada a mano o de otra versión); doctor no la pisa");
    return;
  }
  const pin = approvedPin(cat);
  let disco = null;
  try { disco = hashExternalDirV1(dir); } catch { /* árbol no admitido: no coincide */ }
  if (pin && disco === pin.integridad) res.ok.push(`${s.id}: la copia local coincide con el contenido aprobado (tk no afirma quién ni cuándo la instaló)`);
  else aviso(`no es el contenido aprobado del catálogo${pin ? "" : " (esta versión de tk no tiene una revisión aprobada para ella)"}`);
}

// Copias globales de una externa: coincidencia con lo aprobado, conflicto entre copias y huellas no verificables.
function checkGlobalExternalCopies(res, s, cat, copias, home) {
  const vistas = new Map(); // ruta real -> { rel, h }
  for (const rel of copias.dirs ?? []) {
    if ((copias.broken ?? []).includes(rel)) continue;
    const dir = join(home, rel.replace(/^~\//, ""), s.id);
    const h = fullHashOf(dir);
    let real = dir;
    try { real = realpathSync(dir); } catch { /* sin ruta real: se cuenta con la declarada */ }
    if (!vistas.has(real)) vistas.set(real, { rel, h });
  }
  const copiasReales = [...vistas.values()];
  if (new Set(copiasReales.map((c) => c.h)).size > 1) {
    res.warnings.push(`Skill ${s.id}: conflicto: hay ${copiasReales.length} copias globales con contenido distinto (${copiasReales.map((c) => c.rel).join(", ")}); tk no sustituye ninguna, resuélvelo en la máquina`);
  }
  const pin = approvedPin(cat);
  if (pin && copiasReales.some((c) => c.h === pin.integridad)) {
    res.ok.push(`${s.id}: una copia global coincide con el contenido aprobado (tk no afirma quién ni cuándo la instaló)`);
  }
  if (typeof s.hash === "string" && s.hash && !isValidFingerprint(s.hash) && s.estado !== "instalada") {
    res.warnings.push(`Skill ${s.id}: el lock anota una huella abreviada de la copia global; integridad no verificable (solo una huella sha256-v1 completa se comprueba contra lo aprobado)`);
  }
  if (s.estado === "instalada" && s.gestor === "tk" && isValidFingerprint(s.hash) && fullHashOf(join(home, ".agents/skills", s.id)) !== s.hash) {
    res.errors.push(`Skill ${s.id}: ~/.agents/skills/${s.id} ya no coincide con la huella que anotó tk (modificada o sustituida). doctor no la repara ni la da por buena`);
  }
}

// Forma de una invocación de `tk start`: con o sin ruta, entre comillas y con `node` delante.
const TK_WORD = String.raw`(?:"[^"\n]*tk(?:\.mjs)?"|'[^'\n]*tk(?:\.mjs)?'|(?:[\w@%+=:,.\/~-]*\/)?tk(?:\.mjs)?)`;
const TK_START = new RegExp(String.raw`^(?:node\s+)?${TK_WORD}\s+start((?:\s+\d?>>?\S+)*)$`);
// Arranque envuelto en su guard (`[ -x ... ]` o `command -v tk`) y nada más.
const TK_WRAPPED = new RegExp(String.raw`^(?:command -v tk\b[^;]*|\[\s*-x\s+[^\]]+\])\s*&&\s*(?:node\s+)?${TK_WORD}\s+start(?:\s*\|\|\s*true)?$`);

/**
 * Reemplaza solo la invocación de `tk start` dentro de un comando, dejando intacta la
 * envoltura (`cd ... &&`, `./notify.sh`, redirecciones). Devuelve null si no hay una única
 * invocación reconocible: entonces doctor avisa y no reescribe, en vez de llevarse lo demás.
 */
export function spliceTkHook(command, hook) {
  if (command.includes(hook)) return command; // ya apunta a esta ruta: no hay nada que tocar
  return sustituirArranque(command, hook);
}

// Igual que spliceTkHook, pero sustituyendo el arranque por lo que se le pase.
function sustituirArranque(command, reemplazo) {
  const whole = command.trim();
  const solo = whole.match(TK_START);
  // Si el arranque llevaba redirección, va sobre el bloque: `{ hook; } 2>/dev/null`, no sobre `true`.
  if (solo) return solo[1].trim() ? `{ ${reemplazo}; } ${solo[1].trim()}` : reemplazo;
  if (TK_WRAPPED.test(whole)) return reemplazo;
  const parts = command.split(/(&&|\|\||;)/);
  const hits = [];
  for (let i = 0; i < parts.length; i += 2) {
    const m = parts[i].trim().match(TK_START);
    if (m) hits.push({ i, redir: m[1].trim() });
  }
  if (hits.length !== 1) return null;
  const { i, redir } = hits[0];
  let from = i, to = i;
  // El guard que precede (`[ -x ... ] && tk start`) es parte del arranque y se sustituye con él.
  if (i >= 2 && parts[i - 1] === "&&" && /^\[\s*-x\s+[^\]]+\]$/.test(parts[i - 2].trim())) { from = i - 2; to = i; }
  else if (i >= 2 && parts[i - 1] === "&&" && /^command -v tk\b/.test(parts[i - 2].trim())) { from = i - 2; to = i; }
  const block = ` { ${reemplazo}; }${redir ? ` ${redir}` : ""} `;
  return [...parts.slice(0, from), block, ...parts.slice(to + 1)].join("");
}

const soloArranque = (command) => { const whole = command.trim(); return TK_START.test(whole) || TK_WRAPPED.test(whole); };

/**
 * Deja el comando sin arrancar tk, conservando lo que hubiera alrededor (`cd`, `&& ./notify.sh`).
 * Devuelve null si no se puede aislar la llamada (no hay una única invocación reconocible); quien llama distingue
 * ese caso de «el comando era solo el arranque» con soloArranque: ahí no hay nada que conservar y se descarta.
 */
export function neutralizarTk(command) {
  if (soloArranque(command)) return null;
  return sustituirArranque(command, "true");
}

/**
 * Todo lo que imprime doctor sale saneado: sin secuencias de escape ni caracteres de control o invisibles. Muchas líneas
 * llevan texto que viaja con el repo (lock, nombres de carpetas, diarios, hooks) y se muestra en una terminal.
 * @param {{ errors: string[], warnings: string[], fixed: string[], ok: string[] }} res
 */
function sanearDiagnostico(res) {
  for (const k of /** @type {const} */ (["errors", "warnings", "fixed", "ok"])) res[k] = res[k].map((l) => sanitizeLine(l, 4000));
  return res;
}

export function doctor(cwd, opts) {
  return sanearDiagnostico(doctorSinSanear(cwd, opts));
}

function doctorSinSanear(cwd, { catalog, root, version, fix = false, hasTk = true, tkBin = null, home = null, globalSkills = null }) {
  const res = { errors: [], warnings: [], fixed: [], ok: [] };
  let lock;
  try { lock = readLock(cwd); } catch (e) { res.errors.push(e.message); return res; }

  const agentsPath = join(cwd, "AGENTS.md");
  const agents = existsSync(agentsPath) ? readFileSync(agentsPath, "utf8") : "";
  if (/<!-- toolkit:public[^>]*-->[\s\S]*<!-- \/toolkit:public -->/.test(agents)) res.ok.push("AGENTS.md con el bloque del toolkit");
  else res.errors.push("AGENTS.md no tiene el bloque <!-- toolkit:public --> (el flujo de sesión no llega a los agentes)");

  if (lock.perfil && !new RegExp(`<!-- toolkit:profile ${String(lock.perfil).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} -->`).test(agents)) {
    res.warnings.push(`AGENTS.md no tiene el bloque del perfil ${sanitizeLine(lock.perfil, 200)}`);
  }

  for (const f of ["memory/MEMORY.md", "memory/pending.md"]) {
    if (existsSync(join(cwd, f))) continue;
    if (fix) {
      const dst = insideOr(res, cwd, f);
      if (!dst) continue;
      mkdirSync(dirname(dst), { recursive: true });
      cpSync(join(root, "plantillas", f), dst);
      res.fixed.push(`${f} recreado desde la plantilla`);
    }
    else res.errors.push(`Falta ${f}`);
  }

  const lockSkills = Array.isArray(lock.skills) ? lock.skills : [];
  // El ámbito sale del catálogo, no del lock (que viaja con el repo y puede venir de otra persona):
  // en memoria, `scope` pasa a ser el del catálogo y todas las comprobaciones de abajo lo usan.
  // Única discrepancia legítima: una skill de proyecto que el usuario ya tenía en global y el lock
  // anota como global; solo vale si esa copia global existe de verdad en esta máquina.
  // Lo declarado se restaura antes de escribir el lock: doctor no reescribe el ámbito de nadie.
  const declarado = new Map();
  const globalAceptada = []; // anotadas como global con las que el agente puede ver también una copia local: las de ámbito global del catálogo y las de proyecto con copia global utilizable
  for (const s of lockSkills.filter((x) => trusted(catalog, x?.id))) {
    const cat = catalog.skills[s.id].scope;
    if (s.scope !== cat && !(s.scope === "global" && cat === "proyecto" && hasUsableCopy(globalSkills?.[s.id]))) {
      res.warnings.push(`Skill ${s.id}: el lock la anota como ${JSON.stringify(String(s.scope))} y el catálogo la tiene de ${cat}; se comprueba como de ${cat}`);
      declarado.set(s, s.scope);
      s.scope = cat;
    }
    // El ámbito ya está normalizado: una skill global por catálogo también puede tener copia local que revisar.
    if (s.scope === "global") globalAceptada.push(s);
  }
  for (const s of lockSkills.filter((x) => !trusted(catalog, x?.id))) {
    res.errors.push(`El lock nombra una skill que no está en el catálogo o con un id no válido: ${JSON.stringify(String(s?.id)).slice(0, 60)}. No se toca.`);
  }
  // Externas marcadas instaladas sin huella: locks de antes, o instalaciones que tk no puede verificar.
  for (const s of lockSkills.filter((x) => trusted(catalog, x?.id) && catalog.skills[x.id].origen === "externa" && x.estado === "instalada" && !(typeof x.hash === "string" && x.hash))) {
    const pin = approvedPin(catalog.skills[s.id]);
    res.warnings.push(`Skill ${s.id}: el lock la da por instalada sin huella; no verificable${pin ? ` (reinstálala con la versión aprobada: tk skills add ${s.id} --reinstall --install ${pin.scope === "global" ? "todos" : "proyecto"})` : " (esta versión de tk no tiene una revisión aprobada para ella: revisa su contenido a mano)"}`);
  }
  // Una huella abreviada (la de las propias, o la de un lock de antes) detecta ediciones, no prueba de dónde sale el contenido
  for (const s of lockSkills.filter((x) => trusted(catalog, x?.id) && catalog.skills[x.id].origen === "externa" && x.estado === "instalada" && typeof x.hash === "string" && x.hash && !isValidFingerprint(x.hash))) {
    res.warnings.push(`Skill ${s.id}: el lock anota una huella abreviada (${s.hash}); integridad no verificable (solo una huella sha256-v1 completa se comprueba contra lo aprobado)`);
  }
  for (const s of lockSkills.filter((x) => trusted(catalog, x?.id))) {
    if (s.scope !== "proyecto") continue;
    if (catalog.skills[s.id].origen === "propia") {
      const dir = join(cwd, ".agents/skills", s.id);
      if (!hasSkillMd(cwd, s.id)) {
        if (fix) {
          const dst = insideOr(res, cwd, join(".agents/skills", s.id));
          if (dst) { cpSync(join(root, "assets/skills", s.id), dst, { recursive: true }); res.fixed.push(`.agents/skills/${s.id} repuesta`); }
        }
        else res.errors.push(`Falta la skill ${s.id} en .agents/skills`);
        continue;
      }
      if (typeof s.hash !== "string" || !s.hash) res.warnings.push(`${s.id}: el lock no anota su huella; no verificable (no se puede saber si está intacta)`);
      else if (ancestrosProblema(cwd)) res.warnings.push(`${s.id}: ${ancestrosProblema(cwd)}; no verificable (tk no calcula la huella de lo que hay detrás de un enlace)`);
      else {
        const visto = tryHashDir(dir);
        if (visto.motivo) res.warnings.push(`${s.id}: ${visto.motivo} en .agents/skills; no verificable (tk no calcula la huella de lo que hay detrás de un enlace)`);
        else if (visto.hash !== s.hash) res.warnings.push(`${s.id} cambió respecto a la versión instalada (editada a mano); doctor no la pisa`);
        else res.ok.push(`${s.id} intacta`);
      }
      if (s.version && s.version !== version) res.warnings.push(`${s.id} es de tk ${s.version}; este tk es ${version}`);
    } else if (s.estado === "instalada" && !hasSkillMd(cwd, s.id)) {
      const pin = approvedPin(catalog.skills[s.id]);
      res.errors.push(`Falta la skill ${s.id}, que el lock da por instalada${pin ? `. Reinstálala con tk: tk skills add ${s.id} --reinstall --install proyecto` : ". Esta versión de tk no tiene una revisión aprobada para ella: instálala a mano"}`);
    } else if (s.estado === "instalada") {
      checkExternalCopy(res, s, catalog.skills[s.id], join(cwd, ".agents/skills", s.id), isValidFingerprint(s.hash), cwd);
    } else if (s.estado === "pendiente") {
      const step = externalSteps(catalog, [{ id: s.id }], lock.agentes ?? []).find((x) => x.kind === "run");
      res.warnings.push(`Skill ${s.id} pendiente de instalar${step ? (step.pinned ? `: tk la instala con tu permiso: ${retryCommand(step)}` : ` a mano: ${step.text}`) : " a mano"}`);
    }
  }

  // Con una copia global utilizable el lock puede anotar la skill como global, pero el agente ve TAMBIÉN la copia local
  // si existe: se revisan las dos.
  for (const s of globalAceptada) checkLocalBesideGlobal(res, cwd, root, s, catalog.skills[s.id]);

  // Globales: viven fuera del repo y las instala otra herramienta, así que el lock solo puede
  // dar fe de lo que había en la máquina. Se avisa si ya no están o si no anotan de dónde salieron.
  let lockChanged = false;
  // El lock anota el hash de la copia que se vio al montar. Una misma skill puede vivir en
  // .claude/skills y en .agents/skills: hay que mirar todas. Una carpeta sin SKILL.md se avisa
  // aparte, y los desajustes se agrupan por skill para no repetir el aviso una vez por copia.
  for (const s of lockSkills.filter((x) => trusted(catalog, x?.id) && x.scope === "global")) {
    const copias = globalSkills?.[s.id];
    if (!copias) continue;
    for (const rel of copias.broken ?? []) {
      res.warnings.push(`Skill ${s.id}: la copia ${rel} no tiene SKILL.md; no se puede comparar ni usar`);
    }
    const externa = catalog.skills[s.id].origen === "externa";
    if (externa && home) checkGlobalExternalCopies(res, s, catalog.skills[s.id], copias, home);
    if (!home || typeof s.hash !== "string") continue;
    const completa = isValidFingerprint(s.hash);
    const malas = [];
    const sinVerificar = [];
    for (const rel of copias.dirs ?? []) {
      if ((copias.broken ?? []).includes(rel)) continue;
      const dir = join(home, rel.replace(/^~\//, ""), s.id);
      if (completa) { if (fullHashOf(dir) === s.hash) continue; malas.push(rel); continue; }
      const visto = tryHashDir(dir);
      if (visto.motivo) { sinVerificar.push(`${rel} ${visto.motivo}`); continue; }
      if (visto.hash === s.hash) continue;
      malas.push(rel);
    }
    for (const x of sinVerificar) res.warnings.push(`Skill ${s.id}: la copia ${x}; no verificable (tk no calcula la huella de lo que hay detrás de un enlace)`);
    if (!malas.length) continue;
    res.warnings.push(malas.length === 1
      ? `Skill ${s.id}: la copia ${malas[0]} no coincide con el hash del lock (otra versión o editada a mano); doctor no la pisa`
      : `Skill ${s.id}: ${malas.length} copias no coinciden con el hash del lock (${malas.join(", ")}); doctor no la pisa`);
  }
  // Y la revisión: si la máquina instaló otro commit, el lock ya no la describe.
  for (const s of lockSkills.filter((x) => trusted(catalog, x?.id) && x.scope === "global" && typeof x.revision === "string")) {
    const commit = globalSkills?.[s.id]?.commit;
    if (commit && commit !== s.revision) {
      res.warnings.push(`Skill ${s.id}: el lock anota la revisión ${s.revision.slice(0, 7)} y la copia instalada es del commit ${commit.slice(0, 7)}`);
    }
  }
  for (const s of lockSkills.filter((x) => trusted(catalog, x?.id) && x.scope === "global")) {
    const propia = catalog.skills[s.id].origen === "propia";
    const step = externalSteps(catalog, [{ id: s.id }], lock.agentes ?? [])[0];
    if (s.estado === "pendiente") { res.warnings.push(`Skill ${s.id} pendiente de instalar a mano${step ? `: ${step.text}` : ""}`); continue; }
    if (globalSkills && !hasUsableCopy(globalSkills[s.id])) res.warnings.push(`Skill ${s.id}: el lock cuenta con su copia global y no está en esta máquina${step ? `. Instalar a mano: ${step.text}` : ""}`);
    if (s.estado === "instalada" || s.hash) continue; // la instalada ya tiene su aviso arriba
    if (!propia) { res.warnings.push(`Skill ${s.id}: la copia global no tiene huella en el lock; no verificable (doctor no la rellena con lo que hay en disco)`); continue; }
    const dir = join(root, "assets/skills", s.id);
    const falta = s.revision ? "el hash" : "revisión ni hash";
    if (fix) { s.hash = hashDir(dir); lockChanged = true; res.fixed.push(`El lock anota el hash de la copia global de ${s.id}`); }
    else res.warnings.push(`Skill ${s.id}: el lock no anota ${falta} de su copia global (lock antiguo); tk doctor --fix lo rellena`);
  }
  if (lockChanged) { for (const [s, scope] of declarado) s.scope = scope; writeLock(cwd, lock); }

  const agentes = knownAgents(lock.agentes);
  if (agentes.includes("claude-code")) {
    const link = insideOr(res, cwd, ".claude/skills");
    if (link && isLink(link, "../.agents/skills")) res.ok.push(".claude/skills enlazado");
    else if (link && !exists(link) && fix) { mkdirSync(dirname(link), { recursive: true }); symlinkSync("../.agents/skills", link); res.fixed.push(".claude/skills enlazado de nuevo"); }
    else res.errors.push(link && exists(link) ? ".claude/skills existe pero no apunta a ../.agents/skills" : "Falta el enlace .claude/skills");

    const settings = insideOr(res, cwd, ".claude/settings.json");
    const text = settings && existsSync(settings) ? readFileSync(settings, "utf8") : "";
    const hook = tkBin ? hookCommand(tkBin) : null;
    // Los hooks de tk que ya haya, se vean como se vean (PATH, otra máquina, otra instalación)
    const isTkHook = (c) => /(^|[\s'"/])tk(\.mjs)?['"]?\s+start(\s|$)/.test(c);
    const tkHooks = (t) => {
      try {
        return (JSON.parse(t).hooks?.SessionStart ?? []).flatMap((e) =>
          (e.hooks ?? [])
            .filter((h) => typeof h.command === "string" && isTkHook(h.command))
            .map((h) => ({ matcher: e.matcher ?? "", command: h.command })));
      } catch { return null; }
    };
    const fixable = (t) => {
      const json = JSON.parse(t);
      for (const e of json.hooks.SessionStart) for (const h of e.hooks ?? []) if (typeof h.command === "string" && isTkHook(h.command)) h.command = spliceTkHook(h.command, hook) ?? h.command;
      return JSON.stringify(json, null, 2) + "\n";
    };
    const found = text ? tkHooks(text) : [];
    const porMatcher = new Map();
    for (const h of found ?? []) porMatcher.set(h.matcher, [...(porMatcher.get(h.matcher) ?? []), h]);
    const repetido = [...porMatcher.values()].find((arr) => arr.length > 1) ?? [];
    if (hook && found?.length === 1 && found[0].command === hook) res.ok.push("Hook de Claude con tk start, por ruta fija");
    else if (!text) {
      if (fix && settings && hook) { writeFileSync(settings, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: hook }] }] } }, null, 2) + "\n"); res.fixed.push(".claude/settings.json con el hook"); }
      else res.warnings.push("Falta .claude/settings.json con el hook de tk start");
    }
    // Varios arranques en el MISMO matcher: sobra uno. Entre matchers distintos no se tocan:
    // son eventos separados y cada uno necesita su brief.
    else if (repetido.length > 1) {
      if (fix && settings && hook) {
        const json = JSON.parse(text);
        let quitados = 0;
        let neutralizados = 0;
        let sinAislar = 0;
        const vistos = new Map(); // matcher: si ya se quedó con un arranque
        for (const e of json.hooks.SessionStart ?? []) {
          const clave = e.matcher ?? "";
          if (!vistos.has(clave)) vistos.set(clave, { arranque: false });
          const estado = vistos.get(clave);
          e.hooks = (e.hooks ?? []).filter((h) => {
            if (typeof h.command !== "string" || !isTkHook(h.command)) return true;
            if (estado.arranque) {
              // No se descarta la entrada entera: si lleva algo más (`cd`, `&& ./notify.sh`),
              // se neutraliza solo la llamada a tk y el resto del comando sigue vivo.
              if (soloArranque(h.command)) { quitados++; return false; }
              const resto = neutralizarTk(h.command);
              // Si la llamada no se puede aislar, la entrada se conserva tal cual (puede llevar otras cosas): se avisa
              if (resto === null) { sinAislar++; return true; }
              h.command = resto;
              neutralizados++;
              return true;
            }
            estado.arranque = true;
            h.command = spliceTkHook(h.command, hook) ?? h.command;
            return true;
          });
        }
        writeFileSync(settings, JSON.stringify(json, null, 2) + "\n");
        const extra = neutralizados ? `, ${neutralizados} arranque(s) neutralizado(s) sin tocar el resto del comando` : "";
        res.fixed.push(`.claude/settings.json: un arranque de tk por matcher; ${quitados} copia(s) repetida(s) fuera${extra}, por ruta fija`);
        if (sinAislar) res.warnings.push(`.claude/settings.json: no se puede aislar la llamada a tk en ${sinAislar} hook(s) repetido(s); se conservan tal cual, revísalo a mano`);
      }
      else res.warnings.push(`.claude/settings.json repite el arranque de tk ${repetido.length} veces en el matcher ${JSON.stringify(repetido[0].matcher)}; deja uno${hook ? `, por ${tkBin}` : ""}`);
    }
    // Varios matchers con un arranque cada uno: se conservan todos; solo se fija la ruta.
    else if (found?.length > 1) {
      if (!hook) res.warnings.push(`.claude/settings.json tiene ${found.length} arranques de tk en matchers distintos; no sé con qué ruta fijarlos`);
      else {
        const nexts = found.map((h) => ({ ...h, next: spliceTkHook(h.command, hook) }));
        if (nexts.some((h) => h.next === null)) res.warnings.push(".claude/settings.json: no se puede aislar la llamada a tk en algún hook; no se reescribe, revísalo a mano");
        else if (nexts.every((h) => h.next === h.command)) res.ok.push("Hook de Claude con tk start por matcher, por ruta fija");
        else if (fix && settings) {
          writeFileSync(settings, fixable(text));
          res.fixed.push(".claude/settings.json: un arranque de tk por matcher, por ruta fija");
        }
        else res.warnings.push(`.claude/settings.json: los hooks de tk no pasan por ${tkBin}; tk doctor --fix los fija`);
      }
    }
    // Un hook que resuelve `tk` en el PATH ejecuta cada sesión el tk que aparezca antes
    else if (hook && found?.length) {
      const next = spliceTkHook(found[0].command, hook);
      if (next === null) res.warnings.push(`.claude/settings.json: no se puede aislar la llamada a tk en \`${found[0].command}\`; no se reescribe, revísalo a mano`);
      else if (next === found[0].command) res.ok.push("Hook de Claude con tk start, por ruta fija (dentro de un comando compuesto)");
      else if (fix && settings) { writeFileSync(settings, fixable(text)); res.fixed.push(".claude/settings.json: el hook fija la ruta de tk, sin tocar el resto del comando"); }
      else res.warnings.push(`.claude/settings.json: el hook llama a tk sin pasar por ${tkBin}; tk doctor --fix lo reescribe`);
    }
    else res.warnings.push(text ? ".claude/settings.json sin hook de tk start: añádelo a mano si quieres el brief automático" : "Falta .claude/settings.json con el hook de tk start");
  }
  if (agentes.includes("hermes-agent")) {
    const hermesTargets = lockSkills.filter((x) => trusted(catalog, x?.id) && x.scope === "proyecto" && (catalog.skills[x.id].origen === "propia"
      // una externa solo se enlaza si su copia canónica ES el contenido aprobado del catálogo (no lo que el lock del repo
      // dice de ella): --fix no legitima contenido de terceros ni sigue enlaces para dar por buena una copia
      || (x.estado === "instalada" && isApprovedLocalCopy(cwd, x, catalog.skills[x.id]))));
    for (const s of hermesTargets) {
      const link = insideOr(res, cwd, join(".hermes/skills", s.id)), target = `../../.agents/skills/${s.id}`;
      if (!link) continue;
      if (isLink(link, target)) continue;
      if (!exists(link) && fix) { mkdirSync(dirname(link), { recursive: true }); symlinkSync(target, link); res.fixed.push(`.hermes/skills/${s.id} enlazado`); }
      else if (!exists(link) && catalog.skills[s.id].origen === "externa") res.warnings.push(`.hermes/skills/${s.id} no existe: Hermes no verá la skill (tk doctor --fix la enlaza a la copia verificada)`);
      else res.errors.push(`.hermes/skills/${s.id} no enlaza a ${target}`);
    }
  }
  // Una activación interrumpida deja su reserva y su diario: se muestra, nunca se da por buena
  for (const [donde, base] of [["proyecto", cwd], ["máquina", home]]) {
    if (!base) continue;
    for (const t of findIncompleteTransactions(base)) {
      res.errors.push(`Activación interrumpida de ${t.id} (${donde}): ${t.lock}${t.problem ? ` (${t.problem})` : ""}${t.journal?.phase ? `, fase ${sanitizeOutput(t.journal.phase, 200)}` : ""}${t.backup ? `; la copia anterior está en ${t.backup}` : ""}. tk no certifica esa skill: revisa su carpeta y borra ${t.lock} cuando lo hayas resuelto`);
    }
  }
  if (!hasTk) res.warnings.push("`tk` no está en el PATH: los hooks no darán el brief (instálalo globalmente)");
  return res;
}

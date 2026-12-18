// Instalación aislada de una skill externa: ejecuta el `skills` 1.11.0 que viaja dentro del paquete
// en una carpeta temporal privada, con HOME y entorno propios, y comprueba lo recibido contra el
// catálogo aprobado (origen, commit, ruta, nombre, huella completa). No activa nada: entrega la
// carpeta verificada a external-activate.mjs, que es quien decide.
//
// Límite de seguridad: un HOME temporal no es un sandbox del sistema operativo. El instalador sigue
// siendo código que corre con tu usuario; lo que lo acota es que viaja fijado con el paquete (versión
// exacta + npm-shrinkwrap.json), que su resultado no se activa hasta casar con la huella aprobada y
// que no recibe tokens ni configuración tuyos. No se anuncia aislamiento absoluto.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, chmodSync, rmSync, readdirSync, lstatSync, readFileSync, existsSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative, isAbsolute } from "node:path";
import { inventoryExternalDirV1, validateExternalEntry, ExternalIntegrityError, isCanonicalId, isGithubRepo, isFullSha, isSafeSkillPath } from "./external-integrity.mjs";

export const SKILLS_VERSION = "1.11.0";
export const MIN_NODE = [22, 20, 0];
export const TIMEOUT_MS = 120_000;
export const MAX_OUTPUT = 1024 * 1024;
const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin", "/usr/local/bin", "/opt/homebrew/bin"];

export class StageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "StageError";
    this.code = code;
  }
}

// ── el binario ───────────────────────────────────────────────────────────────

export function checkNode(version = process.versions.node) {
  const v = String(version).split(".").map((n) => Number.parseInt(n, 10));
  let menor = false;
  for (let i = 0; i < MIN_NODE.length; i++) {
    if ((v[i] ?? 0) !== MIN_NODE[i]) { menor = (v[i] ?? 0) < MIN_NODE[i]; break; }
  }
  if (menor) throw new StageError("node-version", `Node ${version} es insuficiente: el instalador fijado exige >= ${MIN_NODE.join(".")}. No se descarga ninguna alternativa.`);
}

/**
 * Resuelve skills/bin/cli.mjs desde ESTE módulo (nunca del PATH ni del proyecto) y comprueba su versión.
 * @param {{ resolve?: (spec: string) => string }} [opts]
 */
export function resolveSkillsCli({ resolve = createRequire(import.meta.url).resolve } = {}) {
  let cli, pkgPath;
  try {
    cli = resolve("skills/bin/cli.mjs");
    pkgPath = resolve("skills/package.json");
  } catch (/** @type {any} */ e) {
    throw new StageError("installer-unavailable", `Instalador no disponible: falta skills@${SKILLS_VERSION} entre las dependencias de tk (${e.code ?? e.message}). Reinstala @manuelt15/toolkit; no se descarga otro.`);
  }
  let pkg;
  try { pkg = JSON.parse(readFileSync(pkgPath, "utf8")); } catch (e) {
    throw new StageError("installer-unavailable", `Instalador no disponible: no se puede leer ${pkgPath} (${e.code ?? e.message})`);
  }
  if (pkg?.name !== "skills" || pkg?.version !== SKILLS_VERSION) {
    throw new StageError("installer-version", `El instalador incluido es ${pkg?.name}@${pkg?.version}, no skills@${SKILLS_VERSION}. No se ejecuta.`);
  }
  if (dirname(dirname(cli)) !== dirname(pkgPath)) throw new StageError("installer-version", "El binario del instalador no está dentro de su paquete. No se ejecuta.");
  return { cli, version: pkg.version };
}

export const buildAddArgv = ({ execPath = process.execPath, cli, repo, revision, id }) => [
  execPath, cli, "add", `${repo}@${revision}`, "--skill", id, "--agent", "codex", "--copy", "--yes", "--no-config", "--no-gitignore", "--no-telemetry",
];

// ── el entorno: desde cero, nunca { ...process.env } ─────────────────────────
//
// Transporte: solo HTTPS y sin credenciales. skills 1.11.0 (dist/_chunks/git.mjs) reemplaza el entorno git y, ante un
// fallo de autenticación en una URL https de GitHub, reintenta con `gh repo clone` (l.548-590, el `gh` del PATH) y
// luego por SSH (l.754-767, con GIT_SSH_COMMAND de su propio entorno o `ssh -o BatchMode=yes`); además fuerza
// GIT_ALLOW_PROTOCOL con ssh (l.173), así que ese filtro no sirve. Lo que sí funciona con ese código:
//  · PATH propio con un único `git` (un envoltorio, writeGitWrapper): `gh` y `ssh` no existen para él (ENOENT → el reintento se salta);
//    el envoltorio impone GIT_ALLOW_PROTOCOL=https y GIT_PROTOCOL_FROM_USER=0 justo antes de ejecutar el git real, así que ni
//    la ruta de submódulos ni una redirección pueden salirse de HTTPS aunque skills pise la variable (l.173-174, 266-274, 727);
//  · GIT_SSH_COMMAND=false (builtin del shell): si llegase a intentarse SSH, falla sin usar ninguna identidad;
//  · GIT_CONFIG_COUNT/KEY/VALUE (los copia su gitEnvForOtherRepo): reescriben cualquier URL SSH de GitHub a https y
//    vacían credential.helper;
//  · sin SSH_AUTH_SOCK, GH_TOKEN, GITHUB_TOKEN ni HOME real (el entorno se construye desde cero).
const GIT_CONFIG = [
  ["credential.helper", ""],
  ["url.https://github.com/.insteadOf", "git@github.com:"],
  ["url.https://github.com/.insteadOf", "ssh://git@github.com/"],
  ["core.sshCommand", "false"],
];

/** Primer `git` ejecutable en los directorios del sistema (nunca el PATH del proceso ni del proyecto), o null. */
export function findGit({ systemPath = SYSTEM_PATH, exists = existsSync } = {}) {
  for (const d of systemPath) {
    const p = join(d, "git");
    if (exists(d) && exists(p)) return p;
  }
  return null;
}

/**
 * Crea `<binDir>/git`: un envoltorio que fija la política de protocolos de git y hace `exec` del git real (ruta absoluta).
 * skills 1.11.0 pisa GIT_ALLOW_PROTOCOL con https:http:ssh:git en cada llamada (dist/_chunks/git.mjs l.173-174, 266-274,
 * 727) y su ruta de submódulos acepta el mismo host sin exigir esquema; el envoltorio vuelve a imponerla DESPUÉS, justo
 * antes de ejecutar git, y los procesos hijos de git (los de los submódulos) heredan el entorno. Según la documentación
 * de git (git-config «protocol.allow»; git «GIT_ALLOW_PROTOCOL» y «GIT_PROTOCOL_FROM_USER»): GIT_ALLOW_PROTOCOL=https equivale a
 * protocol.allow=never con protocol.https.allow=always y manda sobre la configuración; GIT_PROTOCOL_FROM_USER=0
 * desactiva además los protocolos de política «user». Las redirecciones de http usan la misma política en curl, así que
 * una redirección a http, git o ssh se rechaza.
 */
export function writeGitWrapper(binDir, realGit) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const script = [
    "#!/bin/sh",
    "# tk: este git solo habla HTTPS (ver writeGitWrapper en src/external-stage.mjs)",
    "GIT_ALLOW_PROTOCOL=https",
    "GIT_PROTOCOL_FROM_USER=0",
    "export GIT_ALLOW_PROTOCOL GIT_PROTOCOL_FROM_USER",
    `exec ${q(realGit)} "$@"`,
    "",
  ].join("\n");
  const p = join(binDir, "git");
  writeFileSync(p, script, { mode: 0o755, flag: "wx" });
  chmodSync(p, 0o755);
  return p;
}

export function buildEnv(root) {
  return {
    HOME: join(root, "home"),
    TMPDIR: join(root, "tmp"),
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_CACHE_HOME: join(root, "cache"),
    SKILLS_NO_CONFIG: "1",
    DISABLE_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "https",
    GIT_SSH_COMMAND: "false",
    GIT_ASKPASS: "false",
    GIT_CONFIG_COUNT: String(GIT_CONFIG.length),
    ...Object.fromEntries(GIT_CONFIG.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])),
    PATH: join(root, "bin"),
  };
}

const ESC = String.fromCharCode(27), BEL = String.fromCharCode(7);
const RE_OSC = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g");
const RE_CSI = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g");
const RE_ESC = new RegExp(`${ESC}[@-Z\\\\-_]`, "g");
// Todo lo que no se ve o cambia cómo se ve: controles C0 y C1, formato (bidi, anchura cero, BOM, etiquetas Unicode),
// separadores de línea y de párrafo Unicode, uso privado y sustitutos sueltos. Quedan el salto de línea y el tabulador.
const RE_INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/gu;
// Texto de un tercero (su salida, los nombres de ficheros de su contenido, valores de su lock): sin secuencias de
// escape ni caracteres de control o invisibles de ningún tipo Unicode, y acotado.
export function sanitizeOutput(text, max = 2000) {
  const s = String(text ?? "").replace(RE_OSC, "").replace(RE_CSI, "").replace(RE_ESC, "")
    .replace(RE_INVISIBLE, (ch) => (ch === "\n" || ch === "\t" ? ch : ""));
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

// Diagnóstico de UNA línea: igual que sanitizeOutput pero además escapa \n y \t, para que un campo no confiable
// interpolado en un mensaje no pueda colar líneas sin prefijo en la salida.
export function sanitizeLine(text, max = 2000) {
  return sanitizeOutput(String(text ?? "").replaceAll("\n", "\\n").replaceAll("\t", "\\t"), max);
}

// ── el runner: el único sitio donde tk lanza un proceso ──────────────────────

/**
 * Único camino de ejecución de instaladores. Recibe una especificación { argv, cwd, env, timeoutMs, maxBuffer }
 * y devuelve { status, signal, error, timedOut, stdout, stderr }. Los tests inyectan otro runner.
 */
export function defaultRunner(spec) {
  const argv = Array.isArray(spec) ? spec : spec?.argv ?? [];
  // node --test define NODE_TEST_CONTEXT en los procesos de test: ahí nunca se lanza nada de verdad.
  // Va lo primero: antes de leer la especificación y antes de spawnSync, también en los caminos de error.
  if (process.env.NODE_TEST_CONTEXT) {
    throw Object.assign(new Error(`tk no ejecuta instaladores bajo los tests (${argv.join(" ")}): inyecta un runner`), { code: "TK_TEST_GUARD" });
  }
  if (Array.isArray(spec) || !spec?.env || !spec?.cwd) throw new Error("runner: sin entorno ni carpeta propios no se ejecuta nada (formato antiguo sin aprobar)");
  const r = /** @type {any} */ (spawnSync(argv[0], argv.slice(1), /** @type {any} */ ({
    cwd: spec.cwd, env: spec.env, shell: false, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
    timeout: spec.timeoutMs, killSignal: "SIGKILL", maxBuffer: spec.maxBuffer, detached: true, windowsHide: true,
  })));
  // detached: el proceso es líder de su grupo; se mata el grupo para que no sobreviva ningún descendiente
  if (r.pid) { try { process.kill(-r.pid, "SIGKILL"); } catch { /* ya no existe */ } }
  return {
    status: r.status, signal: r.signal, error: r.error ? { code: r.error.code, message: r.error.message } : null,
    timedOut: r.error?.code === "ETIMEDOUT", stdout: r.stdout ?? "", stderr: r.stderr ?? "",
  };
}

// ── verificación de lo recibido ──────────────────────────────────────────────

const normSource = (s) => String(s).trim().toLowerCase().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/+$/, "");
const names = (dir) => { try { return readdirSync(dir).sort(); } catch { return []; } };
const isRealDir = (p) => { try { const st = lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; } };

function readLock(work, entry) {
  const p = join(work, "skills-lock.json");
  let st;
  try { st = lstatSync(p); } catch { throw new StageError("lock-missing", "El instalador no dejó skills-lock.json: sin commit registrado no se activa nada."); }
  if (!st.isFile() || st.size > MAX_OUTPUT) throw new StageError("lock-invalid", "skills-lock.json no es un fichero normal o es demasiado grande");
  let lock;
  try { lock = JSON.parse(readFileSync(p, "utf8")); } catch { throw new StageError("lock-invalid", "skills-lock.json no es JSON válido"); }
  if (lock?.version !== 2 || typeof lock.skills !== "object" || lock.skills === null || Array.isArray(lock.skills)) {
    throw new StageError("lock-invalid", `skills-lock.json no es un lock de versión 2 (versión ${JSON.stringify(lock?.version)})`);
  }
  const keys = Object.keys(lock.skills);
  if (keys.length !== 1 || keys[0] !== entry.id) throw new StageError("lock-entry", `El lock debe tener una única entrada (${entry.id}) y trae: ${keys.map((k) => JSON.stringify(k)).join(", ") || "ninguna"}`);
  const l = lock.skills[entry.id];
  if (typeof l !== "object" || l === null) throw new StageError("lock-entry", `La entrada ${entry.id} del lock no es un objeto`);
  if (l.sourceType !== "github") throw new StageError("source-mismatch", `Tipo de origen distinto de github en el lock: ${JSON.stringify(l.sourceType)}`);
  if (typeof l.source !== "string" || normSource(l.source) !== entry.repo.toLowerCase()) throw new StageError("source-mismatch", `El origen del lock (${JSON.stringify(l.source)}) no es el aprobado (${entry.repo})`);
  if (l.commit !== entry.revision) throw new StageError("commit-mismatch", `El commit del lock (${JSON.stringify(l.commit)}) no es el aprobado (${entry.revision})`);
  if (l.ref !== undefined && l.ref !== entry.revision) throw new StageError("commit-mismatch", `La ref del lock (${JSON.stringify(l.ref)}) no es el commit aprobado`);
  if (l.skillPath !== entry.ruta) throw new StageError("path-mismatch", `La ruta del lock (${JSON.stringify(l.skillPath)}) no es la aprobada (${entry.ruta})`);
}

function checkLayout(work, id) {
  const top = names(work);
  const raros = top.filter((n) => n !== "skills-lock.json" && n !== ".agents");
  if (raros.length) throw new StageError("layout", `Contenido inesperado junto al lock: ${raros.join(", ")}`);
  const agents = join(work, ".agents");
  if (!isRealDir(agents)) throw new StageError("layout", `Falta .agents/skills/${id} en el resultado`);
  const a = names(agents).filter((n) => n !== "skills");
  if (a.length) throw new StageError("layout", `Contenido inesperado en .agents: ${a.join(", ")}`);
  const skills = join(agents, "skills");
  if (!isRealDir(skills)) throw new StageError("layout", `Falta .agents/skills/${id} en el resultado`);
  const otras = names(skills).filter((n) => n !== id);
  if (otras.length) throw new StageError("layout", `Contenido inesperado en .agents/skills: ${otras.join(", ")} (solo se autoriza ${id})`);
  const dir = join(skills, id);
  if (!isRealDir(dir)) throw new StageError("layout", `Falta la carpeta .agents/skills/${id} (o no es una carpeta real)`);
  return dir;
}

const isInside = (parent, child) => { const r = relative(parent, child); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };

/**
 * Prepara la skill en una carpeta temporal y comprueba origen, commit, ruta, nombre y estructura,
 * pero NO la compara con ninguna huella: devuelve la que ha calculado. Es el mismo camino que usa tk
 * (vía stageExternal) y el script de fijación (scripts/pin-external.mjs), que así calcula la huella con
 * exactamente el mismo instalador y el mismo entorno. NO activa nada.
 * @param {any} entry  { id, repo, revision, ruta }
 * @param {{ runner?: any, tmpBase?: string, cwd?: string | null, resolve?: any, nodeVersion?: string, execPath?: string, timeoutMs?: number, exists?: any, systemPath?: string[] }} [opts]
 * @returns {any} { ok: true, root, skillDir, hash, inventory, cleanup } | { ok: false, code, reason }
 *   Si falla, la carpeta temporal ya se ha borrado. Si va bien, quien llama debe llamar a cleanup().
 */
export function prepareExternal(entry, { runner = defaultRunner, tmpBase = tmpdir(), cwd = null, resolve, nodeVersion, execPath = process.execPath, timeoutMs = TIMEOUT_MS, exists, systemPath } = {}) {
  const fail = (code, reason) => ({ ok: false, code, reason });
  if (!isCanonicalId(entry?.id) || !isGithubRepo(entry?.repo) || !isFullSha(entry?.revision) || !isSafeSkillPath(entry?.ruta)) {
    return fail("not-approved", `${entry?.id}: id, repo, revisión (SHA completo) o ruta no válidos; no se ejecuta`);
  }
  let cli;
  try { checkNode(nodeVersion); cli = resolveSkillsCli(resolve ? { resolve } : {}).cli; } catch (e) {
    if (e instanceof StageError) return fail(e.code, e.message);
    throw e;
  }
  const git = findGit({ ...(systemPath ? { systemPath } : {}), ...(exists ? { exists } : {}) });
  if (!git) return fail("git-unavailable", `No se encuentra git en ${(systemPath ?? SYSTEM_PATH).join(", ")}: sin git no se puede descargar la revisión aprobada. No se usa ningún otro.`);

  let root = null;
  const cleanup = () => { if (root) { try { rmSync(root, { recursive: true, force: true }); } catch { /* ya no está */ } root = null; } };
  try {
    if (cwd && isInside(realpathSync(cwd), realpathSync(tmpBase))) return fail("unsafe-tmp", "La carpeta temporal no puede estar dentro del proyecto");
    root = mkdtempSync(join(tmpBase, "tk-ext-"));
    chmodSync(root, 0o700);
    for (const d of ["work", "home", "tmp", "config", "cache", "bin"]) { mkdirSync(join(root, d), { mode: 0o700 }); chmodSync(join(root, d), 0o700); }
    writeGitWrapper(join(root, "bin"), git); // lo único que hay en su PATH: sin gh ni ssh, y un git que solo habla HTTPS (ver buildEnv)
    const work = join(root, "work");

    const argv = buildAddArgv({ execPath, cli, repo: entry.repo, revision: entry.revision, id: entry.id });
    const r = runner({ argv, cwd: work, env: buildEnv(root), timeoutMs, maxBuffer: MAX_OUTPUT });

    if (r?.timedOut) throw new StageError("timeout", `El instalador superó el tiempo máximo (${Math.round(timeoutMs / 1000)} s) y se detuvo`);
    if (r?.error?.code === "ENOENT") throw new StageError("installer-unavailable", "Instalador no disponible: no se pudo lanzar el proceso");
    if (r?.error) throw new StageError("process", `El instalador no pudo ejecutarse (${sanitizeOutput(r.error.message, 200)})`);
    if (r?.status !== 0) {
      const motivo = sanitizeOutput(r?.stderr || r?.stdout, 300).trim().split("\n").slice(-3).join(" ");
      throw new StageError("process", r?.status === null ? "El instalador terminó por una señal" : `El instalador terminó con código ${r.status}${motivo ? `: ${motivo}` : ""}`);
    }

    readLock(work, entry);
    const skillDir = checkLayout(work, entry.id);
    const inventory = inventoryExternalDirV1(skillDir);
    return { ok: true, root, skillDir, hash: inventory.hash, inventory, cleanup };
  } catch (e) {
    cleanup();
    if (e?.code === "TK_TEST_GUARD") throw e;
    if (e instanceof StageError || e instanceof ExternalIntegrityError) return fail(e.code, sanitizeOutput(e.message, 600)); // lleva nombres del contenido de un tercero
    return fail("internal", `Error inesperado preparando la skill: ${sanitizeOutput(e?.message, 200)}`);
  }
}

/**
 * Prepara la skill y la verifica contra el catálogo aprobado: solo entradas automáticas con pins
 * completos, y solo si la huella recibida es exactamente `integridad`. NO activa nada.
 * @param {any} entry
 * @param {Parameters<typeof prepareExternal>[1]} [opts]
 * @returns {any} igual que prepareExternal
 */
export function stageExternal(entry, opts = {}) {
  const check = validateExternalEntry(entry, { strict: true });
  if (entry?.origen !== "externa" || !check.complete) return { ok: false, code: "not-approved", reason: `${entry?.id}: sin modo automático y pins completos y válidos en el catálogo; no se ejecuta` };
  const prepared = prepareExternal(entry, opts);
  if (!prepared.ok) return prepared;
  if (prepared.hash !== entry.integridad) {
    prepared.cleanup();
    return { ok: false, code: "hash-mismatch", reason: `La huella recibida (${prepared.hash}) no coincide con la aprobada (${entry.integridad})` };
  }
  return prepared;
}

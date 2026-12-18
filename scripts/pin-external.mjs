#!/usr/bin/env node
// Preparación de fijaciones de skills externas. Herramienta de mantenimiento: NO viaja en el paquete npm
// (scripts/ no está en "files") y tk no la puede invocar. La ejecuta el padre, con red y sin credenciales
// de producción, y sus propuestas las revisa una persona antes de que `--apply` las escriba.
//
//   node scripts/pin-external.mjs --id <id> [--revision <SHA>] --propose
//   node scripts/pin-external.mjs --all --propose --out <carpeta>
//   node scripts/pin-external.mjs --apply <propuesta.json>
//   node scripts/pin-external.mjs --check [--estricto]
//
// Un script puede calcular una huella; no puede decidir que lo recibido sea de fiar. Por eso --propose
// nunca escribe el catálogo y --apply exige una aprobación humana anotada en la propuesta (y, si la
// revisión es reforzada, del CISO o de Manuel). La huella sale del MISMO módulo de preparación aislada
// que usa tk al instalar (src/external-stage.mjs): mismo instalador fijado, mismo entorno, misma verificación.
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, realpathSync, existsSync, openSync, readSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build, errors as buildErrors, warnings as buildWarnings } from "./build-catalog.mjs";
import { prepareExternal, defaultRunner, buildEnv, SKILLS_VERSION } from "../src/external-stage.mjs";
import { isFullSha, isValidFingerprint, isSafeSkillPath, isCanonicalId, validateExternalEntry } from "../src/external-integrity.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
// Ids que entran siempre en revisión reforzada, con su motivo. Hoy ninguno: la única (una skill de diseño
// marcada de riesgo crítico por skills.sh) salió del catálogo.
const REFORZADA_IDS = /** @type {Record<string, string>} */ ({});
const APRUEBA_NORMAL = ["padre", "ciso", "manuel"];
const APRUEBA_REFORZADA = ["ciso", "manuel"];
const EXT_CODIGO = /\.(sh|bash|zsh|fish|py|rb|pl|js|mjs|cjs|ts|tsx|ps1|bat|cmd|exe|dll|so|dylib|wasm|jar)$/i;
const DIRS_EJECUTABLES = ["scripts", "bin", "hooks", "hook"];
const PATRONES = /** @type {[RegExp, string][]} */ ([
  [/\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z)?sh\b/i, "descarga y ejecuta un script remoto (curl | sh)"],
  [/\b(curl|wget|Invoke-WebRequest|iwr)\b/i, "descarga contenido de la red (curl/wget)"],
  [/https?:\/\/[^\s)'"]+\.(sh|exe|zip|tar\.gz|tgz|pkg|dmg|msi|whl)\b/i, "enlaza a un binario o script descargable"],
  [/\b(npx|bunx|pnpm dlx|yarn dlx|uvx|pipx run)\s+\S+/i, "ordena ejecutar código remoto (npx/dlx/uvx)"],
  [/\b(pip3?|npm|pnpm|yarn)\s+(install|i|add)\b/i, "ordena instalar paquetes"],
  [/\.env\b|~\/\.ssh|id_rsa|\.npmrc|keychain|AWS_SECRET|process\.env\.[A-Z_]*(KEY|SECRET|TOKEN)/i, "toca secretos o credenciales"],
  [/\b(puppeteer|playwright|selenium|chromium|headless|chrome)\b/i, "automatiza un navegador"],
  [/\bsudo\b|\bchmod\b|--dangerously|allowed-tools|bypassPermissions/i, "pide permisos elevados o salta protecciones"],
]);

// ── clasificación ────────────────────────────────────────────────────────────

/** Motivos de revisión reforzada que se ven solo en el inventario (los comprueba también --apply). */
export function classifyInventory(files, id) {
  const m = [];
  if (REFORZADA_IDS[id]) m.push(REFORZADA_IDS[id]);
  for (const f of files) {
    if (f.exec) m.push(`ejecutable: ${f.path}`);
    if (EXT_CODIGO.test(f.path)) m.push(`código: ${f.path}`);
    const dir = f.path.split("/").slice(0, -1);
    if (dir.some((d) => DIRS_EJECUTABLES.includes(d.toLowerCase()))) m.push(`carpeta de scripts o hooks: ${f.path}`);
  }
  return [...new Set(m)];
}

const leerInicio = (p, max) => { const fd = openSync(p, "r"); try { const b = Buffer.alloc(max); const n = readSync(fd, b, 0, max, 0); return b.subarray(0, n); } finally { closeSync(fd); } };

/** @returns {{ nivel: "normal" | "reforzada", motivos: string[] }} */
export function classifyContent(skillDir, inventory, id) {
  const motivos = classifyInventory(inventory.files, id);
  for (const f of inventory.files) {
    const buf = leerInicio(join(skillDir, f.path), Math.min(f.size, 1024 * 1024));
    if (buf.includes(0)) { motivos.push(`binario: ${f.path}`); continue; }
    const texto = buf.toString("utf8");
    for (const [re, desc] of PATRONES) if (re.test(texto)) motivos.push(`${desc}: ${f.path}`);
  }
  const unicos = [...new Set(motivos)];
  return { nivel: unicos.length ? "reforzada" : "normal", motivos: unicos };
}

// ── resolución de revisión (única parte que usa la red) ──────────────────────

export function resolveHead(repo, runner, tmpBase = tmpdir()) {
  const root = mkdtempSync(join(tmpBase, "tk-pin-head-"));
  try {
    for (const d of ["work", "home", "tmp", "config", "cache"]) mkdirSync(join(root, d));
    const r = runner({ argv: ["git", "ls-remote", `https://github.com/${repo}.git`, "HEAD"], cwd: join(root, "work"), env: buildEnv(root), timeoutMs: 60_000, maxBuffer: 1024 * 1024 });
    if (r?.status !== 0) throw new Error(`git ls-remote de ${repo} terminó con ${r?.status ?? "error"} ${r?.error?.message ?? ""}`.trim());
    return String(r.stdout).split("\n")[0].split("\t")[0].trim();
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// ── catálogo ─────────────────────────────────────────────────────────────────

function cargar(root, strict = false) {
  buildErrors.length = 0; buildWarnings.length = 0;
  let catalog = null;
  try { catalog = build(root, { strict }); } catch (e) { buildErrors.push(`no se pudo leer el catálogo: ${e.message}`); }
  return { catalog, errors: [...buildErrors], warnings: [...buildWarnings] };
}
const automaticas = (catalog) => Object.values(catalog.skills).filter((s) => s.origen === "externa" && s.modo === "automatica");

// ── propuesta ────────────────────────────────────────────────────────────────

function proponer(entry, revision, { runner, tmpBase, now }) {
  const prep = prepareExternal({ ...entry, revision }, { runner, tmpBase });
  if (!prep.ok) return { ok: false, reason: `${entry.id}: ${prep.reason}` };
  try {
    const clasificacion = classifyContent(prep.skillDir, prep.inventory, entry.id);
    const previa = { revision: entry.revision ?? null, integridad: entry.integridad ?? null };
    return {
      ok: true,
      proposal: {
        version: 1, id: entry.id, repo: entry.repo, revision, ruta: entry.ruta, integridad: prep.hash, instalador: `skills@${SKILLS_VERSION}`,
        clasificacion, inventario: prep.inventory.files,
        previa: { ...previa, cambia: previa.revision !== revision || previa.integridad !== prep.hash },
        arbolGit: "no inspeccionado por este script: revisar el árbol Git original (enlaces, submódulos, ejecutables) en el commit propuesto antes de aprobar",
        aprobacion: null, generado: now().toISOString(),
      },
    };
  } finally { prep.cleanup(); }
}

// ── aplicar ──────────────────────────────────────────────────────────────────

function editarEntrada(text, id, { ruta, revision, integridad, fecha }) {
  const l = text.split("\n");
  const i = l.findIndex((x) => x === `- id: ${id}`);
  if (i < 0) throw new Error(`no encuentro la entrada ${id} en skills.yaml`);
  let j = i + 1;
  while (j < l.length && l[j].startsWith("  ")) j++;
  const bloque = l.slice(i, j).filter((x) => !/^ {2}(revision|integridad):/.test(x));
  const r = bloque.findIndex((x) => /^ {2}ruta:/.test(x));
  if (r < 0) throw new Error(`la entrada ${id} no tiene ruta`);
  bloque[r] = `  ruta: ${ruta}`;
  bloque.splice(r + 1, 0, `  revision: "${revision}"`, `  integridad: "${integridad}"`);
  const v = bloque.findIndex((x) => /^ {2}verificado:/.test(x));
  if (v >= 0) bloque[v] = `  verificado: ${fecha}`; else bloque.push(`  verificado: ${fecha}`);
  return [...l.slice(0, i), ...bloque, ...l.slice(j)].join("\n");
}

export function validateProposal(p, catalog) {
  const e = [];
  if (p?.version !== 1) e.push("versión de propuesta desconocida");
  const entry = isCanonicalId(p?.id) && Object.hasOwn(catalog.skills, p.id) ? catalog.skills[p.id] : null;
  if (!entry || entry.origen !== "externa" || entry.modo !== "automatica") e.push(`${JSON.stringify(p?.id)} no es una automática del catálogo`);
  else if (p.repo !== entry.repo) e.push(`el repo de la propuesta (${p.repo}) no es el del catálogo (${entry.repo})`);
  if (!isFullSha(p?.revision)) e.push("revision no es un SHA completo válido");
  if (!isValidFingerprint(p?.integridad)) e.push("integridad no es sha256-v1-<64 hex> válida");
  if (!isSafeSkillPath(p?.ruta)) e.push("ruta insegura o que no termina en SKILL.md");
  if (!Array.isArray(p?.inventario) || !p.inventario.some((f) => f?.path === "SKILL.md")) e.push("el inventario no incluye SKILL.md");
  const a = p?.aprobacion;
  if (!a || typeof a !== "object") e.push("falta la aprobación humana (aprobacion: { por, fecha }): el script no decide qué es de fiar");
  else {
    if (!FECHA.test(String(a.fecha ?? ""))) e.push("la aprobación necesita fecha AAAA-MM-DD");
    if (!APRUEBA_NORMAL.includes(a.por)) e.push(`aprobacion.por debe ser ${APRUEBA_NORMAL.join(" | ")}`);
  }
  if (!["normal", "reforzada"].includes(p?.clasificacion?.nivel)) e.push("clasificacion.nivel debe ser normal o reforzada");
  // La clasificación no se puede rebajar a mano: lo que se ve en el inventario manda
  const minimos = Array.isArray(p?.inventario) ? classifyInventory(p.inventario.map((f) => ({ path: String(f?.path ?? ""), exec: f?.exec === true })), p?.id) : [];
  const nivel = p?.clasificacion?.nivel === "reforzada" || minimos.length ? "reforzada" : "normal";
  if (minimos.length && p?.clasificacion?.nivel !== "reforzada") e.push(`la clasificación dice normal pero el inventario exige revisión reforzada (${minimos[0]})`);
  if (nivel === "reforzada" && a && !APRUEBA_REFORZADA.includes(a.por)) e.push("revisión reforzada: solo la puede aprobar el ciso o manuel, no el padre");
  return e;
}

export function applyProposal({ root, proposal, log = /** @type {(l: string) => void} */ (() => {}) }) {
  const antes = cargar(root);
  if (antes.errors.length || !antes.catalog) return { errors: antes.errors };
  const errors = validateProposal(proposal, antes.catalog);
  if (errors.length) return { errors };
  const yamlPath = join(root, "catalogo", "skills.yaml");
  const original = readFileSync(yamlPath, "utf8");
  try {
    writeFileSync(yamlPath, editarEntrada(original, proposal.id, { ruta: proposal.ruta, revision: proposal.revision, integridad: proposal.integridad, fecha: proposal.aprobacion.fecha }));
    const despues = cargar(root);
    if (despues.errors.length || !despues.catalog) throw new Error(`el catálogo resultante no valida:\n  ${despues.errors.join("\n  ")}`);
    writeFileSync(join(root, "catalogo", "catalog.json"), JSON.stringify(despues.catalog, null, 2) + "\n");
  } catch (e) {
    writeFileSync(yamlPath, original);
    return { errors: [e.message] };
  }
  log(`pin-external: ${proposal.id} fijada en ${proposal.revision.slice(0, 7)} (${proposal.integridad.slice(0, 20)}…) aprobada por ${proposal.aprobacion.por}; catalog.json regenerado`);
  return { errors: [] };
}

// ── comprobación ─────────────────────────────────────────────────────────────

export function checkCoverage(root, { strict = false } = {}) {
  const { catalog, errors, warnings } = cargar(root, strict);
  const out = [];
  if (!catalog) return { errors, out };
  const auto = automaticas(catalog);
  const fijadas = auto.filter((s) => validateExternalEntry(s, { strict: true }).complete);
  for (const s of fijadas) if (!FECHA.test(String(s.verificado ?? ""))) errors.push(`skill ${s.id}: fijada sin fecha de verificación (verificado AAAA-MM-DD): falta la aprobación`);
  const manuales = Object.values(catalog.skills).filter((s) => s.origen === "externa" && s.modo === "manual");
  const json = JSON.stringify(catalog, null, 2) + "\n";
  const actual = existsSync(join(root, "catalogo", "catalog.json")) ? readFileSync(join(root, "catalogo", "catalog.json"), "utf8") : "";
  if (actual !== json) errors.push("catalog.json no está al día con skills.yaml (npm run build)");
  out.push(`pin-external: ${auto.length} automáticas: ${fijadas.length} fijadas, ${auto.length - fijadas.length} pendientes; ${manuales.length} manuales`);
  for (const w of warnings.filter((x) => !/sin fijar/.test(x))) out.push(`pin-external: aviso: ${w}`);
  const pend = auto.filter((s) => !fijadas.includes(s)).map((s) => s.id);
  if (pend.length) out.push(`pin-external: pendientes de fijar: ${pend.join(", ")}`);
  return { errors, out, pendientes: pend.length };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

const HELP = `Uso:
  node scripts/pin-external.mjs --id <id> [--revision <SHA>] --propose
  node scripts/pin-external.mjs --all --propose --out <carpeta>
  node scripts/pin-external.mjs --apply <propuesta.json>
  node scripts/pin-external.mjs --check [--estricto]`;

/** @returns {number} 0 bien · 1 fallo · 2 uso inválido */
export function main(argv, deps = {}) {
  const { root = ROOT, runner = defaultRunner, log = console.log, err = console.error, now = () => new Date(), tmpBase = tmpdir() } = deps;
  const resolver = deps.resolveHead ?? ((repo) => resolveHead(repo, runner, tmpBase));
  let v;
  try {
    v = parseArgs({ args: argv, strict: true, allowPositionals: false, options: {
      id: { type: "string" }, revision: { type: "string" }, all: { type: "boolean" }, propose: { type: "boolean" }, out: { type: "string" },
      apply: { type: "string" }, check: { type: "boolean" }, estricto: { type: "boolean" }, help: { type: "boolean", short: "h" },
    } }).values;
  } catch (e) { err(`${e.message}\n${HELP}`); return 2; }
  const uso = (m) => { err(`${m}\n${HELP}`); return 2; };
  const modos = [v.check, v.apply !== undefined, v.propose && (v.id !== undefined || v.all)].filter(Boolean).length;
  if (v.help) { log(HELP); return 0; }
  if (modos !== 1) return uso("Elige exactamente un modo: --id|--all con --propose, --apply o --check.");
  if (v.id !== undefined && v.all) return uso("--id y --all son excluyentes.");
  if (v.revision !== undefined && v.id === undefined) return uso("--revision solo va con --id.");
  if (v.estricto && !v.check) return uso("--estricto solo va con --check.");
  if (v.all && !v.out) return uso("--all --propose necesita --out <carpeta>.");
  if (v.out && !v.all && !v.id) return uso("--out solo va con --all o --id.");
  if (v.revision !== undefined && !isFullSha(v.revision)) return uso(`--revision tiene que ser un SHA de 40 hex completo (no rama, etiqueta ni abreviado): ${v.revision}`);

  if (v.check) {
    const r = checkCoverage(root, { strict: v.estricto });
    for (const l of r.out) log(l);
    if (v.estricto && r.pendientes) r.errors.push(`${r.pendientes} automáticas sin fijar (--estricto)`);
    if (r.errors.length) { err(`pin-external: ${r.errors.length} problema(s):\n  ${r.errors.join("\n  ")}`); return 1; }
    return 0;
  }

  if (v.apply !== undefined) {
    let proposal;
    try { proposal = JSON.parse(readFileSync(v.apply, "utf8")); } catch (e) { err(`pin-external: no se puede leer la propuesta ${v.apply}: ${e.code ?? e.message}`); return 1; }
    const r = applyProposal({ root, proposal, log });
    if (r.errors.length) { err(`pin-external: propuesta rechazada, no se ha tocado nada:\n  ${r.errors.join("\n  ")}`); return 1; }
    return 0;
  }

  const { catalog, errors } = cargar(root);
  if (!catalog || errors.length) { err(`pin-external: el catálogo no valida:\n  ${errors.join("\n  ")}`); return 1; }
  const candidatas = v.all ? automaticas(catalog) : [catalog.skills[v.id]].filter(Boolean);
  if (!v.all) {
    const e = Object.hasOwn(catalog.skills, v.id) ? catalog.skills[v.id] : null;
    if (!e || e.origen !== "externa" || e.modo !== "automatica") return uso(`${v.id} no es una automática del catálogo (solo se fijan las automáticas).`);
  }
  const heads = new Map();
  const head = (repo) => {
    if (!heads.has(repo)) heads.set(repo, resolver(repo));
    return heads.get(repo);
  };
  const fallos = [];
  let hechas = 0;
  if (v.all || v.out) mkdirSync(v.out, { recursive: true });
  for (const entry of candidatas) {
    let revision = v.revision;
    if (!revision) {
      try { revision = head(entry.repo); } catch (e) { if (e?.code === "TK_TEST_GUARD") throw e; fallos.push(`${entry.id}: no se pudo resolver la revisión de ${entry.repo}: ${e.message}`); continue; }
      if (!isFullSha(revision)) { fallos.push(`${entry.id}: el resolvedor no devolvió un SHA completo válido para ${entry.repo} (${JSON.stringify(revision)})`); continue; }
    }
    const r = proponer(entry, revision, { runner, tmpBase, now });
    if (!r.ok) { fallos.push(r.reason); continue; }
    hechas++;
    if (v.out) writeFileSync(join(v.out, `${entry.id}.json`), JSON.stringify(r.proposal, null, 2) + "\n");
    else log(JSON.stringify(r.proposal, null, 2));
  }
  if (v.all) log(`pin-external: ${hechas} propuestas escritas en ${v.out}; el catálogo no se ha modificado`);
  if (fallos.length) { err(`pin-external: ${fallos.length} sin propuesta:\n  ${fallos.join("\n  ")}`); return 1; }
  return 0;
}

const esPrincipal = process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
if (esPrincipal) process.exitCode = main(process.argv.slice(2));

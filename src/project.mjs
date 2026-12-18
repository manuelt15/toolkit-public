// Qué se escribe en el proyecto. buildOps es pura (decide), applyOps hace la E/S
// (con backup de lo que ya exista). Así el dry-run y los tests ven exactamente lo mismo.
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync, readFileSync, writeFileSync, mkdirSync, cpSync, readdirSync,
  renameSync, symlinkSync, readlinkSync, lstatSync, appendFileSync, realpathSync, statSync,
  unlinkSync, openSync, closeSync,
} from "node:fs";
import { join, dirname, basename, extname, relative, sep } from "node:path";

export const GITIGNORE = [".env*", "!.env.example", "node_modules/", ".DS_Store", "*.bak-toolkit-*"];

// Recordatorio de los proyectos con el módulo next-react (en el plan de tk y en el AGENTS.md).
// Next ya trae sus pautas para agentes, así que no hay skill de Next que instalar.
export const NEXT_RECORDATORIO = [
  "Next 16.3 o superior ya trae sus pautas para agentes: están en los docs incluidos y en el",
  "AGENTS.md y el CLAUDE.md que genera `next dev`. No hay skill que instalar para eso.",
];

// Hook de arranque de Claude Code: llama a ESTE tk por ruta absoluta. Resolver `tk` en el PATH
// deja que un paquete, un alias o una carpeta anterior en el PATH ejecute código en cada
// sesión. Si el binario ya no está (otra máquina, otra instalación), el hook calla y `tk
// doctor` avisa.
const shq = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);
export const hookCommand = (tkBin) => `[ -x ${shq(tkBin)} ] && ${shq(tkBin)} start || true`;

// Hash estable de una carpeta: ruta relativa + contenido de cada fichero, en orden.
// Los enlaces de dentro NO se siguen (un enlace a fuera metería ficheros ajenos en la huella y
// uno a un ancestro no terminaría): cuentan por su destino escrito, como un fichero más. Sin
// enlaces el formato es el de siempre, para que las huellas de los locks existentes sigan casando.
export function hashDir(dir) {
  // La raíz se comprueba antes de abrirla: un enlace (a fuera, a un ancestro) o un fichero no es una skill
  let raiz;
  try { raiz = lstatSync(dir); } catch (e) { throw new Error(`no se puede leer ${dir} (${e.code ?? e.message})`, { cause: e }); }
  if (raiz.isSymbolicLink()) throw new Error(`${dir} es un enlace simbólico: no se calcula la huella de lo que hay detrás`);
  if (!raiz.isDirectory()) throw new Error(`${dir} no es una carpeta`);
  const h = createHash("sha256");
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) h.update(relative(dir, p)).update("\0").update("symlink:" + readlinkSync(p)).update("\0");
      else if (st.isDirectory()) walk(p);
      else h.update(relative(dir, p)).update("\0").update(readFileSync(p)).update("\0");
    }
  };
  walk(dir);
  return "sha256-" + h.digest("hex").slice(0, 16);
}

export function agentsMd(config, catalog, version) {
  const skill = (id) => catalog.skills[id];
  const inProject = config.skills.filter((s) => s.scope === "proyecto").map((s) => ({ ...skill(s.id), estado: s.estado }));
  const fromGlobal = config.skills.filter((s) => s.scope === "global").map((s) => skill(s.id));
  const L = [];
  L.push(`<!-- toolkit:public v${version} -->`);
  L.push("## Flujo de sesión (obligatorio)");
  L.push("- Al empezar: ejecuta `tk start` y lee lo que imprime (si no tienes `tk`, lee");
  L.push("  `memory/MEMORY.md`). Lee `memory/pending.md` antes de proponer trabajo.");
  L.push("- Al terminar una sesión con cambios: skill `cierre`. Con `tk`: `tk close`, rellena los");
  L.push("  huecos que deja y `tk close --commit` (commit de memory/ sin push). No termines sin hacerlo.");
  L.push("- Una memoria es una foto del momento: comprueba ficheros y funciones contra el código antes");
  L.push("  de darlos por ciertos.");
  L.push("");
  L.push("## Skills de este proyecto");
  for (const s of inProject) L.push(`- \`${s.id}\`: ${s.para_que}${s.estado === "pendiente" ? " (pendiente de instalar: ver memory/pending.md)" : ""}`);
  if (fromGlobal.length) {
    L.push("");
    L.push(`Además, desde la instalación global de cada máquina: ${fromGlobal.map((s) => `\`${s.id}\``).join(", ")}.`);
  }
  if (config.modules.includes("diseno")) {
    L.push("");
    L.push("## Diseño");
    L.push("- No generes diseños genéricos de shadcn. Toda UI sale de `DESIGN.md`; si falta un token,");
    L.push("  pregunta en vez de inventarlo.");
    L.push("- shadcn sobre Radix: instala `shadcn@^4.23.0` como devDependency y ejecuta");
    L.push("  `npx shadcn init --base radix`. Nada de `@latest`: npx resolvería otra versión.");
    if (config.skills.some((s) => s.id === "diseno-propio")) {
      L.push("- Antes de la primera pantalla y al revisar UI: skill `diseno-propio` (y su checklist).");
    }
  }
  if (config.modules.includes("next-react")) {
    L.push("");
    L.push("## Next.js");
    L.push(`- ${NEXT_RECORDATORIO[0]}`);
    L.push(`  ${NEXT_RECORDATORIO[1]}`);
  }
  if (config.modules.length) {
    L.push("");
    L.push("## Módulos");
    L.push("Guía de cada módulo (qué incluye, decisiones, instalación y cumplimiento) en");
    L.push("`docs/toolkit/modulos/`. Léela antes de tocar esa parte.");
  }
  L.push("<!-- /toolkit:public -->");
  L.push("");
  if (config.profile?.block) {
    L.push(`<!-- toolkit:profile ${config.profile.nombre} -->`);
    L.push(config.profile.block);
    L.push("<!-- /toolkit:profile -->");
    L.push("");
  }
  L.push("<!-- toolkit:project -->");
  L.push("## Este proyecto");
  L.push(config.description?.trim() || "(describe aquí qué es y para quién)");
  L.push("");
  L.push(`- Arquitectura: ${catalog.architectures[config.architecture].title}`);
  L.push(`- Módulos: ${config.modules.join(", ") || "ninguno"}`);
  const opts = Object.entries(config.options ?? {});
  if (opts.length) L.push(`- Opciones: ${opts.map(([k, v]) => `${k}=${v}`).join(", ")}`);
  L.push("- Memoria: `memory/`");
  L.push("<!-- /toolkit:project -->");
  return L.join("\n") + "\n";
}

// Línea de memory/pending.md de una externa sin instalar. Con revisión aprobada, el reintento es el
// comando seguro de tk (descarga, verifica y activa con permiso); sin ella, solo queda la vía manual.
export function pendingInstallLine(id, comando, pinned) {
  return pinned
    ? `- Instalar la skill \`${id}\`: \`${comando}\` (tk la descarga, la verifica contra el catálogo aprobado y la activa; el permiso lo das tú con --install)`
    : `- Instalar la skill \`${id}\`: \`${comando}\` (a mano; tk no ha verificado ese contenido)`;
}

const PENDING_ITEM = /^- (?:Instalar|Reintentar|Revisar) la skill `([^`]+)`/;

/**
 * Actualiza las líneas de skills externas de memory/pending.md: quita las de `drop` y sustituye por
 * `add` las de la misma skill (o las añade). Las líneas que no son de externas no se tocan.
 * @returns {boolean} true si escribió
 */
export function updateExternalPending(cwd, { drop = [], add = [] }) {
  const p = resolveInside(cwd, "memory/pending.md");
  if (!existsSync(p)) return false;
  const before = readFileSync(p, "utf8");
  const lines = before.split("\n");
  const idOf = (l) => l.match(PENDING_ITEM)?.[1];
  const dropIds = new Set(drop);
  const nuevas = [];
  for (const l of [...new Set(add)]) {
    const id = idOf(l);
    const i = id === undefined ? -1 : lines.findIndex((x) => idOf(x) === id);
    if (i >= 0) { lines[i] = l; dropIds.delete(id); } // la línea de esa skill se sustituye donde estaba
    else if (!lines.includes(l)) nuevas.push(l);
  }
  const kept = lines.filter((l) => !(idOf(l) !== undefined && dropIds.has(idOf(l))));
  const i = kept.indexOf("## ⏳ Abierto");
  const after = nuevas.length
    ? (i >= 0 ? [...kept.slice(0, i + 1), ...nuevas, ...kept.slice(i + 1)] : [...kept, ...nuevas, ""]).join("\n")
    : kept.join("\n");
  if (after === before) return false;
  writeFileSync(p, after);
  return true;
}

// toolkit.lock.json: lectura y escritura atómica (temporal + renombrado, siempre dentro del proyecto).
export function readLockFile(cwd) {
  const p = join(cwd, "toolkit.lock.json");
  if (!existsSync(p)) throw new Error("No hay toolkit.lock.json: este no es un proyecto montado con tk.");
  return JSON.parse(readFileSync(p, "utf8"));
}
export function writeLockAtomic(cwd, lock) {
  const p = resolveInside(cwd, "toolkit.lock.json");
  writeAtomicExclusive(p, JSON.stringify(lock, null, 2) + "\n");
}

/**
 * Escritura atómica: temporal EXCLUSIVO (`wx`: no sigue enlaces y falla si el nombre ya existe) con
 * sufijo aleatorio en la carpeta del destino, y rename. Si algo falla borra solo el temporal que
 * creó ella misma; si el nombre ya estaba ocupado no toca lo que hay (no es suyo).
 * Quien llama ya pasó el destino por resolveInside. `rand` solo se inyecta en los tests.
 */
export function writeAtomicExclusive(dest, content, { rand = () => randomBytes(6).toString("hex") } = {}) {
  const tmp = join(dirname(dest), `.${basename(dest)}.tmp-${process.pid}-${rand()}`);
  let creado = false;
  try {
    const fd = openSync(tmp, "wx"); // si falla aquí no hay temporal propio que limpiar
    creado = true;
    try { writeFileSync(fd, content); } finally { closeSync(fd); }
    renameSync(tmp, dest);
  } catch (e) {
    if (creado) { try { unlinkSync(tmp); } catch { /* ya no está */ } }
    throw e;
  }
}

/** Registro de una externa activada y verificada por tk (8.1): sin rutas locales ni instrucciones ejecutables. */
export function installedLockEntry(cat, result, installer) {
  return {
    id: cat.id, origen: "externa", scope: cat.scope, nivel: cat.nivel, repo: cat.repo, estado: "instalada",
    revision: result.revision, hash: result.hash, instalado: result.installedAt, gestor: "tk", instalador: installer,
  };
}

function pendingMd(config, catalog, root) {
  const tpl = readFileSync(join(root, "plantillas/memory/pending.md"), "utf8");
  const items = [];
  if (config.modules.includes("diseno")) {
    const origen = { file: "tu DESIGN.md", tokens: "tus tokens en `design/`", figma: "Figma", reference: "una referencia de getdesign.md" }[config.design?.kind] ?? "tu sistema de diseño";
    items.push(`- Completar \`DESIGN.md\` a partir de ${origen} antes de la primera pantalla.`);
  }
  for (const id of config.modules) items.push(`- Módulo \`${id}\`: ${catalog.modules[id].gives}. Pasos en \`docs/toolkit/modulos/${id}.md\`.`);
  if (config.skills.some((s) => s.id === "seguridad-rgpd")) items.push("- Revisar los puntos de `seguridad-rgpd` que aplican, antes de lanzar.");
  for (const s of config.skills.filter((x) => x.estado === "pendiente" && x.comando)) {
    items.push(pendingInstallLine(s.id, s.comando, s.pinned === true));
  }
  for (const t of config.manual ?? []) items.push(`- Paso manual: ${t}`);
  if (!config.identity) items.push("- Fijar la identidad de git del repo (`git config user.email ...`) antes del primer commit.");
  return tpl.replace("## ⏳ Abierto\n", `## ⏳ Abierto\n\n${items.join("\n")}\n`);
}

function designOps(config, root) {
  const tpl = readFileSync(join(root, "plantillas/DESIGN.md"), "utf8");
  const d = config.design ?? { kind: "reference" };
  if (d.kind === "file") return [{ type: "copyFile", path: "DESIGN.md", from: d.value }];
  const ops = [];
  let origen;
  if (d.kind === "tokens") {
    const dest = `design/tokens${extname(d.value) || ".txt"}`;
    ops.push({ type: "copyFile", path: dest, from: d.value });
    origen = `tokens en \`${dest}\` (pasarlos a las tablas de abajo)`;
  } else if (d.kind === "figma") {
    origen = `Figma: ${d.value}`;
  } else {
    origen = "pendiente: elegir con el usuario una referencia de getdesign.md y adaptarla";
  }
  ops.push({ type: "file", path: "DESIGN.md", content: tpl.replace(/^# DESIGN\.md\n/, `# DESIGN.md\n\n> **Origen de este proyecto:** ${origen}\n`) });
  return ops;
}

/** Lista de operaciones. No toca el disco salvo para leer plantillas del paquete. */
export function buildOps(config, catalog, { root, version, tkBin = undefined }) {
  if (!tkBin) throw new Error("buildOps necesita tkBin: el hook de Claude se escribe con la ruta absoluta de tk");
  const ops = [];
  ops.push({ type: "file", path: "AGENTS.md", content: agentsMd(config, catalog, version) });
  ops.push({ type: "file", path: "CLAUDE.md", content: "@AGENTS.md\n" });
  ops.push({ type: "file", path: "memory/MEMORY.md", content: readFileSync(join(root, "plantillas/memory/MEMORY.md"), "utf8").replace("(fecha de creación)", `(${config.date})`) });
  ops.push({ type: "file", path: "memory/pending.md", content: pendingMd(config, catalog, root) });
  ops.push({ type: "file", path: "memory/lessons.md", content: readFileSync(join(root, "plantillas/memory/lessons.md"), "utf8") });
  ops.push({ type: "file", path: "memory/topics/.gitkeep", content: "" });
  ops.push({ type: "file", path: "memory/handovers-archive/.gitkeep", content: "" });
  ops.push({ type: "lines", path: ".gitignore", lines: GITIGNORE });
  if (config.modules.includes("diseno")) ops.push(...designOps(config, root));
  for (const id of config.modules) {
    ops.push({ type: "copyFile", path: `docs/toolkit/modulos/${id}.md`, from: join(root, "modulos", id, "MODULO.md") });
  }

  const own = config.skills.filter((s) => s.scope === "proyecto" && catalog.skills[s.id].origen === "propia");
  for (const s of own) ops.push({ type: "copyDir", path: `.agents/skills/${s.id}`, from: join(root, "assets/skills", s.id) });
  // Claude lee .claude/skills: enlace relativo dentro del repo, viaja con él
  ops.push({ type: "symlink", path: ".claude/skills", target: "../.agents/skills" });
  // Claude Code: el brief llega solo al abrir sesión. Si ya hay settings, no se toca.
  ops.push({ type: "file", ifMissing: true, path: ".claude/settings.json", content: JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: hookCommand(tkBin) }] }] },
  }, null, 2) + "\n" });
  // Hermes lee .hermes/skills (una entrada por skill, como hace `npx skills`)
  if (config.agents.includes("hermes-agent")) {
    for (const s of own) ops.push({ type: "symlink", path: `.hermes/skills/${s.id}`, target: `../../.agents/skills/${s.id}` });
  }

  const lock = {
    toolkit: version,
    creado: config.date,
    arquitectura: config.architecture,
    modulos: config.modules,
    opciones: config.options ?? {},
    agentes: config.agents,
    perfil: config.profile?.nombre ?? null,
    git: config.identity ? { cuenta: config.identity.label, motivo: config.identityReason } : null,
    diseno: config.modules.includes("diseno") ? { origen: config.design?.kind ?? "reference" } : null,
    // Las skills globales no las instala tk: `execute` anota lo que hay en la máquina
    // (revisión del lock de `npx skills` y hash del contenido) para poder auditarlas luego.
    skills: config.skills.map((s) => {
      const c = catalog.skills[s.id];
      const base = { id: s.id, scope: s.scope, origen: c.origen, nivel: c.nivel };
      if (c.origen === "propia") return { ...base, version, hash: s.hash ?? hashDir(join(root, "assets/skills", s.id)) };
      return { ...base, repo: c.repo, estado: s.estado, revision: s.revision ?? null, hash: s.hash ?? null, instalado: s.instalado ?? null, ...(s.coincide ? { coincide: true } : {}) };
    }),
  };
  ops.push({ type: "file", path: "toolkit.lock.json", content: JSON.stringify(lock, null, 2) + "\n" });
  return ops;
}

function backup(abs, stamp) {
  const to = `${abs}.bak-toolkit-${stamp}`;
  renameSync(abs, to);
  return basename(to);
}

/** ¿La ruta real cae dentro de la raíz real? Compara cadenas, no toca el disco. */
export function isInside(root, real) {
  return real === root || real.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * Devuelve la ruta a escribir, después de resolver los enlaces que la atraviesan.
 * Si el destino no existe se resuelve el ancestro existente más cercano y se recompone.
 * Si la ruta real se sale de cwd, aborta: no hay excepciones ni forma de saltárselo.
 */
export function resolveInside(cwd, rel, { realpath = realpathSync } = {}) {
  const root = realpath(cwd);
  const abs = join(cwd, rel);
  let base = abs, tail = [];
  for (;;) {
    try {
      const real = join(realpath(base), ...tail);
      if (!isInside(root, real)) throw new Error(`${rel} sale del proyecto: su ruta real es ${real}, fuera de ${root}. No se escribe ahí.`);
      return abs;
    } catch (e) {
      // Solo se sube al padre si lo que falla es la existencia; un bloqueo se propaga tal cual
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
      // realpath da ENOENT también con un enlace roto: la escritura crearía su destino. Se rechaza
      let st = null;
      try { st = lstatSync(base); } catch { /* no existe de verdad: se sube al padre */ }
      if (st?.isSymbolicLink()) throw new Error(`${rel} atraviesa un enlace roto (${base}). No se escribe ahí.`, { cause: e });
      const parent = dirname(base);
      if (parent === base) throw new Error(`${rel} no se puede resolver dentro de ${root}. No se escribe ahí.`, { cause: e });
      tail = [basename(base), ...tail];
      base = parent;
    }
  }
}

/** Aplica las operaciones en cwd. Devuelve líneas de informe. Con dryRun no escribe nada. */
export function applyOps(cwd, ops, { dryRun = false, stamp }) {
  const report = [];
  const say = (sym, path, note = "") => report.push(`  ${sym} ${path}${note ? `  (${note})` : ""}`);
  // Se resuelven todas las rutas antes de escribir nada: o el proyecto entero o nada
  const destinos = ops.map((op) => resolveInside(cwd, op.path));
  // Y se leen todos los orígenes: un origen ilegible falla aquí, no con medio proyecto ya escrito.
  // Límite: un fallo de disco o permisos DURANTE la escritura sigue dejando lo ya escrito (no hay rollback);
  // los ficheros reemplazados conservan su copia .bak-toolkit-*.
  const origenes = ops.map((op) => {
    try {
      if (op.type === "copyFile") return readFileSync(op.from);
      if (op.type === "copyDir" && !statSync(op.from).isDirectory()) throw new Error("no es una carpeta");
    } catch (e) {
      throw new Error(`${op.path}: no se puede leer el origen ${op.from} (${e.code ?? e.message}). No se escribe nada.`, { cause: e });
    }
    return null;
  });
  for (const [i, op] of ops.entries()) {
    const abs = destinos[i];
    const exists = existsSync(abs) || (() => { try { lstatSync(abs); return true; } catch { return false; } })();
    if (op.type === "lines") {
      const current = existsSync(abs) ? readFileSync(abs, "utf8").split("\n") : [];
      const missing = op.lines.filter((l) => !current.includes(l));
      if (!missing.length) { say("=", op.path); continue; }
      say(exists ? "~" : "+", op.path, exists ? `añade ${missing.length} línea(s)` : "");
      if (!dryRun) {
        const sep = exists && current.at(-1) !== "" ? "\n" : "";
        appendFileSync(abs, sep + missing.join("\n") + "\n");
      }
      continue;
    }
    if (op.type === "symlink") {
      if (exists) {
        const same = lstatSync(abs).isSymbolicLink() && readlinkSync(abs) === op.target;
        say(same ? "=" : "!", op.path, same ? "" : "ya existe y no es el enlace esperado: no se toca");
        continue;
      }
      say("+", op.path, `enlace a ${op.target}`);
      if (!dryRun) { mkdirSync(dirname(abs), { recursive: true }); symlinkSync(op.target, abs); }
      continue;
    }
    if (op.type === "copyDir") {
      if (exists) {
        say("↻", op.path, dryRun ? "se guardaría copia" : `copia en ${backup(abs, stamp)}`);
      } else say("+", op.path);
      if (!dryRun) { mkdirSync(dirname(abs), { recursive: true }); cpSync(op.from, abs, { recursive: true }); }
      continue;
    }
    const content = op.type === "copyFile" ? origenes[i] : Buffer.from(op.content);
    if (exists && readFileSync(abs).equals(content)) { say("=", op.path); continue; }
    if (exists && op.ifMissing) { say("!", op.path, "ya existe: no se toca; añade el hook a mano si lo quieres"); continue; }
    if (exists) say("↻", op.path, dryRun ? "se guardaría copia" : `copia en ${backup(abs, stamp)}`);
    else say("+", op.path);
    if (!dryRun) { mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, content); }
  }
  return report;
}

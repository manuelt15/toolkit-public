// Mantenimiento de un proyecto ya montado: `tk skills` (catálogo con estado y add) y
// `tk doctor` (lock contra disco; --fix repara lo local). Todo parte de toolkit.lock.json.
import { existsSync, readFileSync, writeFileSync, mkdirSync, cpSync, symlinkSync, lstatSync, readlinkSync, rmSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { agentsMd, hashDir, resolveInside, hookCommand } from "./project.mjs";
import { externalSteps, runSteps, runApproved, knownAgents } from "./external.mjs";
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
const writeLock = (cwd, lock) => writeFileSync(resolveInside(cwd, "toolkit.lock.json"), JSON.stringify(lock, null, 2) + "\n");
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
  writeFileSync(p, current.replace(re, fresh));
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

export function addSkill(cwd, id, { catalog, root, version, globalSkills = {}, consent = false, runner = undefined, log = console.log }) {
  const lock = readLock(cwd);
  const s = trusted(catalog, id) ? catalog.skills[id] : null;
  if (!s) throw new Error(`"${id}" no está en el catálogo. Mira \`tk skills\` o busca con la skill find-skills.`);
  const prev = lock.skills.find((x) => x.id === id);
  if (prev?.scope === "proyecto" && (prev.origen === "propia" ? hasSkillMd(cwd, id) : prev.estado === "instalada")) {
    log(`= ${id} ya está en el proyecto.`);
    return { changed: false };
  }
  if (s.aviso) log(`! aviso de ${id}: ${s.aviso}`);
  if (hasUsableCopy(globalSkills[id])) log(`· ${id} ya está en global (${globalSkills[id].dirs.join(", ")}); se añade también al proyecto, para que viaje con el repo.`);

  let entry;
  if (s.origen === "propia") {
    const dest = resolveInside(cwd, join(".agents/skills", id));
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(root, "assets/skills", id), dest, { recursive: true });
    const hermes = resolveInside(cwd, join(".hermes/skills", id));
    if ((lock.agentes ?? []).includes("hermes-agent") && !exists(hermes)) {
      mkdirSync(dirname(hermes), { recursive: true });
      symlinkSync(`../../.agents/skills/${id}`, hermes);
    }
    entry = { id, scope: "proyecto", origen: "propia", nivel: s.nivel, version, hash: hashDir(join(root, "assets/skills", id)) };
    log(`+ .agents/skills/${id}`);
  } else {
    // tk no ejecuta instaladores de terceros: la externa queda pendiente, como instalación manual
    const steps = externalSteps(catalog, [{ id }], lock.agentes ?? []);
    const run = steps.filter((x) => x.kind === "run");
    runApproved(steps, { cwd, runner });
    if (run.length && consent) log("! --install ya no ejecuta instaladores de terceros: instálala a mano.");
    for (const m of steps.filter((x) => x.kind === "manual")) { log(`· paso manual: ${m.text}`); appendPending(cwd, `- Paso manual: ${m.text}`); }
    for (const r of run) {
      log(`· instalación manual (tk no la ejecuta ni ha verificado ese contenido): ${r.text}`);
      appendPending(cwd, `- Instalar la skill \`${id}\`: \`${r.text}\` (a mano; tk no ha verificado ese contenido)`);
    }
    entry = { id, scope: s.scope, origen: "externa", nivel: s.nivel, repo: s.repo, estado: "pendiente", revision: null, instalado: null };
    log(`… ${id} queda pendiente de instalación manual (apuntada en memory/pending.md)`);
  }
  lock.skills = [...lock.skills.filter((x) => x.id !== id), entry];
  writeLock(cwd, lock);
  const warn = refreshAgentsPublic(cwd, lock, catalog, version);
  if (warn) log(`! ${warn}`);
  return { changed: true, entry };
}

// Quita una skill del proyecto. Las incluidas y obligatorias no se quitan (son el flujo).
export function removeSkill(cwd, id, { catalog, version, consent = false, runner = undefined, log = console.log }) {
  const lock = readLock(cwd);
  const s = trusted(catalog, id) ? catalog.skills[id] : null;
  if (!s) throw new Error(`"${id}" no está en el catálogo.`);
  const prev = lock.skills.find((x) => x.id === id);
  if (!prev) { log(`= ${id} no está en este proyecto.`); return { changed: false }; }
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
    if (prev.estado !== "pendiente") log(`! ${id} sigue instalada en la máquina (global); tk no la desinstala. Para quitarla a mano: npx skills remove ${id} -g -y`);
  } else if (prev.estado === "instalada") {
    // La instaló `npx skills`: la quita la misma herramienta (también sus enlaces por agente)
    const argv = ["npx", "skills", "remove", id, "-y"];
    if (!consent) {
      log(`· comando (no ejecutado, usa --install todos): ${argv.join(" ")}`);
      return { changed: false };
    }
    const [r] = runSteps([{ id, kind: "run", argv, text: argv.join(" ") }], { cwd, runner });
    if (!r.ok) throw new Error(`Falló: ${argv.join(" ")}`);
  }
  lock.skills = lock.skills.filter((x) => x.id !== id);
  writeLock(cwd, lock);
  const warn = refreshAgentsPublic(cwd, lock, catalog, version);
  if (warn) log(`! ${warn}`);
  log(`- ${id} quitada del proyecto`);
  return { changed: true };
}

function appendPending(cwd, line) {
  const p = resolveInside(cwd, "memory/pending.md");
  if (!existsSync(p)) return;
  const t = readFileSync(p, "utf8");
  if (t.includes(line)) return;
  writeFileSync(p, t.includes("## ⏳ Abierto\n") ? t.replace("## ⏳ Abierto\n", `## ⏳ Abierto\n${line}\n`) : t + `\n${line}\n`);
}

// ── tk doctor ───────────────────────────────────────────────────────────────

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

/**
 * Deja el comando sin arrancar tk, conservando lo que hubiera alrededor (`cd`, `&& ./notify.sh`).
 * Devuelve null si el comando era solo el arranque: ahí no hay nada que conservar y se descarta.
 */
export function neutralizarTk(command) {
  const whole = command.trim();
  if (TK_START.test(whole) || TK_WRAPPED.test(whole)) return null;
  return sustituirArranque(command, "true");
}

export function doctor(cwd, { catalog, root, version, fix = false, hasTk = true, tkBin = null, home = null, globalSkills = null }) {
  const res = { errors: [], warnings: [], fixed: [], ok: [] };
  let lock;
  try { lock = readLock(cwd); } catch (e) { res.errors.push(e.message); return res; }

  const agentsPath = join(cwd, "AGENTS.md");
  const agents = existsSync(agentsPath) ? readFileSync(agentsPath, "utf8") : "";
  if (/<!-- toolkit:public[^>]*-->[\s\S]*<!-- \/toolkit:public -->/.test(agents)) res.ok.push("AGENTS.md con el bloque del toolkit");
  else res.errors.push("AGENTS.md no tiene el bloque <!-- toolkit:public --> (el flujo de sesión no llega a los agentes)");

  if (lock.perfil && !new RegExp(`<!-- toolkit:profile ${String(lock.perfil).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} -->`).test(agents)) {
    res.warnings.push(`AGENTS.md no tiene el bloque del perfil ${lock.perfil}`);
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
  for (const s of lockSkills.filter((x) => trusted(catalog, x?.id))) {
    const cat = catalog.skills[s.id].scope;
    if (s.scope === cat || (s.scope === "global" && cat === "proyecto" && hasUsableCopy(globalSkills?.[s.id]))) continue;
    res.warnings.push(`Skill ${s.id}: el lock la anota como ${JSON.stringify(String(s.scope))} y el catálogo la tiene de ${cat}; se comprueba como de ${cat}`);
    declarado.set(s, s.scope);
    s.scope = cat;
  }
  for (const s of lockSkills.filter((x) => !trusted(catalog, x?.id))) {
    res.errors.push(`El lock nombra una skill que no está en el catálogo o con un id no válido: ${JSON.stringify(String(s?.id)).slice(0, 60)}. No se toca.`);
  }
  // Externas marcadas instaladas sin huella: tk no las instala ni las verifica (locks de antes).
  for (const s of lockSkills.filter((x) => trusted(catalog, x?.id) && catalog.skills[x.id].origen === "externa" && x.estado === "instalada" && !(typeof x.hash === "string" && x.hash))) {
    res.warnings.push(`Skill ${s.id}: el lock la da por instalada sin huella; no verificable (tk no instala ni verifica skills de terceros: revisa su contenido y, si hace falta, reinstálala a mano)`);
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
      else if (hashDir(dir) !== s.hash) res.warnings.push(`${s.id} cambió respecto a la versión instalada (editada a mano); doctor no la pisa`);
      else res.ok.push(`${s.id} intacta`);
      if (s.version && s.version !== version) res.warnings.push(`${s.id} es de tk ${s.version}; este tk es ${version}`);
    } else if (s.estado === "instalada" && !hasSkillMd(cwd, s.id)) {
      const step = externalSteps(catalog, [{ id: s.id }], lock.agentes ?? []).find((x) => x.kind === "run");
      res.errors.push(`Falta la skill ${s.id}, que el lock da por instalada${step ? `. Instalar a mano: ${step.text}` : ""}`);
    } else if (s.estado === "pendiente") {
      const step = externalSteps(catalog, [{ id: s.id }], lock.agentes ?? []).find((x) => x.kind === "run");
      res.warnings.push(`Skill ${s.id} pendiente de instalar a mano${step ? `: ${step.text}` : ""}`);
    }
  }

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
    if (!home || typeof s.hash !== "string") continue;
    const malas = [];
    for (const rel of copias.dirs ?? []) {
      if ((copias.broken ?? []).includes(rel)) continue;
      const dir = join(home, rel.replace(/^~\//, ""), s.id);
      if (hashDir(dir) === s.hash) continue;
      malas.push(rel);
    }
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
              const resto = neutralizarTk(h.command);
              if (resto === null) { quitados++; return false; }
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
    for (const s of lockSkills.filter((x) => trusted(catalog, x?.id) && x.scope === "proyecto" && catalog.skills[x.id].origen === "propia")) {
      const link = insideOr(res, cwd, join(".hermes/skills", s.id)), target = `../../.agents/skills/${s.id}`;
      if (!link) continue;
      if (isLink(link, target)) continue;
      if (!exists(link) && fix) { mkdirSync(dirname(link), { recursive: true }); symlinkSync(target, link); res.fixed.push(`.hermes/skills/${s.id} enlazado`); }
      else res.errors.push(`.hermes/skills/${s.id} no enlaza a ${target}`);
    }
  }
  if (!hasTk) res.warnings.push("`tk` no está en el PATH: los hooks no darán el brief (instálalo globalmente)");
  return res;
}

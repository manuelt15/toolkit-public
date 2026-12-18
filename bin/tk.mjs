#!/usr/bin/env node
// CLI del toolkit (comando `tk`).
import { readFileSync, lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { detect, detectGlobalSkills } from "../src/detect.mjs";
import { detectIdentities, pickIdentity } from "../src/identity.mjs";
import { configFromFlags, execute, folderIsSafe } from "../src/new.mjs";
import { externalSteps } from "../src/external.mjs";
import { isInside } from "../src/project.mjs";
import { startBrief, close, commitClose } from "../src/session.mjs";
import { today } from "../src/new.mjs";
import { listSkills, addSkill, removeSkill, doctor } from "../src/maintain.mjs";
import { loadProfile, applyProfileToIdentities } from "../src/profile.mjs";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
// Ruta con la que se ha invocado este tk: el hook la escribe tal cual y llama a ESTE binario.
const TK_BIN = resolve(process.argv[1] ?? "tk");

const HELP = `Uso: tk [new|start|close] [opciones]

  tk start               brief de la sesión (lo lanza el hook al abrir el agente)
  tk close [--slug x]    lo mecánico del cierre: handover con huecos, índice, poda y checklist
  tk close --commit      commitea memory/ (sin push) si no quedan huecos sin rellenar
  tk skills              catálogo agrupado con estado (proyecto, global, pendiente)
  tk skills add <id>     añade una skill al proyecto (con --install todos ejecuta su comando)
  tk skills remove <id>  la quita del proyecto (las del flujo no se quitan)
  tk doctor [--fix] [--strict]  comprueba el proyecto contra el lock; --strict sale 1 si hay avisos

tk new:

Sin opciones y en una terminal: wizard interactivo.
Sin teclado (CI, VM, la skill nuevo-proyecto): --preset y --yes o --dry-run.

  --preset <id>          saas, landing, agente-ia, api, herramienta
  --modules <a,b>        módulos que añadir a los recomendados
  --option <mod=op>      opción de un módulo (datos=neon, ingenieria=mattpocock...)
  --skills <a,b>         skills opcionales que añadir
  --also-in-project <a,b>  skills que ya están en global y se quieren también en el proyecto
  --description <texto>  qué es el proyecto, en una frase
  --design <x>           ruta a DESIGN.md o tokens, enlace de Figma, o "reference"
  --git <email|cuenta>   identidad de git si hay varias (con perfil: personal, trabajo...)
  --profile <ruta>       perfil propio (por defecto TOOLKIT_PROFILE o ~/.config/tk/profile.json)
  --install <modo>       comandos de terceros: todos | proyecto | obligatorios | ninguno (por defecto ninguno)
  --dry-run              enseña lo que haría, sin escribir nada
  --yes                  aplica sin preguntar
  -h, --help
  -v, --version`;

function designFromFlag(v, cwd) {
  if (!v) return null;
  if (v === "reference") return { kind: "reference", value: null };
  if (/^https:\/\/(www\.)?figma\.com\//.test(v)) return { kind: "figma", value: v };
  const abs = resolve(cwd, v);
  // Se valida antes de escribir nada: tiene que existir, ser un fichero regular (ni carpeta ni enlace)
  // y estar dentro del proyecto. Sin terminal no hay a quién confirmar una ruta ajena, y no existe un
  // flag de consentimiento para ello: se rechaza.
  let st;
  try { st = lstatSync(abs); } catch (e) { throw new Error(`--design: no se puede leer ${abs} (${e.code ?? e.message}). No se escribe nada.`); }
  if (st.isSymbolicLink()) throw new Error(`--design: ${abs} es un enlace simbólico. Pasa el fichero real. No se escribe nada.`);
  if (!st.isFile()) throw new Error(`--design: ${abs} no es un fichero. No se escribe nada.`);
  const real = realpathSync(abs);
  if (!isInside(realpathSync(cwd), real)) throw new Error(`--design: ${real} está fuera del proyecto. Copia el fichero dentro de la carpeta del proyecto. No se escribe nada.`);
  return { kind: abs.endsWith(".md") ? "file" : "tokens", value: abs };
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      preset: { type: "string" },
      modules: { type: "string", default: "" },
      option: { type: "string", multiple: true, default: [] },
      skills: { type: "string", default: "" },
      "also-in-project": { type: "string", default: "" },
      description: { type: "string" },
      design: { type: "string" },
      git: { type: "string" },
      install: { type: "string", default: "ninguno" },
      "dry-run": { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
      slug: { type: "string" },
      commit: { type: "boolean", default: false },
      fix: { type: "boolean", default: false },
      strict: { type: "boolean", default: false },
      profile: { type: "string" },
    },
  });
  if (values.help) { console.log(HELP); return 0; }
  if (values.version) { console.log(VERSION); return 0; }
  const cmd = positionals[0] ?? "new";
  if (cmd === "start") {
    const brief = startBrief(process.cwd());
    if (brief) console.log(brief);
    return 0; // nunca falla: lo ejecuta un hook
  }
  if (cmd === "close") {
    if (values.commit) commitClose(process.cwd(), { today: today() });
    else close(process.cwd(), { slug: values.slug, today: today() });
    return 0;
  }
  if (cmd === "skills" || cmd === "doctor") {
    const cwd = process.cwd();
    const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo", "catalog.json"), "utf8"));
    const home = process.env.TOOLKIT_HOME ?? homedir();
    if (cmd === "skills") {
      const { globalSkills } = detect({ home, cwd });
      if (positionals[1] === "add") {
        const id = positionals[2];
        if (!id) { console.error("Uso: tk skills add <id>"); return 2; }
        addSkill(cwd, id, { catalog, root: ROOT, version: VERSION, globalSkills, consent: values.install === "todos" });
        return 0;
      }
      if (positionals[1] === "remove") {
        const id = positionals[2];
        if (!id) { console.error("Uso: tk skills remove <id>"); return 2; }
        removeSkill(cwd, id, { catalog, version: VERSION, consent: values.install === "todos" });
        return 0;
      }
      console.log(listSkills(catalog, { cwd, globalSkills }));
      return 0;
    }
    const hasTk = spawnSync("sh", ["-c", "command -v tk"], { stdio: "ignore" }).status === 0;
    const r = doctor(cwd, { catalog, root: ROOT, version: VERSION, fix: values.fix, hasTk, tkBin: TK_BIN, home, globalSkills: detectGlobalSkills(home) });
    for (const l of r.ok) console.log(`  ✓ ${l}`);
    for (const l of r.fixed) console.log(`  + ${l}`);
    for (const l of r.warnings) console.log(`  ! ${l}`);
    for (const l of r.errors) console.log(`  ✗ ${l}`);
    if (r.errors.length) console.log(`\n${r.errors.length} problema(s)${values.fix ? "" : ". Prueba tk doctor --fix"}`);
    else if (r.warnings.length) console.log(`\nSin errores; ${r.warnings.length} aviso(s) que revisar`);
    else console.log("\nTodo en orden");
    return r.errors.length || (values.strict && r.warnings.length) ? 1 : 0;
  }
  if (cmd !== "new") { console.error(`Comando desconocido: ${cmd}\n\n${HELP}`); return 2; }
  if (!["todos", "proyecto", "obligatorios", "ninguno"].includes(values.install)) { console.error("--install: todos | proyecto | obligatorios | ninguno"); return 2; }

  const cwd = process.cwd();
  if (!folderIsSafe(cwd)) { console.error("No se monta un proyecto en tu carpeta personal. Crea una carpeta para el proyecto."); return 2; }
  const home = process.env.TOOLKIT_HOME ?? homedir();
  const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo", "catalog.json"), "utf8"));
  const detected = detect({ home, cwd });
  const profile = loadProfile({ home, flag: values.profile });
  const ids = applyProfileToIdentities(detectIdentities({ home, cwd }), profile);
  if (profile) console.log(`Perfil: ${profile.nombre}`);
  const dryRun = values["dry-run"];
  const interactive = !values.yes && !dryRun && process.stdin.isTTY && process.stdout.isTTY;

  if (interactive) {
    const w = await import("../src/wizard.mjs");
    const config = await w.runWizard(catalog, detected, { detected: ids });
    config.profile = profile;
    const steps = externalSteps(catalog, config.skills, config.agents);
    const summary = [
      `Arquitectura: ${catalog.architectures[config.architecture].title}`,
      `Módulos: ${config.modules.join(", ") || "ninguno"}`,
      `Skills en el proyecto: ${config.skills.filter((s) => s.scope === "proyecto").map((s) => s.id).join(", ")}`,
      `Desde global: ${config.skills.filter((s) => s.usarGlobal).map((s) => s.id).join(", ") || "ninguna"}`,
      `Git: ${config.identity ? config.identity.label : "sin fijar"}`,
      `Escribe: AGENTS.md, CLAUDE.md, memory/, toolkit.lock.json, .agents/skills/${config.modules.includes("diseno") ? ", DESIGN.md" : ""}`,
    ].join("\n");
    if (!(await w.confirmApply(summary))) { w.outro("No se ha escrito nada."); return 0; }
    const consent = await w.askConsent(steps);
    execute(config, catalog, { cwd, root: ROOT, version: VERSION, dryRun: false, consent, tkBin: TK_BIN, home, globalSkills: detected.globalSkills });
    w.outro("Proyecto listo. Abre tu agente aquí: leerá AGENTS.md y memory/pending.md.");
    return 0;
  }

  if (!values.preset) { console.error(`Sin terminal interactiva hace falta --preset.\n\n${HELP}`); return 2; }
  if (!values.yes && !dryRun) { console.error("Añade --yes para aplicar o --dry-run para ver el plan."); return 2; }
  const identity = { chosen: pickIdentity(ids, values.git), reason: values.git ? "elegida con --git" : ids.reason };
  if (identity.chosen && !identity.chosen.name) identity.chosen = { ...identity.chosen, name: ids.candidates.find((c) => c.name)?.name ?? null };
  const config = configFromFlags(catalog, {
    preset: values.preset,
    modules: values.modules.split(",").filter(Boolean),
    options: Object.fromEntries(values.option.map((o) => o.split("="))),
    skills: values.skills.split(",").filter(Boolean),
    alsoInProject: values["also-in-project"].split(",").filter(Boolean),
    description: values.description,
    design: designFromFlag(values.design, cwd),
  }, detected, identity);
  config.profile = profile;
  console.log(`${dryRun ? "Plan (dry-run: no se escribe nada)" : "Aplicando"} en ${detected.folder.empty ? "carpeta vacía" : "carpeta con contenido"}:`);
  execute(config, catalog, { cwd, root: ROOT, version: VERSION, dryRun, consent: values.install, tkBin: TK_BIN, home, globalSkills: detected.globalSkills });
  return 0;
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});

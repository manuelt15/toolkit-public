#!/usr/bin/env node
// CLI del toolkit (comando `tk`).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, resolve, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { detect, detectGlobalSkills } from "../src/detect.mjs";
import { detectIdentities, pickIdentity } from "../src/identity.mjs";
import { configFromFlags, execute, folderIsSafe } from "../src/new.mjs";
import { externalSteps } from "../src/external.mjs";
import { parseInstall, describeConsent } from "../src/external-cli.mjs";
import { checkDesignFile, designKindOf } from "../src/design.mjs";
import { startBrief, close, commitClose } from "../src/session.mjs";
import { today } from "../src/new.mjs";
import { listSkills, addSkill, removeSkill, doctor, doctorExit } from "../src/maintain.mjs";
import { loadProfile, applyProfileToIdentities } from "../src/profile.mjs";
import { sanitizeLine } from "../src/external-stage.mjs";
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
  tk skills add <id>     añade una skill al proyecto; las externas aprobadas las instala y verifica tk con --install
  tk skills add <id> --reinstall --install proyecto   reemplaza una copia local distinta, conservando la anterior
  tk skills remove <id>  la quita del proyecto (las del flujo no se quitan; una global sigue en la máquina)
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
  --install <modo>       permiso para instalar skills de terceros: todos | proyecto | obligatorios | ninguno
                         (sin él, ninguno; --yes no concede permiso). tk muestra antes cada skill con su origen,
                         su commit y su comando, la descarga en una carpeta temporal, la verifica y solo entonces la activa
  --reinstall            con tk skills add: reemplaza una copia local distinta de la aprobada, conservando la anterior
                         (una global distinta nunca se sobrescribe); exige --install proyecto o todos
  --dry-run              enseña lo que haría, sin escribir ni descargar nada
  --yes                  aplica sin preguntar (no autoriza instalaciones de terceros: para eso, --install)
  -h, --help
  -v, --version`;

function designFromFlag(v, cwd) {
  if (!v) return null;
  if (v === "reference") return { kind: "reference", value: null };
  if (/^https:\/\/(www\.)?figma\.com\//.test(v)) return { kind: "figma", value: v };
  // Se valida antes de escribir nada. Quien pasa la ruta la consiente (aunque esté fuera del
  // proyecto), así que se enseña la ruta real que se copia.
  let r;
  const kind = designKindOf(v);
  try { r = checkDesignFile(v, cwd, kind); } catch (e) { throw new Error(`--design: ${e.message}. No se escribe nada.`, { cause: e }); }
  const destino = kind === "file" ? "DESIGN.md" : `design/tokens${extname(r.abs) || ".txt"}`;
  console.log(`Diseño: se copia ${r.real} a ${destino}`);
  return { kind, value: r.abs };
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
      install: { type: "string" },
      reinstall: { type: "boolean", default: false },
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
  // El permiso de instalar se valida antes de cualquier acción: un valor inválido no hace nada y sale 2
  const install = parseInstall(values.install);
  if (!install.ok) { console.error(install.message); return 2; }
  if (values.reinstall && !(cmd === "skills" && positionals[1] === "add")) { console.error("--reinstall solo vale con: tk skills add <id> --reinstall --install proyecto"); return 2; }
  if (values.reinstall && install.consent === "ninguno") { console.error("--reinstall reemplaza una copia (conservando la anterior) y exige permiso: --install proyecto | obligatorios | todos"); return 2; }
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
        if (!id) { console.error("Uso: tk skills add <id> [--install proyecto|todos|obligatorios] [--reinstall]"); return 2; }
        console.log(describeConsent(install));
        const r = addSkill(cwd, id, { catalog, root: ROOT, version: VERSION, globalSkills, home, consent: install.consent, reinstall: values.reinstall, dryRun: values["dry-run"] });
        return r.code ?? 0;
      }
      if (positionals[1] === "remove") {
        const id = positionals[2];
        if (!id) { console.error("Uso: tk skills remove <id>"); return 2; }
        const r = removeSkill(cwd, id, { catalog, version: VERSION, consent: install.consent });
        return r.code ?? 0;
      }
      console.log(listSkills(catalog, { cwd, globalSkills }));
      return 0;
    }
    const hasTk = spawnSync("sh", ["-c", "command -v tk"], { stdio: "ignore" }).status === 0;
    const r = doctor(cwd, { catalog, root: ROOT, version: VERSION, fix: values.fix, hasTk, tkBin: TK_BIN, home, globalSkills: detectGlobalSkills(home) });
    for (const l of r.ok) console.log(`  ✓ ${sanitizeLine(l, 4000)}`);
    for (const l of r.fixed) console.log(`  + ${sanitizeLine(l, 4000)}`);
    for (const l of r.warnings) console.log(`  ! ${sanitizeLine(l, 4000)}`);
    for (const l of r.errors) console.log(`  ✗ ${sanitizeLine(l, 4000)}`);
    if (r.errors.length) console.log(`\n${r.errors.length} problema(s)${values.fix ? "" : ". Prueba tk doctor --fix"}`);
    else if (r.warnings.length) console.log(`\nSin errores; ${r.warnings.length} aviso(s) que revisar`);
    else console.log("\nTodo en orden");
    return doctorExit(r, { strict: values.strict });
  }
  if (cmd !== "new") { console.error(`Comando desconocido: ${cmd}\n\n${HELP}`); return 2; }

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
    // Primero el plan completo (avisos, origen, commit y comando) y después la pregunta: Ninguno de inicio
    w.showPlan(steps, install.explicit ? install.consent : undefined);
    const consent = install.explicit ? install.consent : await w.askConsent(steps);
    const summary = [
      `Arquitectura: ${catalog.architectures[config.architecture].title}`,
      `Módulos: ${config.modules.join(", ") || "ninguno"}`,
      `Skills en el proyecto: ${config.skills.filter((s) => s.scope === "proyecto").map((s) => s.id).join(", ")}`,
      `Desde global: ${config.skills.filter((s) => s.usarGlobal).map((s) => s.id).join(", ") || "ninguna"}`,
      `Git: ${config.identity ? config.identity.label : "sin fijar"}`,
      `Instalaciones de terceros: ${consent}`,
      `Escribe: AGENTS.md, CLAUDE.md, memory/, toolkit.lock.json, .agents/skills/${config.modules.includes("diseno") ? ", DESIGN.md" : ""}`,
    ].join("\n");
    if (!(await w.confirmApply(summary))) { w.outro("No se ha escrito nada."); return 0; }
    const r = execute(config, catalog, { cwd, root: ROOT, version: VERSION, dryRun: false, consent, planShown: true, tkBin: TK_BIN, home, globalSkills: detected.globalSkills });
    w.outro(r.code ? "Proyecto listo, pero alguna instalación falló o chocó: revisa el resumen y memory/pending.md." : "Proyecto listo. Abre tu agente aquí: leerá AGENTS.md y memory/pending.md.");
    return r.code;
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
  console.log(describeConsent(install));
  const r = execute(config, catalog, { cwd, root: ROOT, version: VERSION, dryRun, consent: install.consent, tkBin: TK_BIN, home, globalSkills: detected.globalSkills });
  return r.code;
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});

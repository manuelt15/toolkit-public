// Ayudas compartidas de los tests de TP-1218-E4 (no acaba en .test.mjs: node --test no lo ejecuta).
// Todo con ficheros temporales reales; sin red y sin ningún instalador (los runners son falsos).
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { configFromFlags, execute } from "../src/new.mjs";
import { addSkill } from "../src/maintain.mjs";
import { detectGlobalSkills } from "../src/detect.mjs";
import { tmp, entradaAprobada, fakeRunner } from "./external-fixtures.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const MAINT = { root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk" };
export const NOW = () => new Date("2026-12-18T12:00:00.000Z");
export const quiet = () => {};
export const AGENTES = ["claude-code", "codex", "hermes-agent"];
export const leer = (p) => readFileSync(p, "utf8");

const real = JSON.parse(readFileSync(join(ROOT, "catalogo/catalog.json"), "utf8"));
for (const s of Object.values(real.skills)) if (s.modo === "automatica") { delete s.revision; delete s.integridad; }

/** Catálogo real con pins de fixture (huella calculada sobre ficheros de prueba) para esos ids. */
export function fx(ids, extra = /** @type {any} */ ({})) {
  const c = structuredClone(real);
  for (const id of ids) {
    const r = real.skills[id];
    const e = entradaAprobada({ id, repo: r.repo, ruta: r.ruta, scope: r.scope, nivel: extra[id]?.nivel ?? r.nivel, files: extra[id]?.files });
    c.skills[id] = { ...r, ...e };
  }
  return c;
}
/** Runner falso que sirve a varios ids (lee --skill del argv). */
export function runnerPara(catalog) {
  const calls = [];
  const r = (spec) => {
    calls.push(spec);
    const id = spec.argv[spec.argv.indexOf("--skill") + 1];
    return fakeRunner(catalog.skills[id])(spec);
  };
  r.calls = calls;
  return r;
}
const config = (catalog) => configFromFlags(catalog,
  { preset: "landing", modules: ["testing"], options: {}, skills: ["tdd"], alsoInProject: [], description: "Web de prueba", design: { kind: "reference" } },
  { agents: AGENTES, globalSkills: {} }, { chosen: null });
export const montar = (cwd, catalog, o = /** @type {any} */ ({})) => execute(config(catalog), catalog, { cwd, ...MAINT, dryRun: false, log: quiet, now: NOW, ...o });
export const agregar = (cwd, home, catalog, id, o = /** @type {any} */ ({})) => addSkill(cwd, id, { catalog, ...MAINT, globalSkills: {}, home, log: quiet, now: NOW, ...o });
export const mantener = (catalog, home, extra = {}) => ({ catalog, ...MAINT, home, globalSkills: detectGlobalSkills(home), ...extra });
export const lockDe = (cwd) => JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
export function tocarLock(cwd, id, parche) {
  const lock = lockDe(cwd);
  Object.assign(lock.skills.find((s) => s.id === id), parche);
  writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify(lock, null, 2) + "\n");
}
/** Proyecto montado con las externas pedidas en el catálogo; devuelve rutas. */
export function proyecto(ids = ["tdd"]) {
  const cat = fx(ids);
  const cwd = tmp("toolkit-e4-cwd-"), home = tmp("toolkit-e4-home-");
  montar(cwd, cat, { home });
  return { cat, cwd, home };
}

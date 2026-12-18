// TP-1218-E3: doctor y tk new no revientan cuando hashDir rechaza una raíz que es un enlace.
// Cada test llama a la función real con ficheros temporales reales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { detectGlobalSkills } from "../src/detect.mjs";
import { configFromFlags, execute } from "../src/new.mjs";
import { doctor } from "../src/maintain.mjs";
import { hashDir } from "../src/project.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo", "catalog.json"), "utf8"));
const tmp = () => mkdtempSync(join(tmpdir(), "toolkit-e3-"));
const ROOTS = { root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk" };
const MAINT = { catalog, ...ROOTS };
const quiet = () => {};

function conHumanizer(home, rel) {
  mkdirSync(join(home, rel, "humanizer"), { recursive: true });
  writeFileSync(join(home, rel, "humanizer/SKILL.md"), "v1\n");
}
const configGlobal = (home) => configFromFlags(
  catalog,
  { preset: "landing", modules: [], options: {}, skills: [], design: { kind: "reference" } },
  { agents: ["claude-code", "codex", "hermes-agent"], globalSkills: detectGlobalSkills(home) },
  { chosen: null },
);

// La copia de ~/.agents/skills pasa a ser un enlace a una carpeta real de otro sitio.
function enlazar(home, rel, id) {
  const real = tmp();
  writeFileSync(join(real, "SKILL.md"), "v1\n");
  const destino = join(home, rel, id);
  rmSync(destino, { recursive: true });
  symlinkSync(real, destino);
}

test("tk new: una copia global que es un enlace no revienta; el lock queda sin huella y se avisa", () => {
  const cwd = tmp(), home = tmp();
  conHumanizer(home, ".claude/skills");
  enlazar(home, ".claude/skills", "humanizer");
  const lineas = [];
  assert.doesNotThrow(() => execute(configGlobal(home), catalog, { cwd, ...ROOTS, home, globalSkills: detectGlobalSkills(home), dryRun: false, log: (l) => lineas.push(l) }));
  const lock = JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
  const h = lock.skills.find((s) => s.id === "humanizer");
  assert.equal(h.hash, null, "sin huella: no se calcula la de lo que hay detrás de un enlace");
  assert.ok(lineas.some((l) => /humanizer.*enlace simbólico/.test(l)), lineas.join("\n"));
});

test("doctor: una copia global con huella abreviada que es un enlace avisa de no verificable y no revienta", () => {
  const cwd = tmp(), home = tmp();
  conHumanizer(home, ".claude/skills");
  conHumanizer(home, ".agents/skills");
  execute(configGlobal(home), catalog, { cwd, ...ROOTS, home, globalSkills: detectGlobalSkills(home), dryRun: false, log: quiet });
  enlazar(home, ".agents/skills", "humanizer");
  const r = doctor(cwd, { ...MAINT, home, globalSkills: detectGlobalSkills(home) }); // si lanza, el test falla
  assert.ok(r.warnings.some((w) => /humanizer.*~\/\.agents\/skills.*enlace simbólico.*no verificable/.test(w)), r.warnings.join("\n"));
  assert.ok(!r.warnings.some((w) => /no coincide con el hash/.test(w) && /~\/\.agents\/skills/.test(w)), "un enlace no se da por copia distinta");
});

test("doctor: una skill propia del proyecto que es un enlace avisa de no verificable y no revienta", () => {
  const cwd = tmp();
  mkdirSync(join(cwd, "memory"));
  writeFileSync(join(cwd, "memory/MEMORY.md"), "# m\n");
  writeFileSync(join(cwd, "memory/pending.md"), "# p\n");
  writeFileSync(join(cwd, "AGENTS.md"), "<!-- toolkit:public v0 -->\nx\n<!-- /toolkit:public -->\n");
  const real = tmp();
  cpSync(join(ROOT, "assets/skills/cierre"), real, { recursive: true });
  mkdirSync(join(cwd, ".agents/skills"), { recursive: true });
  symlinkSync(real, join(cwd, ".agents/skills/cierre"));
  const hash = hashDir(join(ROOT, "assets/skills/cierre"));
  writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify({ arquitectura: "x", modulos: [], opciones: {}, agentes: [], skills: [{ id: "cierre", scope: "proyecto", origen: "propia", hash }] }));
  const r = doctor(cwd, MAINT); // si lanza, el test falla
  assert.ok(r.warnings.some((w) => /cierre.*enlace simbólico.*no verificable/.test(w)), r.warnings.join("\n"));
  assert.ok(!r.ok.some((l) => /cierre intacta/.test(l)), r.ok.join("\n"));
});

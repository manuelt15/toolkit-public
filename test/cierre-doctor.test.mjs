// Tanda TP-1218-B: tk doctor, hashDir, perfil y audit.sh. Cada test llama a la función real
// con ficheros temporales reales; ninguno lee el fuente para comparar texto.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { doctor } from "../src/maintain.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo", "catalog.json"), "utf8"));
const tmp = () => mkdtempSync(join(tmpdir(), "toolkit-cierre-doctor-"));
const MAINT = { catalog, root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk" };

// Proyecto mínimo con lock escrito a mano. `copias`: ids cuya carpeta se copia a .agents/skills.
function proyecto(skills, copias = []) {
  const cwd = tmp();
  mkdirSync(join(cwd, "memory"));
  writeFileSync(join(cwd, "memory/MEMORY.md"), "# m\n");
  writeFileSync(join(cwd, "memory/pending.md"), "# p\n");
  writeFileSync(join(cwd, "AGENTS.md"), "<!-- toolkit:public v0 -->\nx\n<!-- /toolkit:public -->\n");
  for (const id of copias) cpSync(join(ROOT, "assets/skills", id), join(cwd, ".agents/skills", id), { recursive: true });
  writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify({ arquitectura: "x", modulos: [], opciones: {}, agentes: [], skills }, null, 2));
  return cwd;
}

// ── 18-005: el ámbito sale del catálogo, no del lock ─────────────────────────

test("18-005: un lock que declara global una skill de proyecto se comprueba como de proyecto y avisa", () => {
  // cierre es de proyecto en el catálogo; el lock la declara global y la carpeta no existe
  const cwd = proyecto([{ id: "cierre", scope: "global", origen: "propia" }]);
  try {
    const r = doctor(cwd, { ...MAINT, home: tmp(), globalSkills: {} });
    assert.ok(r.errors.some((e) => /Falta la skill cierre/.test(e)), r.errors.join("\n"));
    assert.ok(r.warnings.some((w) => /cierre.*lock.*global.*catálogo.*proyecto/.test(w)), r.warnings.join("\n"));
  } finally { rmSync(cwd, { recursive: true }); }
});

test("18-005: una skill de proyecto que de verdad está en global sigue siendo válida, sin aviso", () => {
  const cwd = proyecto([{ id: "cierre", scope: "global", origen: "propia", estado: "global" }]);
  try {
    const r = doctor(cwd, { ...MAINT, home: tmp(), globalSkills: { cierre: { dirs: ["~/.claude/skills"] } } });
    assert.ok(!r.errors.some((e) => /cierre/.test(e)), r.errors.join("\n"));
    assert.ok(!r.warnings.some((w) => /cierre.*catálogo/.test(w)), r.warnings.join("\n"));
  } finally { rmSync(cwd, { recursive: true }); }
});

test("18-005: un lock que declara de proyecto una skill global del catálogo se comprueba como global y avisa", () => {
  // nuevo-proyecto es global en el catálogo; sin carpeta en .agents/skills no puede ser un error de proyecto
  const cwd = proyecto([{ id: "nuevo-proyecto", scope: "proyecto", origen: "propia" }]);
  try {
    const r = doctor(cwd, { ...MAINT, home: tmp(), globalSkills: {} });
    assert.ok(!r.errors.some((e) => /Falta la skill nuevo-proyecto en \.agents/.test(e)), r.errors.join("\n"));
    assert.ok(r.warnings.some((w) => /nuevo-proyecto.*lock.*proyecto.*catálogo.*global/.test(w)), r.warnings.join("\n"));
  } finally { rmSync(cwd, { recursive: true }); }
});

test("18-005: --fix no reescribe en el lock el ámbito que declaraba", () => {
  const cwd = proyecto([{ id: "nuevo-proyecto", scope: "proyecto", origen: "propia" }]);
  try {
    doctor(cwd, { ...MAINT, home: tmp(), globalSkills: {}, fix: true });
    const lock = JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
    assert.equal(lock.skills[0].scope, "proyecto");
    assert.match(lock.skills[0].hash ?? "", /^sha256-/, "el --fix sí rellena el hash");
  } finally { rmSync(cwd, { recursive: true }); }
});

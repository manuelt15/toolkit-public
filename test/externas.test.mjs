// Locks de antes y de ahora: una externa sin huella completa nunca sale en verde, y solo una huella completa de
// una copia intacta se comprueba. tk ya instala externas aprobadas (ver external-cli.test.mjs): aquí, el diagnóstico.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { configFromFlags, execute } from "../src/new.mjs";
import { doctor } from "../src/maintain.mjs";
import { hashExternalDirV1 } from "../src/external-integrity.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Estos tests miran el diagnóstico de doctor con un catálogo sin pins: parten de una copia del real sin
// revisión ni integridad (el real ya trae sus 24 fijadas; lo que dice eso lo fija external-catalog.test.mjs).
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo/catalog.json"), "utf8"));
for (const s of Object.values(catalog.skills)) if (s.modo === "automatica") { delete s.revision; delete s.integridad; }
const tmp = () => mkdtempSync(join(tmpdir(), "toolkit-test-"));
const quiet = () => {};
const SHA = "0123456789abcdef0123456789abcdef01234567";
const lockDe = (cwd) => JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
const montar = (cwd) => execute(configFromFlags(catalog,
  { preset: "landing", modules: ["testing"], options: {}, skills: ["tdd"], alsoInProject: [], description: "Web de prueba", design: { kind: "reference" } },
  { agents: ["claude-code", "codex", "hermes-agent"], globalSkills: {} }, { chosen: null }),
  catalog, { cwd, root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk", dryRun: false, log: quiet });

test("doctor avisa de una externa instalada sin huella (lock antiguo), con huella abreviada o sin aprobación, y solo la huella completa de una copia intacta quita el aviso de huella", () => {
  const cwd = tmp();
  montar(cwd);
  const p = join(cwd, "toolkit.lock.json");
  const lock = lockDe(cwd);
  const tdd = lock.skills.find((s) => s.id === "tdd");
  tdd.estado = "instalada";
  delete tdd.revision;
  delete tdd.instalado;
  mkdirSync(join(cwd, ".agents/skills/tdd"), { recursive: true });
  writeFileSync(join(cwd, ".agents/skills/tdd/SKILL.md"), "x\n");
  writeFileSync(p, JSON.stringify(lock));
  const r = doctor(cwd, { catalog, root: ROOT, version: "0.0.0-test" });
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.some((w) => /tdd.*no verificable/.test(w)), r.warnings.join("\n"));

  // Una revisión sola no es una huella: sigue sin ser verificable
  tdd.revision = SHA;
  writeFileSync(p, JSON.stringify(lock));
  assert.ok(doctor(cwd, { catalog, root: ROOT, version: "0.0.0-test" }).warnings.some((w) => /tdd.*no verificable/.test(w)));

  tdd.hash = "sha256-0123456789abcdef";
  writeFileSync(p, JSON.stringify(lock));
  // Una huella abreviada tampoco es una huella: sigue sin ser verificable (aviso propio de integridad)
  assert.ok(doctor(cwd, { catalog, root: ROOT, version: "0.0.0-test" }).warnings.some((w) => /Skill tdd: el lock anota una huella abreviada.*integridad no verificable/.test(w)));

  // Con la huella completa de la copia que hay en disco, ya sin avisos de huella; con el catálogo real (sin pins) queda el de revisión no reconocida
  tdd.hash = hashExternalDirV1(join(cwd, ".agents/skills/tdd"));
  writeFileSync(p, JSON.stringify(lock));
  const w = doctor(cwd, { catalog, root: ROOT, version: "0.0.0-test" }).warnings.filter((x) => /Skill tdd/.test(x));
  assert.ok(!w.some((x) => /no verificable/.test(x)), w.join("\n"));
  assert.ok(w.some((x) => /huella completa sin aprobación correspondiente.*revisión no reconocida/.test(x)), w.join("\n"));
});

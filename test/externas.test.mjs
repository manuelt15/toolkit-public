// El lock no da por verificada una externa sin huella. tk ya no instala externas (ver
// cierre-skills.test.mjs), así que solo queda el diagnóstico de locks de antes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { configFromFlags, execute } from "../src/new.mjs";
import { doctor } from "../src/maintain.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo/catalog.json"), "utf8"));
const tmp = () => mkdtempSync(join(tmpdir(), "toolkit-test-"));
const quiet = () => {};
const SHA = "0123456789abcdef0123456789abcdef01234567";
const lockDe = (cwd) => JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
const montar = (cwd) => execute(configFromFlags(catalog,
  { preset: "landing", modules: ["testing"], options: {}, skills: ["tdd"], alsoInProject: [], description: "Web de prueba", design: { kind: "reference" } },
  { agents: ["claude-code", "codex", "hermes-agent"], globalSkills: {} }, { chosen: null }),
  catalog, { cwd, root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk", dryRun: false, log: quiet });

test("doctor avisa de una externa instalada sin huella (lock antiguo), tenga o no revisión, y calla si la huella está", () => {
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
  assert.ok(!doctor(cwd, { catalog, root: ROOT, version: "0.0.0-test" }).warnings.some((w) => /tdd/.test(w)));
});

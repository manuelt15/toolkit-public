// TP-1218-2A-A: esquema y clasificación del catálogo. Sin red: build-catalog corre sobre copias
// del repo en temporales; el catálogo real se lee de catalogo/catalog.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, cpSync, symlinkSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { validateExternalEntry } from "../src/external-integrity.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo/catalog.json"), "utf8"));
const SHA = "5a6667828c196eb777dd1dc55189464b6f08a333";
const FP = "sha256-v1-a91ab30a5cd24333a3a798f0e746510a2ac6bd9126028b9e9d93a8d3efb8015c";

const GLOBALES = ["grill-me", "find-skills", "humanizer"];
const PROYECTO = [
  "systematic-debugging", "verification-before-completion", "finishing-a-development-branch",
  "shadcn", "design-taste-frontend", "emil-design-eng", "apple-design", "animation-vocabulary", "improve-animations", "find-animation-opportunities", "review-animations", "pick-ui-library",
  "mapcn", "next-best-practices", "vercel-react-best-practices",
  "better-auth-best-practices", "better-auth-security-best-practices", "organization-best-practices",
  "neon-postgres", "turso-db", "mongodb-connection", "mongodb-schema-design",
  "resend", "react-email", "email-best-practices", "tdd", "security-audit", "eve", "ai-sdk",
];
const MANUALES = ["stripe", "mattpocock-skills", "addyosmani-agent-skills", "playwright", "security-guidance", "graphify"];
const PROPIAS = ["cierre", "nuevo-proyecto", "seguridad-rgpd", "diseno-propio"];
const externas = Object.values(catalog.skills).filter((s) => s.origen === "externa");

test("las 38 externas están clasificadas: 3 automáticas globales, 29 de proyecto y 6 manuales", () => {
  assert.equal(externas.length, 38);
  assert.deepEqual(externas.filter((s) => s.modo === "automatica" && s.scope === "global").map((s) => s.id).sort(), [...GLOBALES].sort());
  assert.deepEqual(externas.filter((s) => s.modo === "automatica" && s.scope === "proyecto").map((s) => s.id).sort(), [...PROYECTO].sort());
  assert.deepEqual(externas.filter((s) => s.modo === "manual").map((s) => s.id).sort(), [...MANUALES].sort());
  assert.equal(externas.filter((s) => s.modo === "automatica").length, 32);
  assert.deepEqual(Object.values(catalog.skills).filter((s) => s.origen === "propia").map((s) => s.id).sort(), [...PROPIAS].sort());
});

test("cada externa pasa la validación compartida; las automáticas traen repo y ruta de SKILL.md", () => {
  for (const s of externas) {
    const r = validateExternalEntry(s);
    assert.deepEqual(r.errors, [], s.id);
    if (s.modo === "automatica") {
      assert.match(s.repo, /^[\w.-]+\/[\w.-]+$/, s.id);
      assert.match(s.ruta, /(^|\/)SKILL\.md$/, s.id);
    }
  }
});

test("ninguna automática tiene un pin a medias: o revisión e integridad completas y válidas, o ninguna de las dos", () => {
  for (const s of externas.filter((x) => x.modo === "automatica")) {
    const tiene = [s.revision, s.integridad].filter((v) => v !== undefined && v !== null);
    assert.ok(tiene.length === 0 || tiene.length === 2, `${s.id}: pin a medias`);
    if (tiene.length === 2) assert.equal(validateExternalEntry(s, { strict: true }).complete, true, s.id);
  }
});

test("las manuales nunca son ejecutables: motivo claro y ningún dato de instalación automática", () => {
  for (const id of MANUALES) {
    const s = catalog.skills[id];
    assert.ok(s.motivo_manual && s.motivo_manual.length > 15, id);
    for (const k of ["revision", "integridad", "ruta"]) assert.equal(s[k], undefined, `${id}.${k}`);
  }
});

test("las propias no llevan metadatos de instalación externa y design-taste-frontend sigue con su aviso de riesgo", () => {
  for (const id of PROPIAS) for (const k of ["modo", "revision", "integridad", "ruta", "motivo_manual", "repo", "instalar"]) assert.equal(catalog.skills[id][k] ?? null, null, `${id}.${k}`);
  assert.match(catalog.skills["design-taste-frontend"].aviso, /riesgo crítico/);
});

// ── build-catalog sobre copias del repo ──────────────────────────────────────

function copiar() {
  const dir = mkdtempSync(join(tmpdir(), "toolkit-ext-cat-"));
  for (const d of ["modulos", "arquitecturas", "catalogo", "assets", "scripts", "src"]) cpSync(join(ROOT, d), join(dir, d), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  return dir;
}
const correr = (dir, ...args) => spawnSync(process.execPath, [join(dir, "scripts/build-catalog.mjs"), ...args], { encoding: "utf8" });
const yamlDe = (dir) => join(dir, "catalogo/skills.yaml");
const cambiar = (dir, de, a) => {
  const t = readFileSync(yamlDe(dir), "utf8");
  assert.ok(t.includes(de), `el fixture no contiene: ${de}`);
  writeFileSync(yamlDe(dir), t.replace(de, a));
};

test("build-catalog --check sale 0 con avisos mientras faltan los pins, y los lista", () => {
  const r = correr(ROOT, "--check");
  assert.equal(r.status, 0, r.stderr);
  const salida = r.stdout + r.stderr;
  assert.match(salida, /32 automáticas sin fijar/);
  assert.match(salida, /pin-external/);
});

test("build-catalog --check --estricto sale distinto de 0 y lista las 32 automáticas sin fijar", () => {
  const r = correr(ROOT, "--check", "--estricto");
  assert.notEqual(r.status, 0);
  const ids = [...GLOBALES, ...PROYECTO];
  for (const id of ids) assert.match(r.stderr, new RegExp(`skill ${id}: automática sin fijar`), id);
  assert.equal((r.stderr.match(/automática sin fijar/g) ?? []).length, 32);
});

test("estricto: una automática con pins válidos deja de estar en la lista", () => {
  const dir = copiar();
  cambiar(dir, "  ruta: skills/systematic-debugging/SKILL.md\n", `  ruta: skills/systematic-debugging/SKILL.md\n  revision: ${SHA}\n  integridad: ${FP}\n`);
  const r = correr(dir, "--estricto");
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stderr, /skill systematic-debugging: automática sin fijar/);
  assert.equal((r.stderr.match(/automática sin fijar/g) ?? []).length, 31);
  const ok = correr(dir);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(readFileSync(join(dir, "catalogo/catalog.json"), "utf8")).skills["systematic-debugging"].integridad, FP, "el JSON generado lleva los pins");
  rmSync(dir, { recursive: true });
});

const MUTACIONES = /** @type {[string, string, string, RegExp][]} */ ([
  ["externa sin modo", "  modo: automatica\n  ruta: skills/engineering/tdd/SKILL.md\n", "  ruta: skills/engineering/tdd/SKILL.md\n", /tdd.*modo/],
  ["modo desconocido", "  modo: automatica\n  ruta: skills/engineering/tdd/SKILL.md\n", "  modo: semi\n  ruta: skills/engineering/tdd/SKILL.md\n", /tdd.*modo/],
  ["automática con repo que no es de GitHub", "  repo: vercel/eve\n", "  repo: docs.stripe.com\n", /eve.*owner\/repo/],
  ["automática con URL como repo", "  repo: vercel/eve\n", "  repo: https://github.com/vercel/eve\n", /eve.*owner\/repo/],
  ["SHA abreviado", "  ruta: skills/eve/SKILL.md\n", `  ruta: skills/eve/SKILL.md\n  revision: 5a66678\n  integridad: ${FP}\n`, /eve.*revision/],
  ["rama como revisión", "  ruta: skills/eve/SKILL.md\n", `  ruta: skills/eve/SKILL.md\n  revision: main\n  integridad: ${FP}\n`, /eve.*revision/],
  ["SHA nulo", "  ruta: skills/eve/SKILL.md\n", `  ruta: skills/eve/SKILL.md\n  revision: "${"0".repeat(40)}"\n  integridad: ${FP}\n`, /eve.*revision/],
  ["huella abreviada", "  ruta: skills/eve/SKILL.md\n", `  ruta: skills/eve/SKILL.md\n  revision: ${SHA}\n  integridad: sha256-1234567890abcdef\n`, /eve.*integridad/],
  ["huella con algoritmo desconocido", "  ruta: skills/eve/SKILL.md\n", `  ruta: skills/eve/SKILL.md\n  revision: ${SHA}\n  integridad: md5-v1-${"ab12".repeat(16)}\n`, /eve.*integridad/],
  ["pin a medias", "  ruta: skills/eve/SKILL.md\n", `  ruta: skills/eve/SKILL.md\n  revision: ${SHA}\n`, /eve.*pins incompletos/],
  ["ruta con ..", "  ruta: skills/eve/SKILL.md\n", "  ruta: ../skills/eve/SKILL.md\n", /eve.*ruta/],
  ["ruta que no termina en SKILL.md", "  ruta: skills/eve/SKILL.md\n", "  ruta: skills/eve/README.md\n", /eve.*ruta/],
  ["manual sin motivo", `  motivo_manual: "Instalación de un servidor MCP: contrato distinto al de una skill"\n`, "", /playwright.*motivo_manual/],
  ["manual con revisión (la haría ejecutable)", "  modo: manual\n  motivo_manual: \"Instalación de un servidor MCP", `  modo: manual\n  revision: ${SHA}\n  motivo_manual: "Instalación de un servidor MCP`, /playwright.*manual.*no puede/],
  ["propia con metadatos de externa", "- id: cierre\n", "- id: cierre\n  modo: automatica\n", /cierre.*propia/],
  ["id no canónico", "- id: ai-sdk\n", "- id: Ai_Sdk\n", /Ai_Sdk.*id/],
  ["origen desconocido", "- id: cierre\n  para_que: Deja handover, pendientes y lecciones para que la siguiente sesión sepa qué seguir\n  origen: propia\n", "- id: cierre\n  para_que: Deja handover, pendientes y lecciones para que la siguiente sesión sepa qué seguir\n  origen: mixta\n", /cierre.*origen/],
]);
for (const [nombre, de, a, esperado] of MUTACIONES) {
  test(`build-catalog rechaza: ${nombre}`, () => {
    const dir = copiar();
    cambiar(dir, de, a);
    const r = correr(dir);
    assert.notEqual(r.status, 0, "debía fallar");
    assert.match(r.stderr, esperado);
    rmSync(dir, { recursive: true });
  });
}

test("build-catalog rechaza un id repetido", () => {
  const dir = copiar();
  cambiar(dir, "- id: ai-sdk\n", "- id: eve\n");
  const r = correr(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /eve.*repetido/);
  rmSync(dir, { recursive: true });
});

test("--check detecta divergencia entre el YAML y el JSON generado", () => {
  const dir = copiar();
  const p = join(dir, "catalogo/catalog.json");
  writeFileSync(p, readFileSync(p, "utf8").replace('"modo": "manual"', '"modo": "automatica"'));
  const r = correr(dir, "--check");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no está al día/);
  rmSync(dir, { recursive: true });
});

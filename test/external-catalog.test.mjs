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
import { planSkills } from "../src/plan.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo/catalog.json"), "utf8"));
const SHA = "5a6667828c196eb777dd1dc55189464b6f08a333";
const FP = "sha256-v1-a91ab30a5cd24333a3a798f0e746510a2ac6bd9126028b9e9d93a8d3efb8015c";

const GLOBALES = ["grill-me", "find-skills", "humanizer"];
const PROYECTO = [
  "verification-before-completion", "finishing-a-development-branch",
  "emil-design-eng", "apple-design", "animation-vocabulary", "improve-animations", "find-animation-opportunities", "review-animations", "pick-ui-library",
  "mapcn", "vercel-react-best-practices",
  "better-auth-best-practices", "better-auth-security-best-practices", "organization-best-practices",
  "mongodb-connection", "mongodb-schema-design",
  "react-email", "email-best-practices", "tdd", "eve", "ai-sdk",
];
// Las 6 de siempre más las 6 que el CISO no aprueba para instalación automática (decisión de Manuel, 2026-12-18)
const MANUALES_DE_SIEMPRE = ["stripe", "mattpocock-skills", "addyosmani-agent-skills", "playwright", "security-guidance", "graphify"];
const MANUALES_NUEVAS = ["neon-postgres", "resend", "security-audit", "shadcn", "systematic-debugging", "turso-db"];
const MANUALES = [...MANUALES_DE_SIEMPRE, ...MANUALES_NUEVAS];
// Automáticas con aviso del CISO (campo `aviso`)
const CON_AVISO = ["ai-sdk", "better-auth-best-practices", "eve", "find-skills", "humanizer", "mapcn", "organization-best-practices", "react-email", "review-animations", "vercel-react-best-practices"];
const FUERA = ["next-best-practices", "design-taste-frontend"];
const PROPIAS = ["cierre", "nuevo-proyecto", "seguridad-rgpd", "diseno-propio"];
const externas = Object.values(catalog.skills).filter((s) => s.origen === "externa");

test("las 36 externas están clasificadas: 3 automáticas globales, 21 de proyecto y 12 manuales", () => {
  assert.equal(externas.length, 36);
  assert.deepEqual(externas.filter((s) => s.modo === "automatica" && s.scope === "global").map((s) => s.id).sort(), [...GLOBALES].sort());
  assert.deepEqual(externas.filter((s) => s.modo === "automatica" && s.scope === "proyecto").map((s) => s.id).sort(), [...PROYECTO].sort());
  assert.deepEqual(externas.filter((s) => s.modo === "manual").map((s) => s.id).sort(), [...MANUALES].sort());
  assert.equal(externas.filter((s) => s.modo === "automatica").length, 24);
  assert.deepEqual(Object.values(catalog.skills).filter((s) => s.origen === "propia").map((s) => s.id).sort(), [...PROPIAS].sort());
});

test("next-best-practices y design-taste-frontend ya no están en el catálogo", () => {
  for (const id of FUERA) assert.equal(Object.hasOwn(catalog.skills, id), false, id);
  for (const m of Object.values(catalog.modules)) for (const id of FUERA) assert.ok(!(m.skills ?? []).includes(id), `${m.id}: ${id}`);
});

test("las 24 automáticas están fijadas: revisión de 40 hex, huella completa y fecha de verificación", () => {
  const autos = externas.filter((s) => s.modo === "automatica");
  assert.equal(autos.length, 24);
  for (const s of autos) {
    assert.match(s.revision, /^[0-9a-f]{40}$/, s.id);
    assert.match(s.integridad, /^sha256-v1-[0-9a-f]{64}$/, s.id);
    assert.equal(validateExternalEntry(s, { strict: true }).complete, true, s.id);
    assert.match(String(s.verificado), /^\d{4}-\d{2}-\d{2}$/, s.id);
  }
  assert.equal(catalog.skills["find-skills"].revision, "97dc068369c333513f644050f39315cb745d73d4");
  assert.equal(catalog.skills.humanizer.revision, "a7d8ee075f06e624024beac0d4485b179a5e16ab");
});

test("avisos: exactamente las 10 automáticas con aviso del CISO lo llevan; el resto de automáticas no", () => {
  const autos = externas.filter((s) => s.modo === "automatica");
  assert.deepEqual(autos.filter((s) => s.aviso).map((s) => s.id).sort(), [...CON_AVISO].sort());
  for (const id of CON_AVISO) assert.ok(catalog.skills[id].aviso.length > 15 && !catalog.skills[id].aviso.includes("—"), id);
  assert.match(catalog.skills["find-skills"].aviso, /sin confirmar y sin fijar versión/);
  assert.match(catalog.skills.humanizer.aviso, /datos que no estaban en el borrador/);
});

test("las 6 que pasan a manuales llevan motivo, aviso del CISO y su instrucción, sin datos ejecutables", () => {
  for (const id of MANUALES_NUEVAS) {
    const s = catalog.skills[id];
    assert.equal(s.modo, "manual", id);
    assert.match(s.motivo_manual, /CISO/, id);
    assert.ok(s.aviso && s.aviso.length > 15, `${id} sin aviso`);
    assert.match(s.instalar, /^npx skills add /, id);
    for (const k of ["revision", "integridad", "ruta"]) assert.equal(s[k], undefined, `${id}.${k}`);
  }
});

test("el plan sigue recomendando las 6 manuales en los mismos casos que antes", () => {
  const casos = /** @type {[string, any][]} */ ([
    ["systematic-debugging", { modules: [] }],
    ["shadcn", { modules: ["diseno"] }],
    ["neon-postgres", { modules: ["datos"], options: { datos: "neon" } }],
    ["turso-db", { modules: ["datos"], options: { datos: "turso" } }],
    ["resend", { modules: ["email"] }],
    ["security-audit", { modules: ["auditoria"] }],
  ]);
  for (const [id, arg] of casos) {
    const p = planSkills(catalog, arg);
    const todas = [...Object.values(p.byLevel).flat(), ...p.global].map((s) => s.id);
    assert.ok(todas.includes(id), `${id} se sigue recomendando con ${JSON.stringify(arg)}`);
    assert.equal(p.byLevel.recomendada.concat(p.global).find((s) => s.id === id)?.nivel, "recomendada", id);
  }
  // y no aparecen donde no tocan
  assert.ok(!Object.values(planSkills(catalog, { modules: ["datos"], options: { datos: "turso" } }).byLevel).flat().some((s) => s.id === "neon-postgres"));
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

test("las propias no llevan metadatos de instalación externa", () => {
  for (const id of PROPIAS) for (const k of ["modo", "revision", "integridad", "ruta", "motivo_manual", "repo", "instalar"]) assert.equal(catalog.skills[id][k] ?? null, null, `${id}.${k}`);
});

// ── build-catalog sobre copias del repo ──────────────────────────────────────

// Copia del repo sin los pins aprobados (el real ya trae las 24 fijadas): sirve para probar el esquema
// partiendo de «ninguna fijada». Se quitan revisión e integridad y se regenera catalog.json.
function copiar() {
  const dir = mkdtempSync(join(tmpdir(), "toolkit-ext-cat-"));
  for (const d of ["modulos", "arquitecturas", "catalogo", "assets", "scripts", "src"]) cpSync(join(ROOT, d), join(dir, d), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  const y = join(dir, "catalogo/skills.yaml");
  writeFileSync(y, readFileSync(y, "utf8").replace(/^ {2}(revision|integridad): .*\n/gm, ""));
  const b = spawnSync(process.execPath, [join(dir, "scripts/build-catalog.mjs")], { encoding: "utf8" });
  assert.equal(b.status, 0, b.stderr);
  return dir;
}
const correr = (dir, ...args) => spawnSync(process.execPath, [join(dir, "scripts/build-catalog.mjs"), ...args], { encoding: "utf8" });
const yamlDe = (dir) => join(dir, "catalogo/skills.yaml");
const cambiar = (dir, de, a) => {
  const t = readFileSync(yamlDe(dir), "utf8");
  assert.ok(t.includes(de), `el fixture no contiene: ${de}`);
  writeFileSync(yamlDe(dir), t.replace(de, a));
};

test("el catálogo real pasa build-catalog --check --estricto: las 24 fijadas, ninguna automática sin pins", () => {
  const r = correr(ROOT, "--check", "--estricto");
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /sin fijar/);
});

test("build-catalog --check sale 0 con avisos mientras faltan los pins, y los lista", () => {
  const r = correr(copiar(), "--check");
  assert.equal(r.status, 0, r.stderr);
  const salida = r.stdout + r.stderr;
  assert.match(salida, /24 automáticas sin fijar/);
  assert.match(salida, /pin-external/);
});

test("build-catalog --check --estricto sale distinto de 0 y lista las 24 automáticas sin fijar", () => {
  const r = correr(copiar(), "--check", "--estricto");
  assert.notEqual(r.status, 0);
  const ids = [...GLOBALES, ...PROYECTO];
  for (const id of ids) assert.match(r.stderr, new RegExp(`skill ${id}: automática sin fijar`), id);
  assert.equal((r.stderr.match(/automática sin fijar/g) ?? []).length, 24);
});

test("estricto: una automática con pins válidos deja de estar en la lista", () => {
  const dir = copiar();
  cambiar(dir, "  ruta: skills/verification-before-completion/SKILL.md\n", `  ruta: skills/verification-before-completion/SKILL.md\n  revision: ${SHA}\n  integridad: ${FP}\n`);
  const r = correr(dir, "--estricto");
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stderr, /skill verification-before-completion: automática sin fijar/);
  assert.equal((r.stderr.match(/automática sin fijar/g) ?? []).length, 23);
  const ok = correr(dir);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(readFileSync(join(dir, "catalogo/catalog.json"), "utf8")).skills["verification-before-completion"].integridad, FP, "el JSON generado lleva los pins");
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

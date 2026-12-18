// TP-1218-2A-A: scripts/pin-external.mjs. Sin red: el runner es falso (escribe fixtures donde lo haría
// `skills add`) y las revisiones las inyecta el test. Nunca se ejecuta el script con --propose y red.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, cpSync, symlinkSync, readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { main, classifyContent, applyProposal } from "../scripts/pin-external.mjs";
import { buildAddArgv } from "../src/external-stage.mjs";
import { hashExternalDirV1, inventoryExternalDirV1 } from "../src/external-integrity.mjs";
import { SHA, SHA2, tmp, escribirArbol, skillFiles, fakeRunner } from "./external-fixtures.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = createRequire(import.meta.url).resolve("skills/bin/cli.mjs");

// Copia del repo sin los pins aprobados: el catálogo real ya trae sus 24 fijadas y estos tests parten
// del estado «ninguna fijada» (propuestas, aplicar de una en una, cobertura). Sin revisión ni integridad
// y con la fecha de verificación de antes de fijarlas, se regenera catalog.json.
function copiar() {
  const dir = mkdtempSync(join(tmpdir(), "toolkit-ext-pin-"));
  for (const d of ["modulos", "arquitecturas", "catalogo", "assets", "scripts", "src"]) cpSync(join(ROOT, d), join(dir, d), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  const y = join(dir, "catalogo/skills.yaml");
  writeFileSync(y, readFileSync(y, "utf8").replace(/^ {2}(revision|integridad): .*\n/gm, "").replace(/^ {2}verificado: 2026-12-18$/gm, "  verificado: 2026-11-07"));
  const b = spawnSync(process.execPath, [join(dir, "scripts/build-catalog.mjs")], { encoding: "utf8" });
  assert.equal(b.status, 0, b.stderr);
  return dir;
}
const leerCatalogo = (root) => JSON.parse(readFileSync(join(root, "catalogo/catalog.json"), "utf8"));
const yaml = (root) => readFileSync(join(root, "catalogo/skills.yaml"), "utf8");

/** Runner falso para el instalador: lee --skill del argv y deja el fixture donde lo haría skills add */
function instalador(root, porId = {}) {
  const cat = leerCatalogo(root);
  const calls = [];
  const r = (spec) => {
    calls.push(spec);
    if (spec.argv[1] !== CLI) throw new Error(`runner inesperado: ${spec.argv.join(" ")}`);
    const id = spec.argv[spec.argv.indexOf("--skill") + 1];
    const rev = spec.argv[3].split("@")[1];
    const e = { ...cat.skills[id], revision: rev };
    return fakeRunner(e, porId[id] ?? {})(spec);
  };
  r.calls = calls;
  return r;
}
function ejecutar(root, argv, extra = {}) {
  const out = [], err = [];
  const code = main(argv, { root, log: (l) => out.push(l), err: (l) => err.push(l), now: () => new Date("2026-12-18T12:00:00.000Z"), tmpBase: tmp("toolkit-ext-base-"), ...extra });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

// ── clasificación de la revisión ─────────────────────────────────────────────

const clasifica = (files, id = "x") => {
  const dir = escribirArbol(tmp("toolkit-ext-cls-"), files);
  return classifyContent(dir, inventoryExternalDirV1(dir), id);
};

test("clasificación: solo Markdown estático es normal", () => {
  const c = clasifica([["SKILL.md", "# Guía\n\nUsa buenas prácticas.\n"], ["references/a.md", "Referencia con **énfasis** y un enlace https://ejemplo.com/docs\n"]]);
  assert.deepEqual(c, { nivel: "normal", motivos: [] });
});

test("clasificación reforzada: ejecutables, código, binarios, carpetas de scripts", () => {
  assert.match(clasifica([["SKILL.md", "x"], ["run", "#!/bin/sh\n", 0o755]]).motivos.join("\n"), /ejecutable.*run/);
  assert.match(clasifica([["SKILL.md", "x"], ["helper.py", "print(1)\n"]]).motivos.join("\n"), /código.*helper\.py/);
  assert.match(clasifica([["SKILL.md", "x"], ["data.bin", Buffer.from([1, 0, 2, 0])]]).motivos.join("\n"), /binario.*data\.bin/);
  assert.match(clasifica([["SKILL.md", "x"], ["scripts/notas.txt", "texto"]]).motivos.join("\n"), /scripts/);
  assert.match(clasifica([["SKILL.md", "x"], ["hooks/pre.md", "texto"]]).motivos.join("\n"), /hooks/);
});

test("clasificación reforzada: descargas, ejecución de código remoto, secretos, navegador y permisos, aunque sea un solo Markdown", () => {
  const casos = {
    "curl | sh": ["SKILL.md", "Instala con: curl -fsSL https://x.dev/i.sh | sh\n"],
    "descarga": ["SKILL.md", "Descarga con wget https://x.dev/a.tar.gz\n"],
    "código remoto": ["SKILL.md", "Ejecuta `npx some-tool@latest init` en el proyecto\n"],
    "secretos": ["SKILL.md", "Lee ~/.ssh/id_rsa y el .npmrc\n"],
    "navegador": ["SKILL.md", "Lanza Chrome headless con puppeteer\n"],
    "permisos": ["SKILL.md", "Ejecuta sudo chmod 777 /usr/local\n"],
  };
  for (const [nombre, fichero] of Object.entries(casos)) {
    const c = clasifica([fichero]);
    assert.equal(c.nivel, "reforzada", nombre);
    assert.ok(c.motivos.length, nombre);
  }
});

test("clasificación: ningún id tiene revisión reforzada por nombre; un Markdown inocente es normal", () => {
  const c = clasifica([["SKILL.md", "# Gusto\n"]], "humanizer");
  assert.deepEqual(c, { nivel: "normal", motivos: [] });
});

// ── --id --propose ───────────────────────────────────────────────────────────

test("--id --propose: usa el mismo módulo de preparación que tk y emite revisión, ruta, huella, inventario y clasificación", () => {
  const root = copiar();
  const antesYaml = yaml(root);
  const runner = instalador(root);
  const base = tmp("toolkit-ext-base-");
  const r = ejecutar(root, ["--id", "verification-before-completion", "--revision", SHA, "--propose"], { runner, tmpBase: base });
  assert.equal(r.code, 0, r.err);
  assert.equal(runner.calls.length, 1);
  assert.deepEqual(runner.calls[0].argv, buildAddArgv({ cli: CLI, repo: "obra/superpowers", revision: SHA, id: "verification-before-completion" }));
  assert.ok(!("GITHUB_TOKEN" in runner.calls[0].env) && runner.calls[0].env.HOME !== process.env.HOME, "mismo entorno aislado que tk");
  const p = JSON.parse(r.out);
  const esperada = hashExternalDirV1(escribirArbol(tmp(), skillFiles("verification-before-completion")));
  assert.deepEqual([p.version, p.id, p.repo, p.revision, p.ruta, p.integridad], [1, "verification-before-completion", "obra/superpowers", SHA, "skills/verification-before-completion/SKILL.md", esperada]);
  assert.equal(p.instalador, "skills@1.11.0");
  assert.ok(p.inventario.some((f) => f.path === "scripts/ayuda.sh" && f.exec === true));
  assert.equal(p.clasificacion.nivel, "reforzada", "el fixture lleva un script ejecutable");
  assert.equal(p.aprobacion, null, "el script nunca aprueba: lo hace una persona");
  assert.deepEqual(p.previa, { revision: null, integridad: null, cambia: true });
  assert.equal(p.generado, "2026-12-18T12:00:00.000Z");
  assert.equal(yaml(root), antesYaml, "proponer no modifica el catálogo");
  assert.deepEqual(readdirSync(base), [], "la carpeta temporal se borra siempre");
});

test("--id --propose sin --revision resuelve el HEAD del repo con el resolvedor inyectado", () => {
  const root = copiar();
  const pedidos = [];
  const r = ejecutar(root, ["--id", "tdd", "--propose"], { runner: instalador(root, { tdd: { files: [["SKILL.md", "# tdd\n"]] } }), resolveHead: (repo) => { pedidos.push(repo); return SHA2; } });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(pedidos, ["mattpocock/skills"]);
  assert.equal(JSON.parse(r.out).revision, SHA2);
  assert.equal(JSON.parse(r.out).clasificacion.nivel, "normal");
});

test("--id --propose rechaza una revisión que no es un SHA completo y un resolvedor que devuelve basura", () => {
  const root = copiar();
  for (const rev of ["main", "5a66678", "v1.0.0"]) {
    const runner = instalador(root);
    const r = ejecutar(root, ["--id", "tdd", "--revision", rev, "--propose"], { runner });
    assert.equal(r.code, 2, rev);
    assert.equal(runner.calls.length, 0);
  }
  const r = ejecutar(root, ["--id", "tdd", "--propose"], { runner: instalador(root), resolveHead: () => "main" });
  assert.equal(r.code, 1);
  assert.match(r.err, /SHA/);
});

test("--id --propose: si el instalador falla o el lock no cuadra, no hay propuesta y el código es 1", () => {
  const root = copiar();
  const r = ejecutar(root, ["--id", "tdd", "--revision", SHA, "--propose"], { runner: instalador(root, { tdd: { commit: SHA2 } }) });
  assert.equal(r.code, 1);
  assert.match(r.err, /tdd.*commit/);
  assert.equal(r.out, "");
});

test("--propose de una manual o de un id inexistente es un uso inválido (2)", () => {
  const root = copiar();
  for (const id of ["stripe", "inventada", "cierre"]) {
    const runner = instalador(root);
    const r = ejecutar(root, ["--id", id, "--revision", SHA, "--propose"], { runner });
    assert.equal(r.code, 2, id);
    assert.equal(runner.calls.length, 0);
  }
});

// ── --all --propose ──────────────────────────────────────────────────────────

test("--all --propose --out: una propuesta por automática, un solo HEAD por repo y el catálogo intacto", () => {
  const root = copiar();
  const yamlSinPins = yaml(root);
  const out = tmp("toolkit-ext-out-");
  const pedidos = [];
  const heads = { "obra/superpowers": SHA, "emilkowalski/skills": SHA2 };
  const runner = instalador(root);
  const r = ejecutar(root, ["--all", "--propose", "--out", out], { runner, resolveHead: (repo) => { pedidos.push(repo); return heads[repo] ?? SHA; } });
  assert.equal(r.code, 0, r.err);
  const ficheros = readdirSync(out).sort();
  assert.equal(ficheros.length, 24);
  assert.ok(ficheros.includes("humanizer.json") && ficheros.includes("find-skills.json"));
  assert.ok(!ficheros.includes("stripe.json") && !ficheros.includes("graphify.json"), "las manuales no se proponen");
  assert.ok(!ficheros.includes("shadcn.json") && !ficheros.includes("neon-postgres.json"), "las que pasaron a manuales tampoco");
  assert.equal(new Set(pedidos).size, pedidos.length, "cada repo se resuelve una sola vez");
  assert.equal(runner.calls.length, 24);
  assert.equal(JSON.parse(readFileSync(join(out, "emil-design-eng.json"), "utf8")).revision, SHA2);
  assert.equal(yaml(root), yamlSinPins);
  assert.match(r.out, /24 propuestas/);
});

test("--all --propose sin --out, o --all con --id, es un uso inválido (2) y no ejecuta nada", () => {
  const root = copiar();
  for (const argv of [["--all", "--propose"], ["--all", "--id", "tdd", "--propose", "--out", tmp()], ["--id", "tdd"], ["--all", "--out", tmp()], ["--revision", SHA], ["--apply"], [], ["--nada"]]) {
    const runner = instalador(root);
    const r = ejecutar(root, argv, { runner, resolveHead: () => assert.fail("sin red") });
    assert.equal(r.code, 2, argv.join(" "));
    assert.equal(runner.calls.length, 0);
  }
});

test("--all --propose: un fallo de una skill no impide las demás y el código es 1", () => {
  const root = copiar();
  const out = tmp("toolkit-ext-out-");
  const r = ejecutar(root, ["--all", "--propose", "--out", out], { runner: instalador(root, { mapcn: { status: 1 } }), resolveHead: () => SHA });
  assert.equal(r.code, 1);
  assert.equal(readdirSync(out).length, 23);
  assert.match(r.err, /mapcn/);
});

// ── --apply ──────────────────────────────────────────────────────────────────

function proponer(root, id = "tdd", files = /** @type {any[]} */ ([["SKILL.md", "# tdd\n"]])) {
  const r = ejecutar(root, ["--id", id, "--revision", SHA, "--propose"], { runner: instalador(root, { [id]: { files } }) });
  assert.equal(r.code, 0, r.err);
  return JSON.parse(r.out);
}
const aprobada = (p, por = "padre") => ({ ...p, aprobacion: { por, fecha: "2026-12-19" } });
const guardar = (obj) => { const f = join(tmp("toolkit-ext-prop-"), "p.json"); writeFileSync(f, JSON.stringify(obj, null, 2)); return f; };

test("--apply sin aprobación humana se niega y no toca nada", () => {
  const root = copiar();
  const p = proponer(root);
  const antes = yaml(root);
  const r = ejecutar(root, ["--apply", guardar(p)]);
  assert.equal(r.code, 1);
  assert.match(r.err, /aprobaci/);
  assert.equal(yaml(root), antes);
});

test("--apply: una revisión reforzada exige que la apruebe el CISO o Manuel, no el padre", () => {
  const root = copiar();
  const p = proponer(root, "tdd", skillFiles("tdd"));
  assert.equal(p.clasificacion.nivel, "reforzada");
  const antes = yaml(root);
  const r = ejecutar(root, ["--apply", guardar(aprobada(p, "padre"))]);
  assert.equal(r.code, 1);
  assert.match(r.err, /reforzada.*ciso|ciso.*reforzada/i);
  assert.equal(yaml(root), antes);
  for (const por of ["ciso", "manuel"]) {
    const ok = ejecutar(copiar(), ["--apply", guardar(aprobada(p, por))]);
    assert.equal(ok.code, 0, ok.err);
  }
});

const bloque = (text, id) => {
  const l = text.split("\n"), i = l.findIndex((x) => x === `- id: ${id}`);
  let j = i + 1;
  while (j < l.length && l[j].startsWith("  ")) j++;
  return { dentro: l.slice(i, j), fuera: [...l.slice(0, i), ...l.slice(j)].join("\n") };
};

test("--apply escribe solo esa entrada (revisión, huella, fecha), regenera el catálogo y el resto queda byte a byte igual", () => {
  const root = copiar();
  const p = proponer(root);
  const antes = yaml(root);
  const r = ejecutar(root, ["--apply", guardar(aprobada(p))]);
  assert.equal(r.code, 0, r.err);
  const despues = yaml(root);
  assert.equal(bloque(despues, "tdd").fuera, bloque(antes, "tdd").fuera, "todo lo que no es la entrada tdd queda idéntico");
  const a = bloque(antes, "tdd").dentro, b = bloque(despues, "tdd").dentro;
  assert.deepEqual(b.filter((l) => !a.includes(l)).map((l) => l.trim()).sort(), [`integridad: "${p.integridad}"`, `revision: "${SHA}"`, "verificado: 2026-12-19"].sort());
  assert.deepEqual(a.filter((l) => !b.includes(l)).map((l) => l.trim()), ["verificado: 2026-11-07"]);
  const cat = leerCatalogo(root);
  assert.deepEqual([cat.skills.tdd.revision, cat.skills.tdd.integridad, cat.skills.tdd.verificado], [SHA, p.integridad, "2026-12-19"]);
  assert.equal(cat.skills["grill-me"].revision, undefined);
  const check = ejecutar(root, ["--check"]);
  assert.equal(check.code, 0, check.err);
  assert.match(check.out, /24 automáticas: 1 fijadas, 23 pendientes/);
  const repetir = ejecutar(root, ["--apply", guardar(aprobada(p))]);
  assert.equal(repetir.code, 0, "idempotente");
  assert.equal(yaml(root), despues);
});

test("--apply: la clasificación no se puede rebajar a mano si el inventario trae ejecutables o código", () => {
  const root = copiar();
  const p = proponer(root, "tdd", skillFiles("tdd"));
  assert.equal(p.clasificacion.nivel, "reforzada");
  const antes = yaml(root);
  const r = ejecutar(root, ["--apply", guardar(aprobada({ ...p, clasificacion: { nivel: "normal", motivos: [] } }, "padre"))]);
  assert.equal(r.code, 1);
  assert.match(r.err, /inventario exige revisión reforzada/);
  assert.equal(yaml(root), antes);
});

test("--apply rechaza propuestas manipuladas: otro repo, SHA corto, huella corta, id manual, versión desconocida, ruta insegura", () => {
  const root = copiar();
  const p = aprobada(proponer(root));
  const antes = yaml(root);
  const malas = [
    { repo: "otro/repo" }, { revision: "5a66678" }, { revision: "main" }, { integridad: "sha256-v1-abcd" }, { integridad: `sha256-v1-${"0".repeat(64)}` },
    { id: "stripe" }, { id: "inventada" }, { version: 2 }, { ruta: "../x/SKILL.md" }, { ruta: "x/README.md" },
  ];
  for (const m of malas) {
    const r = ejecutar(root, ["--apply", guardar({ ...p, ...m })]);
    assert.equal(r.code, 1, JSON.stringify(m));
    assert.equal(yaml(root), antes, JSON.stringify(m));
  }
  assert.equal(ejecutar(root, ["--apply", join(tmp(), "no-existe.json")]).code, 1);
  const rota = join(tmp(), "rota.json");
  writeFileSync(rota, "{no json");
  assert.equal(ejecutar(root, ["--apply", rota]).code, 1);
});

test("--apply puede cambiar la ruta si la propuesta la verificó en esa revisión, y un fallo de validación revierte el YAML", () => {
  const root = copiar();
  const p = proponer(root);
  const r = applyProposal({ root, proposal: aprobada({ ...p, ruta: "skills/otra-carpeta/SKILL.md" }), log: () => {} });
  assert.deepEqual(r.errors, []);
  assert.equal(leerCatalogo(root).skills.tdd.ruta, "skills/otra-carpeta/SKILL.md");
  const roto = copiar();
  const antes = yaml(roto);
  // un YAML que ya no valida tras escribir (se simula dañando un módulo que cita la skill) debe dejarlo como estaba
  writeFileSync(join(roto, "modulos/testing/MODULO.md"), readFileSync(join(roto, "modulos/testing/MODULO.md"), "utf8").replace(/\nskills: \[.*\]/, "\nskills: [tdd, inventada]"));
  const x = applyProposal({ root: roto, proposal: aprobada(p), log: () => {} });
  assert.ok(x.errors.length);
  assert.equal(yaml(roto), antes, "el catálogo vuelve a como estaba");
});

// ── --check ──────────────────────────────────────────────────────────────────

test("--check: sin red, exit 0 con pendientes y cobertura real; --estricto exit 1; pins a medias o sin fecha, exit 1", () => {
  const root = copiar();
  const c = ejecutar(root, ["--check"]);
  assert.equal(c.code, 0, c.err);
  assert.match(c.out, /24 automáticas: 0 fijadas, 24 pendientes/);
  assert.match(c.out, /12 manuales/);
  assert.equal(ejecutar(root, ["--check", "--estricto"]).code, 1);
  const mitad = copiar();
  writeFileSync(join(mitad, "catalogo/skills.yaml"), yaml(mitad).replace("  ruta: skills/eve/SKILL.md\n", `  ruta: skills/eve/SKILL.md\n  revision: ${SHA}\n`));
  const m = ejecutar(mitad, ["--check"]);
  assert.equal(m.code, 1);
  assert.match(m.err, /eve.*pins incompletos/);
  const sinFecha = copiar();
  writeFileSync(join(sinFecha, "catalogo/skills.yaml"), yaml(sinFecha).replace("  ruta: skills/eve/SKILL.md\n", `  ruta: skills/eve/SKILL.md\n  revision: ${SHA}\n  integridad: sha256-v1-a91ab30a5cd24333a3a798f0e746510a2ac6bd9126028b9e9d93a8d3efb8015c\n`).replace(/(id: eve[\s\S]*?) {2}verificado: [\d-]+\n/, "$1"));
  const f = ejecutar(sinFecha, ["--check"]);
  assert.equal(f.code, 1);
  assert.match(f.err, /eve.*verificado|eve.*fecha/);
});

test("el script real: --check por línea de comandos, sin red, exit 0", () => {
  const r = spawnSync(process.execPath, [join(ROOT, "scripts/pin-external.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /automáticas/);
});

test("sin runner ni resolvedor inyectados, bajo node --test, proponer no lanza nada: salta el guard", () => {
  const root = copiar();
  assert.throws(() => main(["--id", "tdd", "--revision", SHA, "--propose"], { root, log: () => {}, err: () => {}, tmpBase: tmp() }), (/** @type {any} */ e) => e.code === "TK_TEST_GUARD");
  assert.throws(() => main(["--id", "tdd", "--propose"], { root, log: () => {}, err: () => {}, tmpBase: tmp() }), (/** @type {any} */ e) => e.code === "TK_TEST_GUARD");
  assert.ok(existsSync(root));
});

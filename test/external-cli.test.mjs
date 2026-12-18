// TP-1218-2A-B: la interfaz de la instalación segura de skills externas. El plan antes de ejecutar,
// el permiso (Ninguno de inicio; --yes no lo concede), la ejecución con informe, el inventario
// (toolkit.lock.json y pending.md), doctor, --reinstall y remove. Ningún test instala nada de verdad:
// el runner es falso, escribe fixtures dentro del temporal simulado, y la huella, el lock y los ficheros
// que se comprueban después son los reales. Sin red.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync, lstatSync, readlinkSync, rmSync, cpSync } from "node:fs";
import { spawnSync } from "node:child_process";
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { configFromFlags, execute } from "../src/new.mjs";
import { addSkill, removeSkill, doctor, doctorExit } from "../src/maintain.mjs";
import { externalSteps } from "../src/external.mjs";
import { parseInstall, formatPlan, summaryLines, consentChoices, describeConsent } from "../src/external-cli.mjs";
import { detectGlobalSkills } from "../src/detect.mjs";
import { hashExternalDirV1 } from "../src/external-integrity.mjs";
import { updateExternalPending } from "../src/project.mjs";
import { SHA, SHA2, tmp, entradaAprobada, fakeRunner, escribirArbol, skillFiles } from "./external-fixtures.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// El catálogo real ya trae los pins aprobados. Estos tests ejercitan la maquinaria de instalación con
// pins de fixture (huella calculada sobre ficheros de prueba) y con el resto sin fijar, así que parten
// de una copia del real sin revisión ni integridad. Lo que dice el catálogo real con sus pins lo fijan
// external-catalog.test.mjs y los tests de --dry-run con el CLI de más abajo.
const realConPins = JSON.parse(readFileSync(join(ROOT, "catalogo/catalog.json"), "utf8"));
const real = structuredClone(realConPins);
for (const s of Object.values(real.skills)) if (s.modo === "automatica") { delete s.revision; delete s.integridad; }
const AGENTES = ["claude-code", "codex", "hermes-agent"];
const NOW = () => new Date("2026-12-18T12:00:00.000Z");
const MAINT = { root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk" };
const quiet = () => {};

// Catálogo de prueba: el real, con pins válidos (huella calculada sobre los ficheros del fixture) para `ids`
function fx(ids, extra = /** @type {any} */ ({})) {
  const c = structuredClone(real);
  for (const id of ids) {
    const r = real.skills[id];
    const e = entradaAprobada({ id, repo: r.repo, ruta: r.ruta, scope: r.scope, nivel: extra[id]?.nivel ?? r.nivel, files: extra[id]?.files, revision: extra[id]?.revision });
    c.skills[id] = { ...r, ...e, ...(extra[id]?.aviso ? { aviso: extra[id].aviso } : {}) };
  }
  return c;
}
const todasAuto = () => Object.values(real.skills).filter((s) => s.origen === "externa" && s.modo === "automatica").map((s) => s.id);
const BASE = ["tdd", "emil-design-eng", "grill-me"];

// Runner falso que sirve a varios ids (lee --skill del argv) y guarda lo recibido
function runnerPara(catalog, opts = /** @type {any} */ ({})) {
  const calls = [];
  const r = (spec) => {
    calls.push(spec);
    const id = spec.argv[spec.argv.indexOf("--skill") + 1];
    return fakeRunner(catalog.skills[id], opts[id] ?? {})(spec);
  };
  r.calls = calls;
  r.ids = () => calls.map((c) => c.argv[c.argv.indexOf("--skill") + 1]).sort();
  return r;
}

const config = (catalog, agents = AGENTES, globalSkills = {}) => configFromFlags(catalog,
  { preset: "landing", modules: ["testing"], options: {}, skills: ["tdd"], alsoInProject: [], description: "Web de prueba", design: { kind: "reference" } },
  { agents, globalSkills }, { chosen: null });
const montar = (cwd, catalog, o = /** @type {any} */ ({})) => execute(config(catalog, o.agents ?? AGENTES, o.globalSkills ?? {}), catalog, { cwd, ...MAINT, dryRun: false, log: quiet, now: NOW, ...o });
const lockDe = (cwd) => JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
const entrada = (cwd, id) => lockDe(cwd).skills.find((s) => s.id === id);
const leer = (p) => readFileSync(p, "utf8");
const agregar = (cwd, home, catalog, id, o = /** @type {any} */ ({})) => addSkill(cwd, id, { catalog, ...MAINT, globalSkills: {}, home, log: quiet, now: NOW, ...o });
const mantener = (catalog, home, extra = {}) => ({ catalog, ...MAINT, home, globalSkills: detectGlobalSkills(home), ...extra });
const idsDe = (runner) => runner.ids();

// Ejecuta fn con todos los lanzadores de procesos vigilados: cualquier intento se anota y falla
function sinProcesos(fn, permitir = (/** @type {string} */ _n, /** @type {any[]} */ _a) => false) {
  const c = /** @type {any} */ (cp);
  const nombres = ["spawnSync", "spawn", "execFileSync", "execSync", "execFile", "exec", "fork"];
  const guardadas = Object.fromEntries(nombres.map((n) => [n, c[n]]));
  const lanzados = [];
  for (const n of nombres) {
    c[n] = (...a) => {
      if (permitir(n, a)) return guardadas[n](...a);
      lanzados.push(`${n} ${String(a[0])}`);
      throw new Error(`proceso lanzado: ${n}`);
    };
  }
  syncBuiltinESMExports();
  try { fn(); } finally { Object.assign(c, guardadas); syncBuiltinESMExports(); }
  return lanzados;
}

const cli = (args, cwd, home) => spawnSync(process.execPath, [join(ROOT, "bin/tk.mjs"), ...args], { cwd, encoding: "utf8", env: { ...process.env, TOOLKIT_HOME: home } });

// ── el valor de --install ────────────────────────────────────────────────────

test("parseInstall: sin valor es ninguno (no explícito); los cuatro valores valen; cualquier otro es inválido", () => {
  assert.deepEqual(parseInstall(undefined), { ok: true, consent: "ninguno", explicit: false, message: "" });
  for (const v of ["todos", "proyecto", "obligatorios", "ninguno"]) assert.deepEqual([parseInstall(v).ok, parseInstall(v).consent, parseInstall(v).explicit], [true, v, true]);
  for (const v of ["invalido", "TODOS", "yes", "all", "", "true", null, 1]) {
    const r = parseInstall(/** @type {any} */ (v));
    assert.equal(r.ok, false, String(v));
    assert.match(r.message, /--install: todos \| proyecto \| obligatorios \| ninguno/);
  }
});

test("--install inválido sale con 2 antes de cualquier acción, también en skills add, y no escribe nada", () => {
  const cwd = tmp(), home = tmp();
  const a = cli(["--preset", "landing", "--dry-run", "--install", "invalido"], cwd, home);
  assert.equal(a.status, 2, a.stdout + a.stderr);
  assert.match(a.stderr, /--install: todos \| proyecto \| obligatorios \| ninguno/);
  assert.equal(a.stdout, "");
  const b = cli(["skills", "add", "tdd", "--install", "x"], cwd, home);
  assert.equal(b.status, 2, b.stdout + b.stderr);
  assert.match(b.stderr, /--install/);
  assert.deepEqual([readdirSync(cwd), readdirSync(home)], [[], []]);
});

test("--yes no concede permiso de instalar: sin --install, ninguna instalación autorizada y se dice", () => {
  const cwd = tmp(), home = tmp();
  mkdirSync(join(home, ".claude")); // un agente detectado: sin agentes tk no planifica nada
  const r = cli(["--preset", "landing", "--yes"], cwd, home);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Instalaciones de terceros: ninguna autorizada \(sin --install; --yes no concede permiso de instalar\)/);
  assert.doesNotMatch(r.stdout, /autorizadas con --install/);
  assert.ok(!existsSync(join(cwd, ".agents/skills/verification-before-completion")), "ninguna externa instalada");
  assert.match(leer(join(cwd, "memory/pending.md")), /Instalar la skill `verification-before-completion`/);
  assert.match(leer(join(cwd, "memory/pending.md")), /Paso manual: npx skills add obra\/superpowers --skill systematic-debugging/);
});

test("--dry-run --install todos: enseña el plan y el resumen, no escribe nada y sale 0", () => {
  const cwd = tmp(), home = tmp();
  mkdirSync(join(home, ".claude"));
  const r = cli(["--preset", "landing", "--dry-run", "--install", "todos"], cwd, home);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Instalaciones de terceros: autorizadas con --install todos/);
  assert.match(r.stdout, /Revisión aprobada: 97dc068369c333513f644050f39315cb745d73d4/); // find-skills, commit completo
  assert.match(r.stdout, /! aviso de find-skills: .*sin confirmar/);
  assert.match(r.stdout, /Pasos manuales \(tk no los ejecutará\)[\s\S]*systematic-debugging[\s\S]*shadcn/);
  assert.match(r.stdout, /Resumen \(dry-run: no se ha ejecutado ni escrito nada\)/);
  assert.match(r.stdout, /Sin fijar en el catálogo \(instalación manual\): 0\n/);
  assert.match(r.stdout, /No ejecutadas \(dry-run\) y sujetas a permiso: 6\n/);
  assert.match(r.stdout, /Pasos manuales: 2\n/);
  assert.deepEqual([readdirSync(cwd), readdirSync(home)], [[], [".claude"]]);
});

test("sin ningún agente detectado se dice, no se inventa uno ni se actúa en silencio", () => {
  const cat = fx(BASE);
  const lines = [], runner = runnerPara(cat);
  const out = montar(tmp(), cat, { home: tmp(), agents: [], consent: "todos", runner, log: (l) => lines.push(l) });
  assert.deepEqual(idsDe(runner), []);
  assert.equal(out.code, 0);
  assert.match(lines.join("\n"), /No se ha detectado ningún agente \(Claude Code, Codex o Hermes\)/);
});

test("--reinstall solo vale con skills add y con permiso; si no, 2 sin tocar nada", () => {
  const cwd = tmp(), home = tmp();
  for (const args of [["--reinstall"], ["skills", "add", "tdd", "--reinstall"], ["skills", "remove", "tdd", "--reinstall", "--install", "todos"]]) {
    const r = cli(args, cwd, home);
    assert.equal(r.status, 2, args.join(" ") + r.stdout + r.stderr);
    assert.match(r.stderr, /--reinstall/);
  }
  assert.deepEqual([readdirSync(cwd), readdirSync(home)], [[], []]);
});

test("--help habla de la instalación automática, de --install y de --reinstall", () => {
  const r = cli(["--help"], tmp(), tmp());
  assert.equal(r.status, 0);
  for (const re of [/--install <modo>/, /--yes no concede permiso/, /--reinstall/, /tk skills add <id> --reinstall --install proyecto/, /carpeta temporal/]) assert.match(r.stdout, re);
  assert.doesNotMatch(r.stdout, /tk no los ejecuta|tk ya no los ejecuta/);
});

// ── el plan ──────────────────────────────────────────────────────────────────

test("formatPlan: por skill, origen, commit completo, huella abreviada, ámbito, destino, agentes y comando exacto; manuales aparte con motivo", () => {
  const cat = fx(BASE, { tdd: { aviso: "Revisa su contenido antes de usarla" } });
  const steps = externalSteps(cat, [{ id: "tdd" }, { id: "grill-me" }, { id: "humanizer" }, { id: "stripe" }], AGENTES);
  const text = formatPlan(steps, { consent: "proyecto" }).join("\n");
  const tdd = steps.find((s) => s.id === "tdd"), grill = steps.find((s) => s.id === "grill-me");
  assert.match(text, /tdd · proyecto · opcional\n {4}Origen: mattpocock\/skills\n {4}Revisión aprobada: 5a6667828c196eb777dd1dc55189464b6f08a333\n {4}Integridad: sha256-v1-[0-9a-f]{16}…\n {4}Destino: \.agents\/skills\/tdd/);
  assert.ok(!text.includes(tdd.integridad), "la huella sale abreviada");
  assert.match(text, /grill-me · máquina \(global\) · recomendada[\s\S]*Destino: ~\/\.agents\/skills\/grill-me\n {4}Esta instalación quedará en tu máquina y podrán verla otros proyectos\./);
  assert.match(text, /Agentes: Claude Code, Codex, Hermes/);
  assert.ok(text.includes(tdd.argv.join(" ")) && text.includes(grill.argv.join(" ")), "el comando exacto");
  assert.match(text, /Autorización: sí, con --install proyecto/);
  assert.match(text, /Autorización: no \(--install proyecto\); no se ejecutará/); // la global
  assert.ok(text.indexOf("aviso de tdd") < text.indexOf(tdd.argv.join(" ")), "el aviso sale antes del comando");
  assert.match(text, /El agente `codex` del comando es solo el formato de preparación/);
  assert.match(text, /No es un aislamiento absoluto/);
  assert.match(text, /Sin revisión aprobada en esta versión de tk[\s\S]*instalación manual \(tk no la ejecuta ni ha verificado ese contenido\): npx skills add blader\/humanizer/);
  const manual = text.slice(text.indexOf("Pasos manuales"));
  assert.match(manual, /paso manual: .*stripe/);
  assert.match(manual, /motivo: Fuente web/);
  assert.ok(text.indexOf("Pasos manuales") > text.indexOf("Sin revisión aprobada"), "las manuales van al final y aparte");
});

test("el plan con aviso, origen, commit y comando sale ANTES de que el runner reciba nada (tk new)", () => {
  const cat = fx(["tdd"], { tdd: { aviso: "Revisa su contenido antes de usarla" } });
  const lines = [], runner0 = runnerPara(cat);
  let visto = /** @type {string | null} */ (null);
  const runner = (spec) => { visto ??= lines.join("\n"); return runner0(spec); };
  montar(tmp(), cat, { home: tmp(), consent: "proyecto", runner, log: (l) => lines.push(l) });
  assert.ok(visto, "el runner se llamó");
  const cmd = externalSteps(cat, [{ id: "tdd" }], AGENTES)[0].argv.join(" ");
  assert.ok(visto.includes("Origen: mattpocock/skills") && visto.includes(SHA) && visto.includes("Ejecutará en una carpeta temporal:") && visto.includes(cmd), visto);
  assert.ok(visto.indexOf("aviso de tdd") < visto.indexOf(cmd), "el aviso antes del comando");
});

test("el plan también sale antes del runner en skills add", () => {
  const cat = fx(["tdd"]);
  const { cwd, home } = (() => { const c = tmp(), h = tmp(); montar(c, cat, { home: h }); return { cwd: c, home: h }; })();
  const lines = [], runner0 = runnerPara(cat);
  let visto = /** @type {string | null} */ (null);
  agregar(cwd, home, cat, "tdd", { consent: "proyecto", runner: (spec) => { visto ??= lines.join("\n"); return runner0(spec); }, log: (l) => lines.push(l) });
  assert.match(visto ?? "", /Revisión aprobada: 5a66[\s\S]*Ejecutará en una carpeta temporal:/);
});

// ── los cuatro modos en tk new ───────────────────────────────────────────────

const MODOS = { ninguno: [], obligatorios: ["emil-design-eng"], proyecto: ["emil-design-eng", "tdd"], todos: ["emil-design-eng", "grill-me", "tdd"] };

for (const [consent, instaladas] of Object.entries(MODOS)) {
  test(`tk new --install ${consent}: instala exactamente lo autorizado, informa por skill y deja el inventario final`, () => {
    const cat = fx(BASE, { "emil-design-eng": { nivel: "obligatoria" } });
    const cwd = tmp(), home = tmp(), lines = [], runner = runnerPara(cat);
    const out = montar(cwd, cat, { home, consent, runner, log: (l) => lines.push(l) });
    const log = lines.join("\n");
    assert.deepEqual(idsDe(runner), instaladas);
    assert.equal(out.code, 0);
    for (const id of BASE) {
      const c = cat.skills[id], e = entrada(cwd, id);
      const base = c.scope === "global" ? home : cwd;
      if (instaladas.includes(id)) {
        assert.deepEqual(e, { id, scope: c.scope, origen: "externa", nivel: c.nivel, repo: c.repo, estado: "instalada", revision: SHA, hash: c.integridad, instalado: NOW().toISOString(), gestor: "tk", instalador: "skills@1.11.0" });
        assert.equal(hashExternalDirV1(join(base, ".agents/skills", id)), c.integridad);
        assert.match(log, new RegExp(`✓ ${id} instalada y verificada · ${c.scope} · 5a66678`));
        assert.doesNotMatch(leer(join(cwd, "memory/pending.md")), new RegExp(`skill \`${id}\``));
        if (c.scope === "proyecto") assert.ok(!/pendiente de instalar/.test(leer(join(cwd, "AGENTS.md")).split("\n").find((l) => l.startsWith(`- \`${id}\``)) ?? "pendiente de instalar"), `AGENTS.md ya no la da por pendiente: ${id}`);
      } else {
        assert.deepEqual([e.estado, e.revision, e.hash, e.instalado], ["pendiente", null, null, null], id);
        assert.ok(!existsSync(join(base, ".agents/skills", id)), id);
        const retry = `tk skills add ${id} --install ${c.scope === "global" ? "todos" : "proyecto"}`;
        assert.ok(leer(join(cwd, "memory/pending.md")).includes(retry), `${id}: ${retry}`);
        if (c.scope === "proyecto") assert.match(leer(join(cwd, "AGENTS.md")), new RegExp(`\`${id}\`: .*pendiente de instalar`));
      }
    }
    assert.equal((log.match(/→ Ejecutando: .* add [\w.-]+\/[\w.-]+@[0-9a-f]{40} /g) ?? []).length, instaladas.length, "una línea de ejecución por cada skill autorizada, con el commit aprobado completo");
    assert.match(log, new RegExp(`Instaladas y verificadas: ${instaladas.length}\\n`));
    assert.match(log, new RegExp(`Pendientes por consentimiento: ${BASE.length - instaladas.length}\\n`));
    assert.match(log, /Sin fijar en el catálogo \(instalación manual\): 4\n/);
    assert.match(log, /Fallidas: 0\n {2}Conflictos: 0/);
  });
}

test("tk new sin consent (el valor por defecto) no instala nada aunque haya pins: ni --yes ni nada lo concede", () => {
  const cat = fx(BASE);
  const runner = runnerPara(cat);
  const out = montar(tmp(), cat, { home: tmp(), runner });
  assert.deepEqual(idsDe(runner), []);
  assert.equal(out.code, 0);
  assert.equal(out.results.filter((r) => r.status === "skipped").length, 7);
});

test("tk new --dry-run con permiso total: plan y resumen, sin runner, sin ficheros y sin carpeta temporal", () => {
  const cat = fx(BASE);
  const cwd = tmp(), lines = [], runner = runnerPara(cat);
  const out = montar(cwd, cat, { home: tmp(), dryRun: true, consent: "todos", runner, log: (l) => lines.push(l) });
  assert.deepEqual(idsDe(runner), []);
  assert.deepEqual(readdirSync(cwd), []);
  const log = lines.join("\n");
  assert.match(log, /Autorización: sí, con --install todos/);
  assert.match(log, /Resumen \(dry-run: no se ha ejecutado ni escrito nada\)[\s\S]*No ejecutadas \(dry-run\) y sujetas a permiso: 3/);
  assert.equal(out.code, 0);
});

test("un fallo no arrastra a las demás: queda pendiente sin huella ni fecha, con su reintento; el código es 1", () => {
  const cat = fx(BASE);
  const cwd = tmp(), lines = [];
  const runner = runnerPara(cat, { tdd: { status: 1, stderr: "red caída\n" } });
  const out = montar(cwd, cat, { home: tmp(), consent: "todos", runner, log: (l) => lines.push(l) });
  const log = lines.join("\n");
  assert.equal(out.code, 1);
  assert.deepEqual(out.results.filter((r) => BASE.includes(r.id)).map((r) => [r.id, r.status]).sort(), [["emil-design-eng", "verified"], ["grill-me", "verified"], ["tdd", "failed"]]);
  assert.deepEqual([entrada(cwd, "tdd").estado, entrada(cwd, "tdd").revision, entrada(cwd, "tdd").hash, entrada(cwd, "tdd").instalado], ["pendiente", null, null, null]);
  assert.ok(!existsSync(join(cwd, ".agents/skills/tdd")));
  assert.match(leer(join(cwd, "memory/pending.md")), /- Reintentar la skill `tdd`: .*\(`tk skills add tdd --install proyecto`\)/);
  assert.match(log, /✗ tdd: /);
  assert.match(log, /Instaladas y verificadas: 2\n[\s\S]*Fallidas: 1\n/);
});

test("una huella que no es la aprobada se rechaza: no se activa contenido nuevo", () => {
  const cat = fx(["tdd"]);
  const cwd = tmp();
  const runner = runnerPara(cat, { tdd: { files: [["SKILL.md", "---\nname: tdd\n---\n\nOtro contenido.\n"]] } });
  const out = montar(cwd, cat, { home: tmp(), consent: "proyecto", runner });
  const r = out.results.find((x) => x.id === "tdd");
  assert.equal(r.status, "failed");
  assert.match(r.reason, /huella/i);
  assert.ok(!existsSync(join(cwd, ".agents/skills/tdd")));
  assert.equal(out.code, 1);
});

// ── los cuatro modos en tk skills add ────────────────────────────────────────

const preparar = (cat) => { const cwd = tmp(), home = tmp(); montar(cwd, cat, { home }); return { cwd, home }; };

for (const [consent, quien] of Object.entries({ ninguno: [], obligatorios: [], proyecto: ["tdd"], todos: ["tdd", "grill-me"] })) {
  test(`tk skills add --install ${consent}: la de proyecto ${quien.includes("tdd") ? "se instala" : "queda pendiente"} y la global ${quien.includes("grill-me") ? "se instala" : "queda pendiente"}`, () => {
    const cat = fx(BASE);
    const { cwd, home } = preparar(cat);
    for (const id of ["tdd", "grill-me"]) {
      const runner = runnerPara(cat), lines = [];
      const r = agregar(cwd, home, cat, id, { consent, runner, log: (l) => lines.push(l) });
      const base = cat.skills[id].scope === "global" ? home : cwd;
      assert.equal(runner.calls.length, quien.includes(id) ? 1 : 0, id);
      assert.equal(entrada(cwd, id).estado, quien.includes(id) ? "instalada" : "pendiente", id);
      assert.equal(existsSync(join(base, ".agents/skills", id, "SKILL.md")), quien.includes(id), id);
      assert.equal(r.code, 0);
      assert.match(lines.join("\n"), quien.includes(id) ? /✓ \S+ instalada y verificada/ : /pendiente/);
      assert.match(lines.join("\n"), /Resumen\n/);
    }
  });
}

test("skills add: la huella del lock sale de la copia real y el AGENTS.md y pending.md reflejan el resultado final", () => {
  const cat = fx(["tdd"]);
  const { cwd, home } = preparar(cat);
  assert.match(leer(join(cwd, "memory/pending.md")), /Instalar la skill `tdd`: `tk skills add tdd --install proyecto`/);
  agregar(cwd, home, cat, "tdd", { consent: "proyecto", runner: runnerPara(cat) });
  assert.equal(entrada(cwd, "tdd").hash, hashExternalDirV1(join(cwd, ".agents/skills/tdd")));
  assert.doesNotMatch(leer(join(cwd, "memory/pending.md")), /skill `tdd`/);
  assert.doesNotMatch(leer(join(cwd, "AGENTS.md")), /`tdd`: .*pendiente/);
});

test("un fallo al guardar el lock revierte la skill activada: no queda copia ni enlaces", () => {
  const cat = fx(["tdd"]);
  const { cwd, home } = preparar(cat);
  const runner0 = runnerPara(cat);
  // Entre la descarga y el guardado, el lock se corrompe: persistir falla y la activación se deshace
  const runner = (spec) => { const r = runner0(spec); writeFileSync(join(cwd, "toolkit.lock.json"), "{ no es json"); return r; };
  assert.throws(() => agregar(cwd, home, cat, "tdd", { consent: "proyecto", runner }));
  assert.ok(!existsSync(join(cwd, ".agents/skills/tdd")), "la copia activada se retiró");
  assert.ok(!existsSync(join(cwd, ".hermes/skills/tdd")), "y su enlace");
  assert.ok(!existsSync(join(cwd, ".agents/.tk-tx")), "sin reservas ni diarios");
});

// ── --reinstall ──────────────────────────────────────────────────────────────

function instalada(cat, id = "tdd") {
  const { cwd, home } = preparar(cat);
  agregar(cwd, home, cat, id, { consent: "todos", runner: runnerPara(cat) });
  return { cwd, home };
}
const editar = (cwd, id = "tdd") => writeFileSync(join(cwd, ".agents/skills", id, "SKILL.md"), "editado a mano\n");

test("skills add de una ya instalada no la toca y explica --reinstall", () => {
  const cat = fx(["tdd"]);
  const { cwd, home } = instalada(cat);
  const runner = runnerPara(cat), lines = [];
  const r = agregar(cwd, home, cat, "tdd", { consent: "proyecto", runner, log: (l) => lines.push(l) });
  assert.equal(r.changed, false);
  assert.equal(runner.calls.length, 0);
  assert.match(lines.join("\n"), /ya está en el proyecto\. Para reemplazarla con la versión aprobada: tk skills add tdd --reinstall --install proyecto/);
});

test("--reinstall con permiso reemplaza la copia distinta, conserva la anterior y actualiza el registro", () => {
  const cat = fx(["tdd"]);
  const { cwd, home } = instalada(cat);
  editar(cwd);
  const lines = [], runner = runnerPara(cat);
  const t1 = () => new Date("2026-12-19T09:00:00.000Z");
  const r = agregar(cwd, home, cat, "tdd", { consent: "proyecto", reinstall: true, runner, now: t1, log: (l) => lines.push(l) });
  assert.equal(runner.calls.length, 1);
  assert.equal(r.code, 0);
  assert.equal(hashExternalDirV1(join(cwd, ".agents/skills/tdd")), cat.skills.tdd.integridad);
  const backups = readdirSync(join(cwd, ".agents/.tk-backup"));
  assert.equal(backups.length, 1);
  assert.equal(leer(join(cwd, ".agents/.tk-backup", backups[0], "SKILL.md")), "editado a mano\n");
  assert.equal(entrada(cwd, "tdd").instalado, t1().toISOString());
  assert.match(lines.join("\n"), /--reinstall: si la copia de tdd difiere de la aprobada, se reemplaza y la anterior se conserva/);
  assert.match(lines.join("\n"), /la copia anterior se conserva fuera de las rutas de los agentes/);
});

test("--reinstall que falla deja la copia y el registro anteriores idénticos", () => {
  const cat = fx(["tdd"]);
  const { cwd, home } = instalada(cat);
  editar(cwd);
  const lockAntes = leer(join(cwd, "toolkit.lock.json")), hashAntes = hashExternalDirV1(join(cwd, ".agents/skills/tdd")), pendingAntes = leer(join(cwd, "memory/pending.md"));
  const r = agregar(cwd, home, cat, "tdd", { consent: "proyecto", reinstall: true, runner: runnerPara(cat, { tdd: { status: 1 } }) });
  assert.equal(r.code, 1);
  assert.equal(leer(join(cwd, "toolkit.lock.json")), lockAntes);
  assert.equal(hashExternalDirV1(join(cwd, ".agents/skills/tdd")), hashAntes);
  assert.equal(leer(join(cwd, "memory/pending.md")), pendingAntes);
  assert.ok(!existsSync(join(cwd, ".agents/.tk-backup")));
});

test("--reinstall sin permiso (por la API) no llama al runner ni cambia nada", () => {
  const cat = fx(["tdd"]);
  const { cwd, home } = instalada(cat);
  editar(cwd);
  const lockAntes = leer(join(cwd, "toolkit.lock.json"));
  const runner = runnerPara(cat);
  agregar(cwd, home, cat, "tdd", { consent: "ninguno", reinstall: true, runner });
  assert.equal(runner.calls.length, 0);
  assert.equal(leer(join(cwd, "toolkit.lock.json")), lockAntes);
  assert.equal(leer(join(cwd, ".agents/skills/tdd/SKILL.md")), "editado a mano\n");
});

test("una global distinta nunca se sobrescribe, ni con --reinstall --install todos: conflicto y código 1", () => {
  const cat = fx(["grill-me"]);
  const { cwd, home } = preparar(cat);
  escribirArbol(join(home, ".agents/skills/grill-me"), [["SKILL.md", "la de mi máquina\n"]]);
  const runner = runnerPara(cat), lines = [];
  const r = agregar(cwd, home, cat, "grill-me", { consent: "todos", reinstall: true, runner, log: (l) => lines.push(l) });
  assert.equal(r.code, 1);
  assert.equal(runner.calls.length, 0);
  assert.equal(leer(join(home, ".agents/skills/grill-me/SKILL.md")), "la de mi máquina\n");
  assert.match(lines.join("\n"), /Conflicto: la copia global de grill-me existe con contenido distinto/);
  assert.equal(entrada(cwd, "grill-me").estado, "pendiente");
  assert.match(leer(join(cwd, "memory/pending.md")), /Revisar la skill `grill-me`: Conflicto/);
});

test("tk skills add sin consent (el valor por defecto) no instala nada aunque haya pins", () => {
  const cat = fx(["tdd", "grill-me"]);
  const { cwd, home } = preparar(cat);
  const runner = runnerPara(cat);
  const lines = [];
  for (const id of ["tdd", "grill-me"]) agregar(cwd, home, cat, id, { runner, log: (l) => lines.push(l) });
  assert.equal(runner.calls.length, 0);
  assert.deepEqual(["tdd", "grill-me"].map((id) => entrada(cwd, id).estado), ["pendiente", "pendiente"]);
  assert.match(lines.join("\n"), /Pendientes por consentimiento: 1\n/);
});

test("skills add: un paso manual (plugin o fuente web) nunca se ejecuta, ni con todos, y queda anotado con su motivo", () => {
  const cat = fx(BASE);
  const { cwd, home } = preparar(cat);
  const runner = runnerPara(cat);
  const lines = [];
  agregar(cwd, home, cat, "stripe", { consent: "todos", runner, log: (l) => lines.push(l) });
  assert.equal(runner.calls.length, 0);
  assert.equal(entrada(cwd, "stripe").estado, "pendiente");
  assert.match(lines.join("\n"), /Pasos manuales \(tk no los ejecutará\)[\s\S]*motivo: Fuente web/);
  assert.match(leer(join(cwd, "memory/pending.md")), /- Paso manual: /);
});

// ── skills remove ────────────────────────────────────────────────────────────

test("remove de una global: la desvincula del lock y nunca borra ni lanza un proceso", () => {
  const cat = fx(["grill-me"]);
  const { cwd, home } = instalada(cat, "grill-me");
  assert.equal(entrada(cwd, "grill-me").estado, "instalada");
  const lines = [];
  /** @type {any} */ let r;
  const lanzados = sinProcesos(() => { r = removeSkill(cwd, "grill-me", { catalog: cat, version: "0.0.0-test", consent: "todos", log: (l) => lines.push(l) }); });
  assert.deepEqual(lanzados, []);
  assert.equal(r.changed, true);
  assert.equal(entrada(cwd, "grill-me"), undefined);
  assert.ok(existsSync(join(home, ".agents/skills/grill-me/SKILL.md")), "la copia de la máquina sigue ahí");
  assert.ok(lstatSync(join(home, ".claude/skills/grill-me")).isSymbolicLink());
  assert.match(lines.join("\n"), /grill-me sigue instalada en la máquina \(global\); tk no la desinstala/);
});

test("remove de una local de tk, intacta y con permiso: retira solo su carpeta y su enlace; el de Claude, compartido, queda", () => {
  const cat = fx(["tdd"]);
  const { cwd } = instalada(cat);
  assert.equal(readlinkSync(join(cwd, ".hermes/skills/tdd")), "../../.agents/skills/tdd");
  /** @type {any} */ let r;
  const lanzados = sinProcesos(() => { r = removeSkill(cwd, "tdd", { catalog: cat, version: "0.0.0-test", consent: "proyecto", log: quiet }); });
  assert.deepEqual(lanzados, []);
  assert.equal(r.changed, true);
  assert.ok(!existsSync(join(cwd, ".agents/skills/tdd")));
  assert.ok(!existsSync(join(cwd, ".hermes/skills/tdd")) && !lstatSyncOrNull(join(cwd, ".hermes/skills/tdd")));
  assert.equal(readlinkSync(join(cwd, ".claude/skills")), "../.agents/skills");
  assert.equal(entrada(cwd, "tdd"), undefined);
  assert.ok(existsSync(join(cwd, ".agents/skills/cierre/SKILL.md")), "las demás siguen");
  assert.doesNotMatch(leer(join(cwd, "AGENTS.md")), /`tdd`/);
});
const lstatSyncOrNull = (p) => { try { return lstatSync(p); } catch { return null; } };

test("remove de una local de tk intacta pero sin permiso: no borra y lo dice", () => {
  const cat = fx(["tdd"]);
  const { cwd } = instalada(cat);
  const lines = [];
  const r = removeSkill(cwd, "tdd", { catalog: cat, version: "0.0.0-test", consent: "ninguno", log: (l) => lines.push(l) });
  assert.deepEqual([r.changed, r.code], [false, 0]);
  assert.ok(existsSync(join(cwd, ".agents/skills/tdd/SKILL.md")));
  assert.equal(entrada(cwd, "tdd").estado, "instalada");
  assert.match(lines.join("\n"), /No se borra sin tu permiso: tk skills remove tdd --install proyecto/);
});

test("remove de una local modificada no borra el contenido del usuario ni la suelta del lock: conflicto y código 1", () => {
  const cat = fx(["tdd"]);
  const { cwd } = instalada(cat);
  editar(cwd);
  const lines = [];
  const r = removeSkill(cwd, "tdd", { catalog: cat, version: "0.0.0-test", consent: "todos", log: (l) => lines.push(l) });
  assert.deepEqual([r.changed, r.conflict, r.code], [false, true, 1]);
  assert.equal(leer(join(cwd, ".agents/skills/tdd/SKILL.md")), "editado a mano\n");
  assert.equal(entrada(cwd, "tdd").estado, "instalada");
  assert.match(lines.join("\n"), /no coincide con lo que instaló tk/);
});

test("remove de una local antigua (sin gestor tk): no puede demostrar la propiedad, no borra ni ejecuta nada, solo desvincula", () => {
  const cat = fx(["tdd"]);
  const { cwd } = preparar(cat);
  escribirArbol(join(cwd, ".agents/skills/tdd"), [["SKILL.md", "la dejó npx skills\n"]]);
  const lock = lockDe(cwd);
  Object.assign(lock.skills.find((s) => s.id === "tdd"), { estado: "instalada", revision: SHA });
  writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify(lock));
  const lines = [];
  /** @type {any} */ let r;
  const lanzados = sinProcesos(() => { r = removeSkill(cwd, "tdd", { catalog: cat, version: "0.0.0-test", consent: "todos", log: (l) => lines.push(l) }); });
  assert.deepEqual(lanzados, []);
  assert.equal(r.changed, true);
  assert.equal(leer(join(cwd, ".agents/skills/tdd/SKILL.md")), "la dejó npx skills\n");
  assert.equal(entrada(cwd, "tdd"), undefined);
  assert.match(lines.join("\n"), /tk no puede demostrar que \.agents\/skills\/tdd sea suya/);
});

test("remove de una externa pendiente: quita la referencia y su línea de pending.md; no ejecuta nada", () => {
  const cat = fx(["tdd"]);
  const { cwd } = preparar(cat);
  assert.match(leer(join(cwd, "memory/pending.md")), /skill `tdd`/);
  /** @type {any} */ let r;
  const lanzados = sinProcesos(() => { r = removeSkill(cwd, "tdd", { catalog: cat, version: "0.0.0-test", consent: "todos", log: quiet }); });
  assert.deepEqual(lanzados, []);
  assert.equal(r.changed, true);
  assert.equal(entrada(cwd, "tdd"), undefined);
  assert.doesNotMatch(leer(join(cwd, "memory/pending.md")), /skill `tdd`/);
});

// ── doctor ───────────────────────────────────────────────────────────────────

const catTodas = () => fx(todasAuto());
// Las propias de máquina (nuevo-proyecto...) ya están en la máquina de prueba: doctor no tiene que echarlas en falta
function conPropiasGlobales(cat, home) {
  for (const s of Object.values(cat.skills)) if (s.origen === "propia" && s.scope === "global") cpSync(join(ROOT, "assets/skills", s.id), join(home, ".agents/skills", s.id), { recursive: true });
}
function proyectoVerde() {
  const cat = catTodas();
  const cwd = tmp(), home = tmp();
  conPropiasGlobales(cat, home);
  montar(cwd, cat, { home, consent: "todos", runner: runnerPara(cat) });
  return { cat, cwd, home };
}

test("doctor con externas aprobadas, intactas y verificadas: sin errores; solo avisa de las manuales pendientes (systematic-debugging y shadcn)", () => {
  const { cat, cwd, home } = proyectoVerde();
  const r = doctor(cwd, mantener(cat, home));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, ["Skill systematic-debugging pendiente de instalar a mano", "Skill shadcn pendiente de instalar a mano"]);
  assert.ok(r.ok.some((l) => /^tdd verificada: revisión 5a66678, contenido igual al aprobado/.test(l)), r.ok.join("\n"));
  assert.equal(doctorExit(r), 0);
  assert.equal(doctorExit(r, { strict: true }), 1, "una manual pendiente sigue siendo un aviso para --strict");
});

test("doctor con contenido alterado: error de integridad, sale 1, y --fix no la toca ni la da por buena", () => {
  const { cat, cwd, home } = proyectoVerde();
  editar(cwd);
  const lockAntes = leer(join(cwd, "toolkit.lock.json"));
  /** @type {any} */ let r;
  /** @type {any} */ let f;
  const lanzados = sinProcesos(() => { r = doctor(cwd, mantener(cat, home)); f = doctor(cwd, mantener(cat, home, { fix: true })); });
  assert.deepEqual(lanzados, [], "doctor --fix no descarga ni ejecuta instaladores");
  assert.ok(r.errors.some((e) => /tdd: \.agents\/skills\/tdd ya no coincide con la huella que anotó tk/.test(e)), r.errors.join("\n"));
  assert.equal(doctorExit(r), 1);
  assert.ok(f.errors.some((e) => /tdd/.test(e)));
  assert.ok(!f.fixed.some((l) => /tdd/.test(l)), f.fixed.join("\n"));
  assert.equal(leer(join(cwd, "toolkit.lock.json")), lockAntes, "--fix no cambia el hash para hacerlo pasar");
  assert.equal(leer(join(cwd, ".agents/skills/tdd/SKILL.md")), "editado a mano\n");
  assert.ok(!r.ok.some((l) => /tdd/.test(l)));
});

test("doctor --fix sobre contenido ajeno anotado sin huella: no descarga, no la rellena y el lock queda idéntico", () => {
  const cat = catTodas();
  const cwd = tmp(), home = tmp();
  montar(cwd, cat, { home });
  escribirArbol(join(cwd, ".agents/skills/tdd"), [["SKILL.md", "contenido ajeno\n"]]);
  const lock = lockDe(cwd);
  Object.assign(lock.skills.find((s) => s.id === "tdd"), { estado: "instalada" });
  writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify(lock, null, 2) + "\n");
  const lockAntes = leer(join(cwd, "toolkit.lock.json"));
  /** @type {any} */ let f;
  const lanzados = sinProcesos(() => { f = doctor(cwd, mantener(cat, home, { fix: true })); });
  assert.deepEqual(lanzados, []);
  assert.equal(leer(join(cwd, "toolkit.lock.json")), lockAntes);
  assert.equal(leer(join(cwd, ".agents/skills/tdd/SKILL.md")), "contenido ajeno\n");
  assert.ok(f.warnings.some((w) => /tdd: el lock la da por instalada sin huella; no verificable \(reinstálala con la versión aprobada: tk skills add tdd --reinstall --install proyecto\)/.test(w)), f.warnings.join("\n"));
});

test("doctor: una externa antigua sin huella (con o sin SHA válido, o con huella abreviada) nunca sale en verde y --strict sale 1", () => {
  const cat = catTodas();
  const casos = [
    { revision: null, hash: null },
    { revision: SHA, hash: null },
    { revision: SHA, hash: "sha256-0123456789abcdef" },
    { revision: null, hash: "sha256-0123456789abcdef" },
  ];
  for (const parche of casos) {
    const cwd = tmp(), home = tmp();
    montar(cwd, cat, { home });
    escribirArbol(join(cwd, ".agents/skills/tdd"), skillFiles("tdd"));
    const lock = lockDe(cwd);
    Object.assign(lock.skills.find((s) => s.id === "tdd"), { estado: "instalada", ...parche });
    writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify(lock));
    const r = doctor(cwd, mantener(cat, home));
    const w = r.warnings.filter((x) => /Skill tdd: /.test(x) && /no verificable/.test(x));
    assert.equal(w.length, 1, JSON.stringify(parche) + r.warnings.join("\n"));
    assert.ok(!r.ok.some((l) => /tdd/.test(l)), JSON.stringify(parche) + r.ok.join("\n"));
    assert.equal(doctorExit(r, { strict: true }), 1);
    assert.equal(doctorExit(r), r.errors.length ? 1 : 0);
  }
});

test("doctor: huella completa de una copia intacta pero sin aprobación en el catálogo: aviso de revisión no reconocida, nunca verde", () => {
  const cat = catTodas();
  const cwd = tmp(), home = tmp();
  montar(cwd, cat, { home, consent: "proyecto", runner: runnerPara(cat) });
  const r = doctor(cwd, mantener(real, home)); // el catálogo real no tiene pins
  assert.ok(r.warnings.some((w) => /Skill tdd: huella completa sin aprobación correspondiente.*revisión no reconocida/.test(w)), r.warnings.join("\n"));
  assert.ok(!r.ok.some((l) => /tdd/.test(l)));
  assert.equal(doctorExit(r, { strict: true }), 1);
});

test("doctor: la revisión del lock coincide con el pin pero la huella contradice al catálogo: error; otra revisión: aviso", () => {
  const cat = catTodas();
  const cwd = tmp(), home = tmp();
  montar(cwd, cat, { home, consent: "proyecto", runner: runnerPara(cat) });
  const distinta = fx(["tdd"], { tdd: { files: [["SKILL.md", "otra cosa\n"]] } }); // mismo SHA, otra huella
  const r1 = doctor(cwd, mantener(distinta, home));
  assert.ok(r1.errors.some((e) => /Skill tdd: el lock anota la revisión aprobada 5a66678 pero con otra huella/.test(e)), r1.errors.join("\n"));
  const otraRev = fx(["tdd"], { tdd: { files: [["SKILL.md", "otra cosa\n"]], revision: SHA2 } });
  const r2 = doctor(cwd, mantener(otraRev, home));
  assert.ok(r2.warnings.some((w) => /Skill tdd: revisión no reconocida \(el lock anota 5a66678 y el catálogo aprueba 9f1c7b3\)/.test(w)), r2.warnings.join("\n"));
  assert.ok(!r2.errors.some((e) => /Skill tdd/.test(e)));
});

test("doctor: una activación interrumpida es un error con su diagnóstico, no una skill certificada", () => {
  const { cat, cwd, home } = proyectoVerde();
  mkdirSync(join(cwd, ".agents/.tk-tx/tdd.lock"), { recursive: true });
  writeFileSync(join(cwd, ".agents/.tk-tx/tdd.lock/journal.json"), JSON.stringify({ id: "tdd", phase: "swapping", backup: ".agents/.tk-backup/tdd-x" }));
  const r = doctor(cwd, mantener(cat, home));
  assert.ok(r.errors.some((e) => /Activación interrumpida de tdd \(proyecto\): \.agents\/\.tk-tx\/tdd\.lock, fase swapping; la copia anterior está en \.agents\/\.tk-backup\/tdd-x\. tk no certifica/.test(e)), r.errors.join("\n"));
  assert.equal(doctorExit(r), 1);
});

test("doctor --fix enlaza Hermes a una copia verificada, pero no a una modificada", () => {
  const { cat, cwd, home } = proyectoVerde();
  rmSync(join(cwd, ".hermes/skills/tdd"));
  const sin = doctor(cwd, mantener(cat, home));
  assert.ok(sin.warnings.some((w) => /\.hermes\/skills\/tdd no existe: Hermes no verá la skill/.test(w)), sin.warnings.join("\n"));
  const f = doctor(cwd, mantener(cat, home, { fix: true }));
  assert.ok(f.fixed.includes(".hermes/skills/tdd enlazado"), f.fixed.join("\n"));
  assert.equal(readlinkSync(join(cwd, ".hermes/skills/tdd")), "../../.agents/skills/tdd");
  rmSync(join(cwd, ".hermes/skills/tdd"));
  editar(cwd);
  const g = doctor(cwd, mantener(cat, home, { fix: true }));
  assert.ok(!existsSync(join(cwd, ".hermes/skills/tdd")), "no se enlaza una copia que no está verificada");
  assert.ok(g.errors.some((e) => /tdd/.test(e)));
});

test("doctor: una global reutilizada con contenido aprobado indica la coincidencia sin afirmar procedencia; copias distintas, conflicto visible", () => {
  const cat = catTodas();
  const cwd = tmp(), home = tmp();
  conPropiasGlobales(cat, home);
  escribirArbol(join(home, ".agents/skills/grill-me"), skillFiles("grill-me"));
  montar(cwd, cat, { home, globalSkills: detectGlobalSkills(home) });
  const e = entrada(cwd, "grill-me");
  assert.deepEqual([e.estado, e.hash, e.revision, e.coincide], ["global", cat.skills["grill-me"].integridad, null, true]);
  const r = doctor(cwd, mantener(cat, home));
  assert.ok(r.ok.some((l) => /^grill-me: una copia global coincide con el contenido aprobado \(tk no afirma quién ni cuándo la instaló\)/.test(l)), r.ok.join("\n"));
  assert.ok(!r.warnings.some((w) => /grill-me/.test(w)), r.warnings.join("\n"));
  escribirArbol(join(home, ".claude/skills/grill-me"), [["SKILL.md", "otra versión\n"]]);
  const c = doctor(cwd, mantener(cat, home));
  assert.ok(c.warnings.some((w) => /grill-me: conflicto: hay 2 copias globales con contenido distinto \(.*tk no sustituye ninguna/.test(w)), c.warnings.join("\n"));
  assert.equal(leer(join(home, ".claude/skills/grill-me/SKILL.md")), "otra versión\n");
});

test("doctor: una global instalada por tk y modificada después es un error de integridad", () => {
  const { cat, cwd, home } = proyectoVerde();
  writeFileSync(join(home, ".agents/skills/grill-me/SKILL.md"), "tocada\n");
  const r = doctor(cwd, mantener(cat, home));
  assert.ok(r.errors.some((e) => /grill-me: ~\/\.agents\/skills\/grill-me ya no coincide con la huella que anotó tk/.test(e)), r.errors.join("\n"));
});

// ── detección, pending y resumen ─────────────────────────────────────────────

test("no existe un segundo camino de ejecución: new, add y doctor solo lanzan procesos por el runner inyectado (y git en new)", () => {
  const cat = fx(todasAuto());
  const cwd = tmp(), home = tmp();
  conPropiasGlobales(cat, home);
  const runner = runnerPara(cat);
  const lanzados = sinProcesos(() => {
    montar(cwd, cat, { home, consent: "todos", runner });
    removeSkill(cwd, "tdd", { catalog: cat, version: "0.0.0-test", consent: "todos", log: quiet });
    agregar(cwd, home, cat, "tdd", { consent: "todos", runner });
    doctor(cwd, mantener(cat, home, { fix: true }));
  }, (n, a) => n === "execFileSync" && a[0] === "git");
  assert.deepEqual(lanzados, []);
  assert.ok(runner.calls.length >= 8, "todo lo instalado pasó por el runner inyectado");
});

test("detect: ~/.hermes/skills cuenta entre los lugares de skills globales", () => {
  const home = tmp();
  escribirArbol(join(home, ".hermes/skills/humanizer"), [["SKILL.md", "x\n"]]);
  assert.deepEqual(detectGlobalSkills(home).humanizer.dirs, ["~/.hermes/skills"]);
});

test("updateExternalPending: sustituye la línea de esa skill donde estaba, añade las nuevas arriba y no toca lo demás", () => {
  const cwd = tmp();
  mkdirSync(join(cwd, "memory"));
  const base = "# Pendiente\n\n## ⏳ Abierto\n- Primero\n- Instalar la skill `a`: `x`\n- Otra cosa\n- Instalar la skill `b`: `y`\n\n## Hecho\n";
  writeFileSync(join(cwd, "memory/pending.md"), base);
  assert.equal(updateExternalPending(cwd, { drop: ["b"], add: ["- Reintentar la skill `a`: falló", "- Paso manual: z"] }), true);
  assert.equal(leer(join(cwd, "memory/pending.md")), "# Pendiente\n\n## ⏳ Abierto\n- Paso manual: z\n- Primero\n- Reintentar la skill `a`: falló\n- Otra cosa\n\n## Hecho\n");
  assert.equal(updateExternalPending(cwd, { add: ["- Paso manual: z"] }), false, "idempotente");
});

test("consentChoices: Ninguno es el valor inicial y solo se pregunta si hay algo que tk pueda instalar", () => {
  const conPins = externalSteps(fx(BASE), [{ id: "tdd" }, { id: "grill-me" }], AGENTES);
  const c = consentChoices(conPins);
  assert.equal(c.initialValue, "ninguno");
  assert.deepEqual(c.options.map((o) => o.value), ["todos", "proyecto", "obligatorios", "ninguno"]);
  assert.equal(c.askable, true);
  assert.equal(consentChoices(externalSteps(real, [{ id: "tdd" }], AGENTES)).askable, false, "con el catálogo sin pins no hay nada que autorizar");
});

test("summaryLines: las cantidades salen de los resultados y separan sin fijar, consentimiento, manuales, fallidas y conflictos", () => {
  const steps = [{ pinned: false }, { pinned: true }, { pinned: true }, { pinned: true }, { pinned: true }, {}, {}];
  const results = ["skipped", "skipped", "verified", "failed", "conflict", "manual", "reused"].map((status) => ({ status }));
  const out = summaryLines(steps, results).join("\n");
  for (const re of [/Instaladas y verificadas: 1\n/, /Reutilizadas: 1\n/, /Sin fijar en el catálogo \(instalación manual\): 1\n/, /Pendientes por consentimiento: 1\n/, /Pasos manuales: 1\n/, /Fallidas: 1\n/, /Conflictos: 1$/]) assert.match(out, re);
  assert.match(describeConsent(parseInstall("todos")), /autorizadas con --install todos/);
});

// TP-1218-D / 2A-B: skills de terceros. Solo se ejecuta lo que el catálogo aprueba (revisión e integridad
// completas) y con --install; sin pins, nada llega al runner. `skills remove` no desinstala globales ni
// lanza procesos, y doctor no da por verificado lo que no tiene huella completa.
// Todo con runner inyectado: ningún test sale a la red ni ejecuta nada.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { configFromFlags, execute } from "../src/new.mjs";
import { addSkill, removeSkill, doctor } from "../src/maintain.mjs";
import { externalSteps, runApproved, installApproved, runSteps } from "../src/external.mjs";
import * as wizard from "../src/wizard.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Estos tests fijan lo que pasa con un catálogo SIN pins (nada llega al runner): parten de una copia del
// real sin revisión ni integridad. Con las 24 fijadas del catálogo real, lo cubren external-cli.test.mjs
// y external-catalog.test.mjs.
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo/catalog.json"), "utf8"));
for (const s of Object.values(catalog.skills)) if (s.modo === "automatica") { delete s.revision; delete s.integridad; }
const tmp = () => mkdtempSync(join(tmpdir(), "toolkit-cierre-skills-"));
const quiet = () => {};
const AGENTES = ["claude-code", "codex", "hermes-agent"];
const MAINT = { catalog, root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk" };

// Un instalador de contenido de terceros no puede llegar al runner: el runner recibe la especificación del proceso
const sinInstaladores = (spec) => assert.fail(`tk lanzó un proceso: ${JSON.stringify(spec?.argv ?? spec)}`);
const config = () => configFromFlags(catalog,
  { preset: "landing", modules: ["testing"], options: {}, skills: ["tdd"], alsoInProject: [], description: "Web de prueba", design: { kind: "reference" } },
  { agents: AGENTES, globalSkills: {} }, { chosen: null });
const montar = (cwd, opts = {}) => execute(config(), catalog, { cwd, root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk", dryRun: false, log: quiet, ...opts });
const leerLock = (cwd) => JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
const ponLock = (cwd, f) => { const l = leerLock(cwd); f(l); writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify(l, null, 2) + "\n"); };
const entrada = (cwd, id) => leerLock(cwd).skills.find((s) => s.id === id);
const marcar = (cwd, id, cambios) => ponLock(cwd, (l) => Object.assign(l.skills.find((s) => s.id === id), cambios));

// ── fase 1: tk no ejecuta instaladores de terceros ───────────────────────────

test("tk new con un catálogo sin pins: ninguna llega al runner con ningún permiso y cada externa queda como instalación manual", () => {
  for (const consent of ["todos", "proyecto", "obligatorios", "ninguno"]) {
    const cwd = tmp(), lines = [];
    montar(cwd, { consent, runner: sinInstaladores, log: (l) => lines.push(l) });
    const tdd = entrada(cwd, "tdd");
    assert.equal(tdd.estado, "pendiente", consent);
    assert.equal(tdd.revision, null);
    assert.ok(!tdd.instalado, consent);
    const pending = readFileSync(join(cwd, "memory/pending.md"), "utf8");
    assert.match(pending, /Instalar la skill `tdd`: `npx skills add mattpocock\/skills --skill tdd .*` \(a mano; tk no ha verificado ese contenido\)/, consent);
    assert.match(lines.join("\n"), /instalación manual.*npx skills add mattpocock\/skills --skill tdd/, consent);
    assert.match(lines.join("\n"), /Sin fijar en el catálogo \(instalación manual\): 7\n/, consent);
  }
});

test("tk new --dry-run tampoco ejecuta nada y muestra el comando como manual", () => {
  const cwd = tmp(), lines = [];
  montar(cwd, { dryRun: true, consent: "todos", runner: sinInstaladores, log: (l) => lines.push(l) });
  assert.match(lines.join("\n"), /instalación manual/);
  assert.doesNotMatch(lines.join("\n"), /ejecutaría/);
});

test("tk skills add con un catálogo sin pins: ni con --install todos llega al runner; queda pendiente con su línea manual", () => {
  const cwd = tmp(), lines = [];
  montar(cwd, { runner: sinInstaladores });
  addSkill(cwd, "emil-design-eng", { ...MAINT, consent: "todos", runner: sinInstaladores, log: (l) => lines.push(l) });
  const e = entrada(cwd, "emil-design-eng");
  assert.equal(e.estado, "pendiente");
  assert.equal(e.revision, null);
  assert.ok(!e.instalado);
  assert.match(readFileSync(join(cwd, "memory/pending.md"), "utf8"), /Instalar la skill `emil-design-eng`: `npx skills add .*` \(a mano; tk no ha verificado ese contenido\)/);
  assert.match(lines.join("\n"), /instalación manual/);
});

test("ningún paso de instalación del catálogo está aprobado (sin pins), y runApproved no llama nunca al runner", () => {
  const todos = externalSteps(catalog, Object.keys(catalog.skills).map((id) => ({ id })), AGENTES);
  const runs = todos.filter((s) => s.kind === "run");
  assert.ok(runs.length > 10, "el catálogo debe traer instaladores para que el test diga algo");
  assert.ok(runs.every((s) => installApproved(s, catalog) === false));
  // Con consentimiento total y sin pins en el catálogo: cada paso vuelve como omitido o manual, y el runner no se toca
  const res = runApproved(todos, { catalog, cwd: tmp(), home: tmp(), consent: "todos", runner: () => assert.fail("no debe ejecutar nada") });
  assert.equal(res.length, todos.length);
  assert.ok(res.every((r) => r.status === "skipped" || r.status === "manual"), res.map((r) => r.status).join());
});

// ── el runner por defecto no ejecuta nada bajo los tests ─────────────────────

test("el runner por defecto se niega a ejecutar bajo node --test, aunque un mutante apruebe instaladores", () => {
  // argv inofensivo: si el runner no se negara, solo se lanzaría `node --version`
  const paso = { id: "x", kind: "run", argv: ["node", "--version"], text: "node --version" };
  assert.throws(() => runSteps([paso], { cwd: tmp() }), /no ejecuta instaladores bajo los tests/);
});

// ── wizard: enseña el plan y pregunta con Ninguno de inicio ──────────────────

const capturar = async (f) => {
  const salida = [];
  const escribir = process.stdout.write;
  process.stdout.write = (t) => { salida.push(String(t)); return true; };
  try { await f(); } finally { process.stdout.write = escribir; }
  return salida.join("");
};

test("el wizard enseña el plan (comando y advertencia) y ya no ofrece una vía de solo-manual", async () => {
  const steps = externalSteps(catalog, [{ id: "tdd" }, { id: "grill-me" }], AGENTES);
  const out = await capturar(() => wizard.showPlan(steps));
  assert.match(out, /npx skills add mattpocock\/skills --skill tdd/);
  assert.match(out, /npx skills add mattpocock\/skills --skill grill-me -g/);
  assert.match(out, /tk no la ejecuta ni ha verificado ese contenido/);
  assert.doesNotMatch(out, /Ejecuto/);
  assert.equal("showManualInstalls" in wizard, false);
  assert.equal(typeof wizard.askConsent, "function");
});

test("el wizard no pregunta nada si ninguna skill tiene revisión aprobada: no hay nada que autorizar y devuelve ninguno", async () => {
  const steps = externalSteps(catalog, [{ id: "tdd" }, { id: "grill-me" }], AGENTES);
  let v;
  const out = await capturar(async () => { v = await wizard.askConsent(steps); });
  assert.equal(v, "ninguno");
  assert.match(out, /no hay nada que autorizar/);
});

// ── 12-18-002: remove no desinstala globales ─────────────────────────────────

test("skills remove de una global instalada no ejecuta nada, la quita del lock y avisa de que sigue en la máquina", () => {
  const cwd = tmp(), lines = [];
  montar(cwd, { runner: sinInstaladores });
  marcar(cwd, "humanizer", { estado: "instalada" });
  const r = removeSkill(cwd, "humanizer", { ...MAINT, consent: "todos", log: (l) => lines.push(l) });
  assert.equal(r.changed, true);
  assert.equal(entrada(cwd, "humanizer"), undefined);
  assert.doesNotMatch(readFileSync(join(cwd, "AGENTS.md"), "utf8"), /`humanizer`/);
  assert.match(lines.join("\n"), /humanizer.*sigue instalada en la máquina/);
});

test("skills remove de una global reutilizada (estado global) tampoco ejecuta nada y avisa", () => {
  const cwd = tmp(), lines = [];
  montar(cwd, { runner: sinInstaladores });
  marcar(cwd, "grill-me", { estado: "global" });
  removeSkill(cwd, "grill-me", { ...MAINT, consent: "todos", log: (l) => lines.push(l) });
  assert.equal(entrada(cwd, "grill-me"), undefined);
  assert.match(lines.join("\n"), /grill-me.*sigue instalada en la máquina/);
});

test("skills remove de una externa local de antes (sin huella de tk): no ejecuta npx ni borra su carpeta, solo la desvincula", () => {
  const cwd = tmp(), lines = [];
  montar(cwd, { runner: sinInstaladores });
  marcar(cwd, "tdd", { estado: "instalada" });
  mkdirSync(join(cwd, ".agents/skills/tdd"), { recursive: true });
  writeFileSync(join(cwd, ".agents/skills/tdd/SKILL.md"), "de antes\n");
  const r = removeSkill(cwd, "tdd", { ...MAINT, consent: "todos", log: (l) => lines.push(l) });
  assert.equal(r.changed, true);
  assert.equal(readFileSync(join(cwd, ".agents/skills/tdd/SKILL.md"), "utf8"), "de antes\n");
  assert.equal(entrada(cwd, "tdd"), undefined);
  assert.match(lines.join("\n"), /tk no puede demostrar que \.agents\/skills\/tdd sea suya/);
});

test("skills remove sigue protegiendo las propias del flujo", () => {
  const cwd = tmp();
  montar(cwd, { runner: sinInstaladores });
  assert.throws(() => removeSkill(cwd, "cierre", { ...MAINT, consent: "todos", log: quiet }), /parte del flujo/);
});

// ── 12-11-004, parte externa: doctor no da por verificado lo que no tiene huella ─

test("doctor: una externa instalada en un lock viejo y sin hash sale como no verificable, nunca en ok", () => {
  const cwd = tmp();
  montar(cwd, { runner: sinInstaladores });
  marcar(cwd, "tdd", { estado: "instalada", revision: "0123456789abcdef0123456789abcdef01234567" });
  mkdirSync(join(cwd, ".agents/skills/tdd"), { recursive: true });
  writeFileSync(join(cwd, ".agents/skills/tdd/SKILL.md"), "x\n");
  const r = doctor(cwd, MAINT);
  assert.ok(r.warnings.some((w) => /tdd.*no verificable/.test(w)), r.warnings.join("\n"));
  assert.ok(!r.ok.some((l) => /tdd/.test(l)), r.ok.join("\n"));
  assert.ok(!r.warnings.some((w) => /tdd.*tk skills add/.test(w)), "no debe prometer una reinstalación automática");
});

test("doctor --fix no rellena hash ni revisión de una externa global con lo que hay en disco", () => {
  const cwd = tmp(), home = tmp();
  montar(cwd, { runner: sinInstaladores });
  marcar(cwd, "humanizer", { estado: "global", hash: null, revision: null });
  mkdirSync(join(home, ".agents/skills/humanizer"), { recursive: true });
  writeFileSync(join(home, ".agents/skills/humanizer/SKILL.md"), "contenido de terceros\n");
  const opts = { ...MAINT, home, globalSkills: { humanizer: { dirs: ["~/.agents/skills"] } } };
  const sin = doctor(cwd, opts);
  assert.ok(sin.warnings.some((w) => /humanizer.*no verificable/.test(w)), sin.warnings.join("\n"));
  const fix = doctor(cwd, { ...opts, fix: true });
  assert.ok(fix.warnings.some((w) => /humanizer.*no verificable/.test(w)), fix.warnings.join("\n"));
  assert.ok(!fix.fixed.some((l) => /humanizer/.test(l)), fix.fixed.join("\n"));
  const h = entrada(cwd, "humanizer");
  assert.ok(!h.hash, "el --fix no legitima lo que hay en disco");
  assert.ok(!h.revision);
});

test("doctor: una externa global instalada sin hash da un solo aviso de huella, no dos", () => {
  const cwd = tmp();
  montar(cwd, { runner: sinInstaladores });
  marcar(cwd, "humanizer", { estado: "instalada", hash: null });
  const r = doctor(cwd, MAINT);
  assert.equal(r.warnings.filter((w) => /humanizer.*huella/.test(w)).length, 1, r.warnings.join("\n"));
});

test("doctor: una externa pendiente avisa de instalación manual sin afirmar que está instalada", () => {
  const cwd = tmp();
  montar(cwd, { runner: sinInstaladores });
  const r = doctor(cwd, MAINT);
  const w = r.warnings.find((x) => /tdd.*pendiente/.test(x));
  assert.ok(w, r.warnings.join("\n"));
  assert.match(w, /a mano/);
  assert.ok(!r.ok.some((l) => /tdd/.test(l)));
});

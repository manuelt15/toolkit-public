// TP-1218-2A-A: plan, aprobación, consentimiento y ejecución de externas (src/external.mjs).
// El runner es falso y escribe fixtures; cada decisión se comprueba contra ficheros reales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  externalSteps, installApproved, runApproved, consentAllows, summarizeResults, exitCodeFor, CONSENTS,
} from "../src/external.mjs";
import { buildAddArgv, resolveSkillsCli } from "../src/external-stage.mjs";
import { hashExternalDirV1 } from "../src/external-integrity.mjs";
import { SHA, SHA2, tmp, entradaAprobada, catalogoCon, fakeRunner, escribirArbol, skillFiles } from "./external-fixtures.mjs";

const AGENTES = ["claude-code", "codex", "hermes-agent"];
const NOW = () => new Date("2026-12-18T12:00:00.000Z");
const { cli } = resolveSkillsCli();

const pTdd = entradaAprobada({ id: "tdd", scope: "proyecto", nivel: "opcional" });
const pShadcn = entradaAprobada({ id: "shadcn", repo: "shadcn-ui/ui", scope: "proyecto", nivel: "obligatoria" });
const gGrill = entradaAprobada({ id: "grill-me", scope: "global", nivel: "recomendada" });
const sinPins = { id: "emil-design-eng", origen: "externa", modo: "automatica", repo: "emilkowalski/skills", ruta: "skills/emil-design-eng/SKILL.md", scope: "proyecto", nivel: "recomendada", instalar: "npx skills add emilkowalski/skills --skill emil-design-eng {agentes}" };
const manual = { id: "stripe", origen: "externa", modo: "manual", repo: "docs.stripe.com", motivo_manual: "Fuente web sin commit Git", instalar: "npx skills add https://docs.stripe.com {agentes}", plugin_claude: "stripe@claude-plugins-official", scope: "proyecto", nivel: "recomendada" };
const catalog = catalogoCon(pTdd, pShadcn, gGrill, sinPins, manual);
const TODOS = ["tdd", "shadcn", "grill-me", "emil-design-eng", "stripe"].map((id) => ({ id }));

// Un runner que sirve a varios ids (lee --skill del argv) y guarda todo lo recibido
function multi(opts = {}) {
  const calls = [];
  const r = (spec) => {
    calls.push(spec);
    const id = spec.argv[spec.argv.indexOf("--skill") + 1];
    return fakeRunner(catalog.skills[id], opts[id] ?? {})(spec);
  };
  r.calls = calls;
  return r;
}
const entorno = () => ({ cwd: tmp("toolkit-ext-cwd-"), home: tmp("toolkit-ext-home-"), tmpBase: tmp("toolkit-ext-base-") });
const correr = (steps, o = {}) => {
  const e = entorno();
  const lines = [];
  const runner = o.runner ?? multi();
  const results = runApproved(steps, { catalog, ...e, now: NOW, log: (l) => lines.push(l), runner, ...o });
  return { results, lines, runner, ...e };
};
const plan = (selections = /** @type {any[]} */ (TODOS), agents = AGENTES) => externalSteps(catalog, selections, agents);
const estado = (results) => Object.fromEntries(results.filter((r) => r.status !== "manual").map((r) => [r.id, r.status]));

// ── consentimiento ───────────────────────────────────────────────────────────

test("consentAllows: la matriz de los cuatro valores", () => {
  const glob = { scope: "global", nivel: "recomendada" }, proy = { scope: "proyecto", nivel: "opcional" }, obl = { scope: "proyecto", nivel: "obligatoria" };
  assert.deepEqual(CONSENTS, ["todos", "proyecto", "obligatorios", "ninguno"]);
  const m = (c) => [glob, proy, obl].map((e) => consentAllows(c, e));
  assert.deepEqual(m("todos"), [true, true, true]);
  assert.deepEqual(m("proyecto"), [false, true, true]);
  assert.deepEqual(m("obligatorios"), [false, false, true]);
  assert.deepEqual(m("ninguno"), [false, false, false]);
});

test("consentAllows: sin valor explícito o con uno inválido no se autoriza nada (--yes no concede permiso)", () => {
  for (const c of [undefined, null, true, "TODOS", "yes", "all", "", 1, {}, ["todos"]]) {
    assert.equal(consentAllows(c, { scope: "global", nivel: "obligatoria" }), false, String(c));
    assert.equal(consentAllows(c, { scope: "proyecto", nivel: "obligatoria" }), false, String(c));
  }
});

// ── el plan ──────────────────────────────────────────────────────────────────

test("externalSteps: automática con pins trae argv exacto y pinned; sin pins es instrucción manual sin argv", () => {
  const steps = plan([{ id: "tdd" }, { id: "emil-design-eng" }], ["codex"]);
  const [a, b] = steps;
  assert.equal(a.kind, "run");
  assert.equal(a.pinned, true);
  assert.deepEqual(a.argv, buildAddArgv({ cli, repo: "mattpocock/skills", revision: SHA, id: "tdd" }));
  assert.equal(a.text, a.argv.join(" "));
  assert.deepEqual([a.revision, a.integridad, a.ruta, a.scope], [SHA, pTdd.integridad, "skills/tdd/SKILL.md", "proyecto"]);
  assert.deepEqual(a.agents, ["codex"]);
  assert.equal(b.kind, "run");
  assert.equal(b.pinned, false);
  assert.equal(b.argv, null);
  assert.equal(b.revision, null);
  assert.match(b.text, /^npx skills add emilkowalski\/skills --skill emil-design-eng -a codex$/);
});

test("externalSteps: manuales nunca son run; plugin de Claude aparte; usarGlobal es reutilizada; agentes desconocidos fuera", () => {
  const steps = plan([{ id: "stripe" }, { id: "grill-me", usarGlobal: true }, { id: "tdd" }], ["claude-code", "codex", "--evil"]);
  assert.deepEqual(steps.map((s) => [s.id, s.kind]), [["stripe", "manual"], ["stripe", "manual"], ["grill-me", "reused"], ["tdd", "run"]]);
  assert.match(steps[0].text, /plugin install stripe@claude-plugins-official/);
  assert.equal(steps[1].motivo, "Fuente web sin commit Git");
  assert.ok(!steps[1].text.includes("claude-code"));
  assert.deepEqual(steps[3].agents, ["claude-code", "codex"]);
  assert.deepEqual(plan([{ id: "stripe" }], ["claude-code"]).map((s) => s.kind), ["manual"], "solo Claude y plugin: no hay segunda representación");
  assert.deepEqual(plan([{ id: "inventada" }, { id: "__proto__" }]), []);
});

// ── aprobación ───────────────────────────────────────────────────────────────

test("installApproved: solo una automática con pins completos y un paso que coincide exactamente con el catálogo", () => {
  const [tdd] = plan([{ id: "tdd" }]);
  assert.equal(installApproved(tdd, catalog), true);
  assert.equal(installApproved(tdd), false, "sin catálogo no hay aprobación");
  assert.equal(installApproved(tdd, { skills: {} }), false);
  for (const cambio of [{ revision: SHA2 }, { integridad: gGrill.integridad }, { repo: "otro/repo" }, { ruta: "skills/otra/SKILL.md" }, { scope: "global" }, { id: "shadcn" }, { kind: "manual" }, { id: "__proto__" }]) {
    assert.equal(installApproved({ ...tdd, ...cambio }, catalog), false, JSON.stringify(cambio));
  }
  const [sp] = plan([{ id: "emil-design-eng" }]);
  assert.equal(installApproved(sp, catalog), false, "sin pins en el catálogo");
  assert.equal(installApproved({ ...sp, revision: SHA, integridad: pTdd.integridad }, catalog), false, "el paso no puede aportar los pins");
  const [st] = plan([{ id: "stripe" }], ["codex"]);
  assert.equal(installApproved({ ...st, kind: "run", revision: SHA, integridad: pTdd.integridad }, catalog), false, "una manual no se ejecuta aunque el paso diga run");
  const cat2 = catalogoCon({ ...pTdd, revision: "main" });
  assert.equal(installApproved(tdd, cat2), false, "el catálogo vuelve a validarse en ejecución");
});

// ── ejecución ────────────────────────────────────────────────────────────────

test("sin consentimiento o con uno inválido: todo pendiente, ni proceso ni carpeta temporal", () => {
  for (const consent of ["ninguno", undefined, true, "yes"]) {
    const { results, runner, tmpBase, cwd } = correr(plan(), { consent });
    assert.equal(runner.calls.length, 0, String(consent));
    assert.deepEqual(readdirSync(tmpBase), []);
    assert.ok(!existsSync(join(cwd, ".agents")));
    assert.equal(results.filter((r) => r.status === "verified").length, 0);
    const tdd = results.find((r) => r.id === "tdd");
    assert.equal(tdd.status, "skipped");
    assert.match(tdd.reason, /consentimiento/);
  }
});

test("consentimiento proyecto, obligatorios y todos: cada uno instala exactamente lo suyo", () => {
  const casos = {
    proyecto: { tdd: "verified", shadcn: "verified", "grill-me": "skipped", "emil-design-eng": "skipped" },
    obligatorios: { tdd: "skipped", shadcn: "verified", "grill-me": "skipped", "emil-design-eng": "skipped" },
    todos: { tdd: "verified", shadcn: "verified", "grill-me": "verified", "emil-design-eng": "skipped" },
  };
  for (const [consent, esperado] of Object.entries(casos)) {
    const { results, home, cwd } = correr(plan(), { consent });
    assert.deepEqual(estado(results), esperado, consent);
    assert.equal(existsSync(join(cwd, ".agents/skills/tdd")), esperado.tdd === "verified", consent);
    assert.equal(existsSync(join(cwd, ".agents/skills/shadcn")), esperado.shadcn === "verified", consent);
    assert.equal(existsSync(join(home, ".agents/skills/grill-me")), esperado["grill-me"] === "verified", consent);
    assert.ok(!existsSync(join(cwd, ".agents/skills/emil-design-eng")), "sin pins nunca se instala");
  }
});

test("el resultado por paso lleva id, ámbito, estado, revisión, huella, fecha y motivo, y la huella es la real del disco", () => {
  const { results, cwd } = correr(plan([{ id: "tdd" }]), { consent: "proyecto" });
  assert.equal(results.length, 1);
  const r = results[0];
  assert.deepEqual([r.id, r.scope, r.status, r.revision, r.hash, r.installedAt], ["tdd", "proyecto", "verified", SHA, pTdd.integridad, "2026-12-18T12:00:00.000Z"]);
  assert.equal(typeof r.reason, "string");
  assert.equal(hashExternalDirV1(join(cwd, ".agents/skills/tdd")), r.hash);
  assert.deepEqual(r.links.sort(), [".claude/skills", ".hermes/skills/tdd"]);
});

test("hay un resultado por paso y en orden, también para manuales, reutilizadas y omitidas", () => {
  const steps = plan([{ id: "stripe" }, { id: "grill-me", usarGlobal: true }, { id: "emil-design-eng" }, { id: "tdd" }]);
  const { results } = correr(steps, { consent: "todos" });
  assert.deepEqual(results.map((r) => [r.id, r.status]), [["stripe", "manual"], ["stripe", "manual"], ["grill-me", "reused"], ["emil-design-eng", "skipped"], ["tdd", "verified"]]);
  assert.deepEqual(summarizeResults(results), { verified: 1, reused: 1, skipped: 1, manual: 2, failed: 0, conflict: 0 });
  assert.equal(exitCodeFor(results), 0, "manuales y omitidas no son fallo");
});

test("--dry-run: ni carpeta temporal, ni proceso, ni escritura, ni siquiera con consentimiento total", () => {
  const { results, runner, tmpBase, cwd, home } = correr(plan(), { consent: "todos", dryRun: true });
  assert.equal(runner.calls.length, 0);
  assert.deepEqual(readdirSync(tmpBase), []);
  assert.deepEqual(readdirSync(cwd), []);
  assert.deepEqual(readdirSync(home), []);
  assert.match(results.find((r) => r.id === "tdd").reason, /dry-run/);
  assert.ok(results.every((r) => r.status !== "verified"));
});

test("los argumentos se reconstruyen desde el catálogo: un argv forjado en el paso no llega al runner", () => {
  const [tdd] = plan([{ id: "tdd" }]);
  const forjado = { ...tdd, argv: ["/bin/sh", "-c", "echo pwned"], text: "echo pwned", agents: ["codex"] };
  const { runner, results } = correr([forjado], { consent: "proyecto" });
  assert.equal(runner.calls.length, 1);
  assert.deepEqual(runner.calls[0].argv, buildAddArgv({ cli, repo: "mattpocock/skills", revision: SHA, id: "tdd" }));
  assert.equal(results[0].status, "verified");
});

test("un paso que no coincide con el catálogo (revisión, huella, repo, ruta o ámbito) no se ejecuta", () => {
  const [tdd] = plan([{ id: "tdd" }]);
  for (const cambio of [{ revision: SHA2 }, { integridad: gGrill.integridad }, { repo: "otro/repo" }, { ruta: "x/SKILL.md" }, { scope: "global" }]) {
    const { runner, results } = correr([{ ...tdd, ...cambio }], { consent: "todos" });
    assert.equal(runner.calls.length, 0, JSON.stringify(cambio));
    assert.equal(results[0].status, "skipped");
  }
});

test("el aviso y el comando completo salen ANTES de que el runner reciba nada", () => {
  const avisada = { ...pTdd, aviso: "riesgo conocido: lanza Chrome" };
  const cat = catalogoCon(avisada);
  const lines = [];
  let vistas = /** @type {string[]} */ ([]);
  const base = fakeRunner(avisada);
  const runner = (spec) => { vistas = [...lines]; return base(spec); };
  const e = entorno();
  runApproved(externalSteps(cat, [{ id: "tdd" }], AGENTES), { catalog: cat, ...e, consent: "proyecto", now: NOW, log: (l) => lines.push(l), runner });
  assert.ok(vistas.some((l) => /aviso de tdd: riesgo conocido/.test(l)));
  const iAviso = vistas.findIndex((l) => /aviso de tdd/.test(l)), iCmd = vistas.findIndex((l) => l.startsWith("→ Ejecutando: ") && l.includes(`mattpocock/skills@${SHA} --skill tdd`));
  assert.ok(iAviso >= 0 && iCmd > iAviso, vistas.join("\n"));
  assert.ok(lines.some((l) => /^✓ tdd instalada y verificada · proyecto · 5a66678$/.test(l)), lines.join("\n"));
});

// ── fallos, conflictos y reutilización ───────────────────────────────────────

test("un fallo no arrastra a las demás: se informa, el resto termina y el código de salida es 1", () => {
  const runner = multi({ tdd: { commit: SHA2 } });
  const { results, cwd } = correr(plan([{ id: "tdd" }, { id: "shadcn" }]), { consent: "proyecto", runner });
  assert.deepEqual(results.map((r) => [r.id, r.status]), [["tdd", "failed"], ["shadcn", "verified"]]);
  assert.match(results[0].reason, /commit/);
  assert.equal(results[0].code, "commit-mismatch");
  assert.ok(!existsSync(join(cwd, ".agents/skills/tdd")), "nada del fallido queda activado");
  assert.ok(existsSync(join(cwd, ".agents/skills/shadcn/SKILL.md")));
  assert.equal(exitCodeFor(results), 1);
  assert.deepEqual(summarizeResults(results), { verified: 1, reused: 0, skipped: 0, manual: 0, failed: 1, conflict: 0 });
});

test("un conflicto también da 1, y se detecta antes de descargar nada", () => {
  const e = entorno();
  escribirArbol(join(e.home, ".agents/skills/grill-me"), [["SKILL.md", "otra\n"]]);
  const runner = multi();
  const results = runApproved(plan([{ id: "grill-me" }]), { catalog, ...e, consent: "todos", reinstall: true, now: NOW, log: () => {}, runner });
  assert.equal(results[0].status, "conflict");
  assert.equal(runner.calls.length, 0, "sin red para un conflicto");
  assert.equal(exitCodeFor(results), 1);
  assert.equal(readFileSync(join(e.home, ".agents/skills/grill-me/SKILL.md"), "utf8"), "otra\n");
});

test("contenido ya idéntico al aprobado: reutilizada, sin proceso ni descarga", () => {
  const e = entorno();
  escribirArbol(join(e.cwd, ".agents/skills/tdd"), skillFiles("tdd"));
  const runner = multi();
  const results = runApproved(plan([{ id: "tdd" }]), { catalog, ...e, consent: "proyecto", now: NOW, log: () => {}, runner });
  assert.deepEqual([results[0].status, results[0].revision, results[0].hash], ["reused", null, pTdd.integridad]);
  assert.equal(runner.calls.length, 0);
  assert.deepEqual(readdirSync(e.tmpBase), []);
});

test("reinstalación local autorizada: conserva la anterior y el resultado lo dice", () => {
  const e = entorno();
  escribirArbol(join(e.cwd, ".agents/skills/tdd"), [["SKILL.md", "del usuario\n"]]);
  const sin = runApproved(plan([{ id: "tdd" }]), { catalog, ...e, consent: "proyecto", now: NOW, log: () => {}, runner: multi() });
  assert.equal(sin[0].status, "conflict");
  assert.match(sin[0].reason, /--reinstall/);
  const con = runApproved(plan([{ id: "tdd" }]), { catalog, ...e, consent: "proyecto", reinstall: true, now: NOW, log: () => {}, runner: multi() });
  assert.equal(con[0].status, "verified");
  assert.match(con[0].previous, /^\.agents\/\.tk-backup\/tdd-/);
  assert.equal(readFileSync(join(e.cwd, con[0].previous, "SKILL.md"), "utf8"), "del usuario\n");
});

test("la carpeta temporal se borra siempre, también tras éxito", () => {
  const { tmpBase } = correr(plan([{ id: "tdd" }, { id: "shadcn" }]), { consent: "proyecto", runner: multi({ shadcn: { status: 2 } }) });
  assert.deepEqual(readdirSync(tmpBase), []);
});

// ── el lock del proyecto (persist) puede deshacer la activación ──────────────

test("persist se llama con el resultado ya verificado y, si va bien, se confirma", () => {
  const vistos = [];
  const e = entorno();
  const results = runApproved(plan([{ id: "tdd" }]), { catalog, ...e, consent: "proyecto", now: NOW, log: () => {}, runner: multi(), persist: (r, step) => { vistos.push([r.status, r.hash, step.id, existsSync(join(e.cwd, ".agents/skills/tdd/SKILL.md"))]); } });
  assert.deepEqual(vistos, [["verified", pTdd.integridad, "tdd", true]]);
  assert.equal(results[0].status, "verified");
  assert.deepEqual(readdirSync(join(e.cwd, ".agents")), ["skills"], "sin reservas ni diarios tras confirmar");
});

test("si persist falla, se revierte esa skill: no queda copia ni enlaces y el resultado es failed", () => {
  const e = entorno();
  const results = runApproved(plan([{ id: "tdd" }, { id: "shadcn" }]), { catalog, ...e, consent: "proyecto", now: NOW, log: () => {}, runner: multi(), persist: (r) => { if (r.id === "tdd") throw new Error("disco lleno"); } });
  assert.deepEqual(results.map((r) => [r.id, r.status]), [["tdd", "failed"], ["shadcn", "verified"]]);
  assert.equal(results[0].code, "persist");
  assert.match(results[0].reason, /disco lleno/);
  assert.ok(!existsSync(join(e.cwd, ".agents/skills/tdd")));
  assert.ok(!existsSync(join(e.cwd, ".hermes/skills/tdd")));
  assert.ok(existsSync(join(e.cwd, ".agents/skills/shadcn/SKILL.md")));
});

test("si persist falla en una reinstalación, vuelve la copia anterior exactamente", () => {
  const e = entorno();
  escribirArbol(join(e.cwd, ".agents/skills/tdd"), [["SKILL.md", "del usuario\n"], ["mio.txt", "mío"]]);
  const results = runApproved(plan([{ id: "tdd" }]), { catalog, ...e, consent: "proyecto", reinstall: true, now: NOW, log: () => {}, runner: multi(), persist: () => { throw new Error("EIO"); } });
  assert.equal(results[0].status, "failed");
  assert.match(results[0].reason, /restaurado/);
  assert.equal(readFileSync(join(e.cwd, ".agents/skills/tdd/SKILL.md"), "utf8"), "del usuario\n");
  assert.equal(readFileSync(join(e.cwd, ".agents/skills/tdd/mio.txt"), "utf8"), "mío");
  assert.ok(!existsSync(join(e.cwd, ".agents/.tk-backup")));
});

// ── el guard ─────────────────────────────────────────────────────────────────

test("sin runner inyectado, bajo node --test, runApproved con pins y consentimiento no lanza nada y no deja rastro", () => {
  const e = entorno();
  assert.throws(() => runApproved(plan([{ id: "tdd" }]), { catalog, ...e, consent: "todos", now: NOW, log: () => {} }), (/** @type {any} */ x) => x.code === "TK_TEST_GUARD");
  assert.deepEqual(readdirSync(e.tmpBase), []);
  assert.deepEqual(readdirSync(e.cwd), []);
});

test("con una copia del catálogo real sin pins tampoco se lanza nada aunque se pida todo", () => {
  const real = JSON.parse(readFileSync(new URL("../catalogo/catalog.json", import.meta.url), "utf8"));
  for (const s of Object.values(real.skills)) if (s.modo === "automatica") { delete s.revision; delete s.integridad; }
  const steps = externalSteps(real, Object.keys(real.skills).map((id) => ({ id })), AGENTES);
  const e = entorno();
  const calls = [];
  const res = runApproved(steps, { catalog: real, ...e, consent: "todos", now: NOW, log: () => {}, runner: (s) => { calls.push(s); throw new Error("no debe llamarse"); } });
  assert.deepEqual(calls, []);
  assert.ok(res.every((r) => r.status === "skipped" || r.status === "manual"));
});

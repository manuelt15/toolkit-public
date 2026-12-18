// Tests con node:test. Ninguno toca el HOME real: todos usan carpetas temporales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, cpSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { detect, detectGlobalSkills, globalSkillDir } from "../src/detect.mjs";
import { planSkills, resolveModules } from "../src/plan.mjs";
import { configFromFlags, execute } from "../src/new.mjs";
import { externalSteps } from "../src/external.mjs";
import { detectIdentities } from "../src/identity.mjs";
import { existsSync, readlinkSync } from "node:fs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo", "catalog.json"), "utf8"));
const tmp = () => mkdtempSync(join(tmpdir(), "toolkit-test-"));
const ids = (list) => list.map((s) => s.id);

// ── build del catálogo ──────────────────────────────────────────────────────

test("catalog.json commiteado está al día", () => {
  const r = spawnSync(process.execPath, [join(ROOT, "scripts/build-catalog.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

function copyRepo() {
  const dir = tmp();
  for (const d of ["modulos", "arquitecturas", "catalogo", "assets", "scripts", "src"]) cpSync(join(ROOT, d), join(dir, d), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  return dir;
}
const build = (dir) => spawnSync(process.execPath, [join(dir, "scripts/build-catalog.mjs")], { encoding: "utf8" });

test("build falla si un módulo no tiene front-matter", () => {
  const dir = copyRepo();
  const p = join(dir, "modulos/legal/MODULO.md");
  writeFileSync(p, readFileSync(p, "utf8").replace(/^---\n[\s\S]*?\n---\n\n/, ""));
  const r = build(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /legal.*sin front-matter/);
  rmSync(dir, { recursive: true });
});

test("build falla si un módulo cita una skill que no está en el catálogo", () => {
  const dir = copyRepo();
  const p = join(dir, "modulos/mapas/MODULO.md");
  writeFileSync(p, readFileSync(p, "utf8").replace("skills: [mapcn]", "skills: [mapcn, inventada]"));
  const r = build(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /inventada no está en el catálogo/);
  rmSync(dir, { recursive: true });
});

// ── detección ───────────────────────────────────────────────────────────────

test("detecta agentes, skills globales y su origen sin salir del HOME dado", () => {
  const home = tmp(), cwd = tmp();
  mkdirSync(join(home, ".claude/skills/humanizer"), { recursive: true });
  writeFileSync(join(home, ".claude/skills/humanizer/SKILL.md"), "---\nname: humanizer\n---\n");
  mkdirSync(join(home, ".agents/skills/sin-skill-md"), { recursive: true }); // cuenta, pero marcada rota
  writeFileSync(join(home, ".agents/.skill-lock.json"), JSON.stringify({ skills: { humanizer: { source: "blader/humanizer" } } }));
  mkdirSync(join(home, ".codex"));
  const d = detect({ home, cwd });
  assert.deepEqual(d.agents, ["claude-code", "codex"]); // basta con que exista la carpeta del agente
  assert.deepEqual(Object.keys(d.globalSkills), ["humanizer", "sin-skill-md"]);
  assert.deepEqual(d.globalSkills.humanizer, { dirs: ["~/.claude/skills"], source: "blader/humanizer" });
  // Una carpeta sin SKILL.md no puede quedar invisible: existe y doctor tiene que avisar.
  assert.deepEqual(d.globalSkills["sin-skill-md"], { dirs: ["~/.agents/skills"], broken: ["~/.agents/skills"], source: null });
  assert.equal(d.folder.empty, true);
});

// ── plan ────────────────────────────────────────────────────────────────────

test("cierre va siempre y como incluida", () => {
  const p = planSkills(catalog, { modules: [] });
  assert.ok(ids(p.byLevel.incluida).includes("cierre"));
});

test("seguridad-rgpd es obligatoria con auth y no aparece en un proyecto solo de diseño", () => {
  assert.ok(ids(planSkills(catalog, { modules: ["auth"] }).byLevel.obligatoria).includes("seguridad-rgpd"));
  const soloDiseno = planSkills(catalog, { modules: ["diseno"] });
  assert.ok(!Object.values(soloDiseno.byLevel).flat().some((s) => s.id === "seguridad-rgpd"));
});

test("un módulo con opciones queda pendiente hasta elegir, y luego trae solo esa skill", () => {
  const sin = planSkills(catalog, { modules: ["datos"] });
  assert.deepEqual(sin.pendingOptions, [{ module: "datos", choices: ["neon", "turso", "mongodb"] }]);
  const con = planSkills(catalog, { modules: ["datos"], options: { datos: "turso" } });
  const all = ids(Object.values(con.byLevel).flat());
  assert.ok(all.includes("turso-db"));
  assert.ok(!all.includes("neon-postgres"));
});

test("la colección de Matt Pocock tapa grill-me y tdd sueltas", () => {
  const p = planSkills(catalog, { modules: ["ingenieria", "testing"], options: { ingenieria: "mattpocock" } });
  const all = ids([...Object.values(p.byLevel).flat(), ...p.global]);
  assert.ok(all.includes("mattpocock-skills"));
  assert.ok(!all.includes("grill-me") && !all.includes("tdd"));
});

test("diseno trae diseno-propio como obligatoria, shadcn como recomendada manual con aviso y ya no ofrece Taste", () => {
  const p = planSkills(catalog, { modules: ["diseno"] });
  assert.ok(ids(p.byLevel.obligatoria).includes("diseno-propio"));
  const shadcn = p.byLevel.recomendada.find((s) => s.id === "shadcn");
  assert.ok(shadcn, "shadcn se sigue recomendando");
  assert.match(shadcn.aviso, /npx shadcn@latest/);
  assert.ok(![...Object.values(p.byLevel).flat()].some((s) => s.id === "design-taste-frontend"));
});

test("el aviso de una skill se enseña antes de ejecutar su comando", () => {
  const cwd = tmp();
  const lines = [];
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: true, consent: "todos", log: (l) => lines.push(l) });
  const out = lines.join("\n");
  const a = out.indexOf("aviso de find-skills");
  assert.ok(a >= 0, out);
  const cmd = out.indexOf("Ejecutará en una carpeta temporal:", a);
  assert.ok(a < cmd, out);
  const o = out.indexOf("Origen: vercel-labs/skills");
  assert.ok(o >= 0 && o < a, "primero el origen y el commit, luego el aviso, luego el comando");
});

test("mapas arrastra diseno por requires", () => {
  assert.deepEqual(resolveModules(catalog, ["mapas"]), ["diseno", "mapas"]);
});

test("marca las skills que ya están en global", () => {
  const p = planSkills(catalog, { modules: ["next-react"], globalSkills: { "vercel-react-best-practices": { dirs: ["~/.claude/skills"], source: null } } });
  const s = p.byLevel.recomendada.find((x) => x.id === "vercel-react-best-practices");
  assert.deepEqual(s.global.dirs, ["~/.claude/skills"]);
});

test("todas las arquitecturas producen config con las opciones elegidas", () => {
  const det = { agents: [], globalSkills: {} };
  const opts = { datos: "neon", "agentes-ia": "ai-sdk", ingenieria: "mattpocock" };
  for (const a of Object.keys(catalog.architectures)) {
    configFromFlags(catalog, { preset: a, modules: [], options: opts, skills: [], alsoInProject: [] }, det, { chosen: null, reason: "" });
  }
});

test("sin elegir la opción de un módulo, el modo --yes falla y dice qué falta", () => {
  assert.throws(
    () => configFromFlags(catalog, { preset: "saas", modules: [], options: {}, skills: [], alsoInProject: [] }, { agents: [], globalSkills: {} }, { chosen: null }),
    /--option datos=<neon\|turso\|mongodb>/,
  );
});

// ── CLI ─────────────────────────────────────────────────────────────────────

const cli = (args, cwd, home) => spawnSync(process.execPath, [join(ROOT, "bin/tk.mjs"), ...args], {
  cwd, encoding: "utf8", env: { ...process.env, TOOLKIT_HOME: home },
});

test("--dry-run enseña el plan y no escribe nada", () => {
  const cwd = tmp(), home = tmp();
  const r = cli(["--preset", "saas", "--option", "datos=neon", "--dry-run"], cwd, home);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\.agents\/skills\/cierre/);
  assert.match(r.stdout, /dry-run: no se escribe nada/);
  assert.deepEqual(readdirSync(cwd), []);
  assert.deepEqual(readdirSync(home), []);
});

test("sin terminal y sin --yes ni --dry-run se niega", () => {
  const cwd = tmp(), home = tmp();
  const r = cli(["--preset", "saas"], cwd, home);
  assert.equal(r.status, 2);
  assert.deepEqual(readdirSync(cwd), []);
});

test("el plan no muestra rutas absolutas del HOME", () => {
  const cwd = tmp(), home = tmp();
  mkdirSync(join(home, ".claude/skills/humanizer"), { recursive: true });
  writeFileSync(join(home, ".claude/skills/humanizer/SKILL.md"), "x");
  const r = cli(["--preset", "landing", "--dry-run"], cwd, home);
  assert.ok(!r.stdout.includes(home), "el HOME absoluto aparece en la salida");
});

// ── escritura del proyecto ─────────────────────────────────────────────────

const ROOTS = { root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk" };
const quiet = () => {};
function newConfig(extra = {}) {
  const det = { agents: ["claude-code", "codex", "hermes-agent"], globalSkills: {} };
  return configFromFlags(catalog, { preset: "landing", modules: [], options: {}, skills: [], alsoInProject: [], description: "Web de prueba", design: { kind: "reference" }, ...extra }, det, { chosen: { label: "global", name: "Test", email: "test@example.org" }, reason: "única identidad detectada" });
}

test("aplica: ficheros, skills propias copiadas, enlaces relativos, git y lock", () => {
  const cwd = tmp();
  const runner = () => assert.fail("no debe ejecutar comandos de terceros sin consentimiento");
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, consent: "ninguno", runner, log: quiet });
  for (const f of ["AGENTS.md", "CLAUDE.md", "DESIGN.md", "memory/MEMORY.md", "memory/pending.md", "memory/lessons.md", "toolkit.lock.json", ".agents/skills/cierre/SKILL.md", ".gitignore"]) {
    assert.ok(existsSync(join(cwd, f)), `falta ${f}`);
  }
  assert.equal(readlinkSync(join(cwd, ".claude/skills")), "../.agents/skills");
  assert.equal(readlinkSync(join(cwd, ".hermes/skills/cierre")), "../../.agents/skills/cierre");
  const agents = readFileSync(join(cwd, "AGENTS.md"), "utf8");
  assert.match(agents, /<!-- toolkit:public v0\.0\.0-test -->[\s\S]*<!-- \/toolkit:public -->/);
  assert.match(agents, /No generes diseños genéricos de shadcn/);
  assert.match(agents, /--base radix/);
  const lock = JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
  assert.equal(lock.arquitectura, "landing");
  assert.equal(lock.git.cuenta, "global");
  assert.ok(!JSON.stringify(lock).includes("test@example.org"), "el lock no guarda el email");
  assert.match(lock.skills.find((s) => s.id === "cierre").hash, /^sha256-/);
  assert.equal(lock.skills.find((s) => s.id === "shadcn").estado, "pendiente");
  const pending = readFileSync(join(cwd, "memory/pending.md"), "utf8");
  assert.match(pending, /Paso manual: npx skills add shadcn-ui\/ui --skill shadcn/);
  assert.match(pending, /Instalar la skill `verification-before-completion`/);
  assert.match(agents, /`shadcn`: .*\(pendiente de instalar/);
  assert.doesNotMatch(agents, /`cierre`: .*pendiente de instalar/);
  const email = spawnSync("git", ["config", "user.email"], { cwd, encoding: "utf8" }).stdout.trim();
  assert.equal(email, "test@example.org");
});

test("repetir no duplica nada y lo que tocó el usuario se guarda como .bak", () => {
  const cwd = tmp();
  const cfg = () => newConfig();
  execute(cfg(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  writeFileSync(join(cwd, "AGENTS.md"), "editado a mano\n");
  const lines = [];
  execute(cfg(), catalog, { cwd, ...ROOTS, dryRun: false, log: (l) => lines.push(l) });
  const out = lines.join("\n");
  assert.match(out, /↻ AGENTS\.md\s+\(copia en AGENTS\.md\.bak-toolkit-/);
  assert.match(out, /= memory\/lessons\.md/);
  assert.match(out, /= \.gitignore/);
  const bak = readdirSync(cwd).find((f) => f.startsWith("AGENTS.md.bak-toolkit-"));
  assert.equal(readFileSync(join(cwd, bak), "utf8"), "editado a mano\n");
});

test("consentimiento: sin --install ninguna externa se ejecuta y todas quedan pendientes", () => {
  const cwd = tmp();
  const runner = () => assert.fail("tk no ejecuta instaladores de terceros sin permiso");
  const cfg = newConfig({ preset: "saas", options: { datos: "neon" } });
  execute(cfg, catalog, { cwd, ...ROOTS, dryRun: false, consent: "ninguno", runner, log: quiet });
  const lock = JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
  assert.equal(lock.skills.find((s) => s.id === "better-auth-security-best-practices").estado, "pendiente");
  assert.equal(lock.skills.find((s) => s.id === "resend").estado, "pendiente");
  const agents = readFileSync(join(cwd, "AGENTS.md"), "utf8");
  assert.match(agents, /`better-auth-security-best-practices`: .*pendiente de instalar/);
  assert.match(agents, /`resend`: .*pendiente/);
});

test("consentimiento: --install proyecto no toca las globales ni las manuales", () => {
  const cwd = tmp();
  const ran = [];
  // runner que falla siempre: se ve qué intenta tk sin instalar nada
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, consent: "proyecto", runner: (spec) => { ran.push(spec.argv.join(" ")); return { status: 1, stdout: "", stderr: "sin red" }; }, log: quiet });
  assert.ok(ran.length > 0, "las de proyecto con pins sí se intentan");
  assert.ok(!ran.some((c) => /--skill (grill-me|find-skills|humanizer|shadcn|systematic-debugging)\b/.test(c)), ran.join("\n"));
  const lock = JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
  assert.equal(lock.skills.find((s) => s.id === "grill-me").estado, "pendiente");
});

test("plugins de Claude: paso manual en Claude y la skill para los demás agentes", () => {
  const steps = externalSteps(catalog, [{ id: "stripe" }, { id: "security-guidance" }], ["claude-code", "codex"]);
  // stripe es manual por naturaleza (fuente web sin commit Git): plugin para Claude y texto manual para los demás agentes
  assert.deepEqual(steps.map((s) => [s.id, s.kind]), [["stripe", "manual"], ["stripe", "manual"], ["security-guidance", "manual"]]);
  assert.ok(!steps[1].text.includes("claude-code"));
  assert.ok(steps.every((s) => s.kind !== "run"), "una manual nunca es ejecutable");
});

test("las skills que ya están en global no se reinstalan salvo que se pidan en el proyecto", () => {
  const det = { agents: ["codex"], globalSkills: { "vercel-react-best-practices": { dirs: ["~/.agents/skills"] } } };
  const base = { preset: "landing", modules: [], options: {}, skills: [], design: { kind: "reference" } };
  const a = configFromFlags(catalog, { ...base, alsoInProject: [] }, det, { chosen: null });
  assert.equal(a.skills.find((s) => s.id === "vercel-react-best-practices").scope, "global");
  const b = configFromFlags(catalog, { ...base, alsoInProject: ["vercel-react-best-practices"] }, det, { chosen: null });
  assert.equal(b.skills.find((s) => s.id === "vercel-react-best-practices").scope, "proyecto");
});

// ── identidad git ───────────────────────────────────────────────────────────

function gitHome(main, extra = {}) {
  const home = tmp();
  writeFileSync(join(home, ".gitconfig"), main);
  for (const [f, c] of Object.entries(extra)) writeFileSync(join(home, f), c);
  return home;
}

test("identidad: una sola se decide sola", () => {
  const home = gitHome("[user]\n\temail = a@example.org\n");
  const r = detectIdentities({ home, cwd: tmp() });
  assert.equal(r.decided.email, "a@example.org");
});

test("identidad: varias por remoto y sin remoto, no decide (pregunta)", () => {
  const home = gitHome('[user]\n\temail = work@example.org\n[includeIf "hasconfig:remote.*.url:https://github.com/yo/**"]\n\tpath = ~/.gitconfig-yo\n', { ".gitconfig-yo": "[user]\n\temail = yo@example.org\n" });
  const r = detectIdentities({ home, cwd: tmp() });
  assert.equal(r.decided, null);
  assert.deepEqual(r.candidates.map((c) => c.label), ["global", "github.com/yo"]);
});

test("identidad: una regla gitdir que coincide con la carpeta decide", () => {
  const cwd = tmp();
  const home = gitHome(`[user]\n\temail = work@example.org\n[includeIf "gitdir:${dirname(cwd)}/"]\n\tpath = ~/.gitconfig-p\n`, { ".gitconfig-p": "[user]\n\temail = p@example.org\n" });
  const r = detectIdentities({ home, cwd });
  assert.equal(r.decided.email, "p@example.org");
});

// ── sesión: start y close ───────────────────────────────────────────────────

import { startBrief, close, commitClose, prunePending, HUECO } from "../src/session.mjs";

function projectWithCommit() {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  spawnSync("git", ["add", "-A"], { cwd });
  spawnSync("git", ["commit", "-qm", "inicio"], { cwd });
  return cwd;
}
const gitOut = (cwd, args) => spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();

test("start: fuera de un proyecto del toolkit no dice nada", () => {
  assert.equal(startBrief(tmp()), null);
});

test("start: brief con proyecto, pendientes y git", () => {
  const cwd = projectWithCommit();
  const b = startBrief(cwd);
  assert.match(b, /Proyecto: Web de prueba/);
  assert.match(b, /Pendiente \(3 de \d+\):\n {2}1\. Completar `DESIGN\.md`/);
  assert.match(b, /Git: rama main; 0 cambio\(s\) sin commitear; último commit: \w+ inicio/);
  assert.match(b, /tk close/);
});

test("close: en un proyecto recién montado y commiteado, la primera sesión sí se cierra", () => {
  const cwd = projectWithCommit(); // el primer commit incluye memory/handovers-archive/.gitkeep
  const r = close(cwd, { today: "2026-11-07", slug: "primera", log: quiet });
  assert.notEqual(r.nothing, true);
  assert.match(readFileSync(join(cwd, "memory/handovers-archive/HANDOVER-2026-11-07-primera.md"), "utf8"), /inicio/);
});

test("close: sin cambios no escribe nada", () => {
  const cwd = projectWithCommit();
  spawnSync("git", ["commit", "-q", "--allow-empty", "-m", "x", "--", "memory/"], { cwd });
  // primer cierre real para tener base
  writeFileSync(join(cwd, "app.js"), "1\n");
  close(cwd, { today: "2026-11-07", slug: "base", log: quiet });
  const ho = join(cwd, "memory/handovers-archive/HANDOVER-2026-11-07-base.md");
  writeFileSync(ho, readFileSync(ho, "utf8").replaceAll(HUECO, "hecho"));
  writeFileSync(join(cwd, "memory/MEMORY.md"), readFileSync(join(cwd, "memory/MEMORY.md"), "utf8").replaceAll(HUECO, "gancho"));
  spawnSync("git", ["add", "app.js"], { cwd }); spawnSync("git", ["commit", "-qm", "app"], { cwd });
  commitClose(cwd, { today: "2026-11-07", log: quiet });
  const lines = [];
  const r = close(cwd, { today: "2026-11-08", log: (l) => lines.push(l) });
  assert.equal(r.nothing, true);
  assert.equal(handovers(cwd).length, 1);
});
const handovers = (cwd) => readdirSync(join(cwd, "memory/handovers-archive")).filter((f) => f.startsWith("HANDOVER-"));

test("close: crea handover con huecos y --commit se niega hasta rellenarlos; solo commitea memory/", () => {
  const cwd = projectWithCommit();
  writeFileSync(join(cwd, "app.js"), "console.log(1)\n");
  spawnSync("git", ["add", "app.js"], { cwd }); spawnSync("git", ["commit", "-qm", "feat: app"], { cwd });
  writeFileSync(join(cwd, "sin-commitear.js"), "x\n");
  close(cwd, { today: "2026-11-07", slug: "Primera sesión", log: quiet });
  const file = join(cwd, "memory/handovers-archive/HANDOVER-2026-11-07-primera-sesion.md");
  const body = readFileSync(file, "utf8");
  assert.match(body, /feat: app/);
  assert.match(body, /Sin commitear: 1 fichero/);
  assert.ok(body.includes(HUECO));
  assert.match(readFileSync(join(cwd, "memory/MEMORY.md"), "utf8"), /HANDOVER-2026-11-07-primera-sesion\.md/);

  assert.throws(() => commitClose(cwd, { today: "2026-11-07", log: quiet }), /Quedan huecos/);
  writeFileSync(file, body.replaceAll(HUECO, "relleno"));
  assert.throws(() => commitClose(cwd, { today: "2026-11-07", log: quiet }), /MEMORY\.md/);
  const idx = join(cwd, "memory/MEMORY.md");
  writeFileSync(idx, readFileSync(idx, "utf8").replaceAll(HUECO, "primera sesión"));
  commitClose(cwd, { today: "2026-11-07", log: quiet });
  assert.equal(gitOut(cwd, ["log", "-1", "--format=%s"]), "docs(memory): update - primera sesion");
  assert.deepEqual(gitOut(cwd, ["show", "--name-only", "--format=", "HEAD"]).split("\n").every((f) => f.startsWith("memory/")), true);
  assert.match(gitOut(cwd, ["status", "--porcelain"]), /\?\? sin-commitear\.js/);
  assert.equal(gitOut(cwd, ["remote"]), "", "no hay remoto: no puede haber push");
});

test("dos cierres el mismo día: el commit lleva el título del handover que entra", () => {
  const cwd = projectWithCommit();
  const cerrar = (slug, fichero) => {
    writeFileSync(join(cwd, fichero), slug + "\n");
    spawnSync("git", ["add", fichero], { cwd }); spawnSync("git", ["commit", "-qm", fichero], { cwd });
    close(cwd, { today: "2026-11-07", slug, log: quiet });
    for (const f of [join(cwd, `memory/handovers-archive/HANDOVER-2026-11-07-${slug}.md`), join(cwd, "memory/MEMORY.md")]) {
      writeFileSync(f, readFileSync(f, "utf8").replaceAll(HUECO, "ok"));
    }
    commitClose(cwd, { today: "2026-11-07", log: quiet });
    return gitOut(cwd, ["log", "-1", "--format=%s"]);
  };
  assert.equal(cerrar("zeta", "a.txt"), "docs(memory): update - zeta");
  assert.equal(cerrar("alfa", "b.txt"), "docs(memory): update - alfa");
  assert.match(startBrief(cwd), /Último handover: memory\/handovers-archive\/HANDOVER-2026-11-07-alfa\.md/);
});

test("poda: las secciones con ✅ o ⛔ van a pending-archive.md", () => {
  const dir = tmp();
  writeFileSync(join(dir, "pending.md"), "# Pendientes\n\n## ⏳ Abierto\n- a\n\n## ✅ Hecho X\ndetalle\n\n## Otra abierta\n\n## ⛔ Decidido: no volver a proponer\n");
  const moved = prunePending(dir, "2026-11-07");
  assert.deepEqual(moved, ["## ✅ Hecho X"]);
  assert.doesNotMatch(readFileSync(join(dir, "pending.md"), "utf8"), /Hecho X/);
  assert.match(readFileSync(join(dir, "pending-archive.md"), "utf8"), /## ✅ Hecho X\ndetalle/);
});

test("checklist: avisa de un .env en git y de una dependencia sin su módulo", () => {
  const cwd = projectWithCommit();
  writeFileSync(join(cwd, ".env.local"), "X=1\n");
  spawnSync("git", ["add", "-f", ".env.local"], { cwd });
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ dependencies: { stripe: "1.0.0" } }));
  const lines = [];
  close(cwd, { today: "2026-11-07", log: (l) => lines.push(l) });
  const out = lines.join("\n");
  assert.match(out, /! Ficheros \.env en git: \.env\.local/);
  assert.match(out, /! Hay "stripe" en package\.json pero el módulo pagos no está activo/);
});

test("el proyecto trae el hook de Claude por ruta fija y no pisa un settings.json existente", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const hook = JSON.parse(readFileSync(join(cwd, ".claude/settings.json"), "utf8"));
  const cmd = hook.hooks.SessionStart[0].hooks[0].command;
  assert.match(cmd, /tk start/);
  // Nada de resolver `tk` en el PATH: la ruta va escrita y comprobada
  assert.equal(cmd, "[ -x /opt/tk/bin/tk ] && /opt/tk/bin/tk start || true");
  const cwd2 = tmp();
  mkdirSync(join(cwd2, ".claude"));
  writeFileSync(join(cwd2, ".claude/settings.json"), "{\"mio\":true}\n");
  const lines = [];
  execute(newConfig(), catalog, { cwd: cwd2, ...ROOTS, dryRun: false, log: (l) => lines.push(l) });
  assert.equal(readFileSync(join(cwd2, ".claude/settings.json"), "utf8"), "{\"mio\":true}\n");
  assert.match(lines.join("\n"), /! \.claude\/settings\.json/);
});

test("doctor: el hook que busca tk en el PATH se avisa y --fix lo fija a esta ruta", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const settings = join(cwd, ".claude/settings.json");
  const legacy = "command -v tk >/dev/null 2>&1 && tk start || true";
  writeFileSync(settings, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: legacy }] }] } }, null, 2) + "\n");
  const antes = doctor(cwd, MAINT);
  assert.ok(antes.warnings.some((w) => /sin pasar por \/opt\/tk\/bin\/tk/.test(w)), antes.warnings.join("\n"));
  assert.match(readFileSync(settings, "utf8"), /command -v tk/);
  doctor(cwd, { ...MAINT, fix: true });
  assert.match(readFileSync(settings, "utf8"), /\[ -x \/opt\/tk\/bin\/tk \] && \/opt\/tk\/bin\/tk start/);
  assert.doesNotMatch(readFileSync(settings, "utf8"), /command -v tk/);
  assert.ok(doctor(cwd, MAINT).ok.some((l) => /ruta fija/.test(l)));
});

// ── skills y doctor ─────────────────────────────────────────────────────────

import { doctor, addSkill, removeSkill, listSkills, spliceTkHook } from "../src/maintain.mjs";
const MAINT = { catalog, root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk" };

test("doctor: verde en un proyecto recién montado", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const r = doctor(cwd, MAINT);
  assert.deepEqual(r.errors, []);
});

test("doctor: borrar una skill a mano lo hace fallar y --fix la repone igual que estaba", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  rmSync(join(cwd, ".agents/skills/cierre"), { recursive: true });
  rmSync(join(cwd, ".claude/skills"));
  const r = doctor(cwd, MAINT);
  assert.ok(r.errors.some((e) => /Falta la skill cierre/.test(e)));
  assert.ok(r.errors.some((e) => /Falta el enlace \.claude\/skills/.test(e)));
  assert.ok(!existsSync(join(cwd, ".agents/skills/cierre")), "sin --fix no escribe");
  const f = doctor(cwd, { ...MAINT, fix: true });
  assert.deepEqual(f.errors, []);
  assert.deepEqual(doctor(cwd, MAINT).errors, []);
  assert.deepEqual(doctor(cwd, MAINT).warnings.filter((w) => /cierre/.test(w)), []);
});

test("doctor: una skill propia editada a mano se avisa y no se pisa", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const p = join(cwd, ".agents/skills/cierre/SKILL.md");
  writeFileSync(p, "mi versión\n");
  const r = doctor(cwd, { ...MAINT, fix: true });
  assert.ok(r.warnings.some((w) => /cierre cambió/.test(w)));
  assert.equal(readFileSync(p, "utf8"), "mi versión\n");
});

test("el lock anota hash y revisión de las skills globales que ya están en la máquina", () => {
  const cwd = tmp(), home = tmp();
  mkdirSync(join(home, ".claude/skills/humanizer"), { recursive: true });
  mkdirSync(join(home, ".agents"), { recursive: true });
  writeFileSync(join(home, ".claude/skills/humanizer/SKILL.md"), "---\nname: humanizer\n---\n");
  writeFileSync(join(home, ".agents/.skill-lock.json"), JSON.stringify({ skills: { humanizer: { source: "blader/humanizer", commit: "a".repeat(40) } } }));
  execute(newConfig(), catalog, { cwd, ...ROOTS, home, globalSkills: detectGlobalSkills(home), dryRun: false, log: quiet });
  const lock = JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
  const h = lock.skills.find((s) => s.id === "humanizer");
  assert.equal(h.scope, "global");
  assert.equal(h.revision, "a".repeat(40));
  assert.match(h.hash, /^sha256-[0-9a-f]{16}$/);
  // Las que no están en la máquina no se inventan
  assert.equal(lock.skills.find((s) => s.id === "find-skills").hash, null);
});

test("doctor: una global sin revisión ni hash se avisa y --fix lo rellena; si falta la copia, avisa", () => {
  const cwd = tmp(), home = tmp();
  mkdirSync(join(home, ".claude/skills/humanizer"), { recursive: true });
  writeFileSync(join(home, ".claude/skills/humanizer/SKILL.md"), "x\n");
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  // Un lock de antes del arreglo: la global está anotada, pero sin revisión ni hash
  const lockP = join(cwd, "toolkit.lock.json");
  const lock = JSON.parse(readFileSync(lockP, "utf8"));
  const h = lock.skills.find((s) => s.id === "humanizer");
  Object.assign(h, { scope: "global", estado: "global", revision: null, hash: null });
  // find-skills: anotada como global, pero no está en esta máquina
  Object.assign(lock.skills.find((s) => s.id === "find-skills"), { scope: "global", estado: "global", revision: null, hash: null });
  writeFileSync(lockP, JSON.stringify(lock, null, 2) + "\n");

  const antes = doctor(cwd, { ...MAINT, home, globalSkills: detectGlobalSkills(home) });
  assert.ok(antes.warnings.some((w) => /humanizer: la copia global no tiene huella en el lock; no verificable/.test(w)), antes.warnings.join("\n"));
  assert.ok(antes.warnings.some((w) => /find-skills: el lock cuenta con su copia global y no está/.test(w)), antes.warnings.join("\n"));
  doctor(cwd, { ...MAINT, home, globalSkills: detectGlobalSkills(home), fix: true });
  const despues = JSON.parse(readFileSync(lockP, "utf8"));
  assert.equal(despues.skills.find((s) => s.id === "humanizer").hash, null, "--fix no legitima una externa con lo que hay en disco");
  const r = doctor(cwd, { ...MAINT, home, globalSkills: detectGlobalSkills(home) });
  assert.ok(r.warnings.some((w) => /humanizer: la copia global no tiene huella/.test(w)), r.warnings.join("\n"));
  // Si la copia global desaparece, el lock deja de cuadrar con la máquina
  rmSync(join(home, ".claude/skills/humanizer"), { recursive: true });
  assert.ok(doctor(cwd, { ...MAINT, home, globalSkills: detectGlobalSkills(home) }).warnings.some((w) => /humanizer: el lock cuenta con su copia global y no está/.test(w)));
});

test("la documentación del toolkit no manda instalar shadcn@latest", () => {
  const files = [
    join(ROOT, "src/project.mjs"),
    join(ROOT, "README.md"),
    ...readdirSync(join(ROOT, "modulos"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(ROOT, "modulos", d.name, "MODULO.md")),
    ...readdirSync(join(ROOT, "assets/skills"), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(ROOT, "assets/skills", d.name, "SKILL.md")),
  ];
  for (const f of files) assert.doesNotMatch(readFileSync(f, "utf8"), /shadcn@latest/, f);
});

test("doctor: sin lock falla y no escribe nada", () => {
  const cwd = tmp();
  const r = doctor(cwd, MAINT);
  assert.match(r.errors[0], /toolkit\.lock\.json/);
  assert.deepEqual(readdirSync(cwd), []);
});

test("doctor --fix no escribe fuera del proyecto con un lock manipulado", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const lockP = join(cwd, "toolkit.lock.json");
  const lock = JSON.parse(readFileSync(lockP, "utf8"));
  lock.skills.push({ id: "../../fuera", scope: "proyecto", origen: "propia" }, { id: "__proto__", scope: "proyecto", origen: "propia" });
  lock.agentes = ["claude-code", "--evil", "hermes-agent"];
  writeFileSync(lockP, JSON.stringify(lock));
  const r = doctor(cwd, { ...MAINT, fix: true });
  assert.equal(r.errors.filter((e) => /no está en el catálogo o con un id no válido/.test(e)).length, 2);
  assert.ok(!existsSync(join(cwd, "..", "fuera")));
  assert.ok(!existsSync(join(cwd, ".agents", "fuera")));
});

test("los agentes desconocidos nunca llegan a los argumentos de npx", () => {
  const steps = externalSteps(catalog, [{ id: "tdd" }], ["codex", "--evil", "-g"]);
  assert.deepEqual(steps[0].agents, ["codex"]);
  assert.ok(steps[0].argv, "tdd está fijada: lleva el comando exacto");
  assert.deepEqual(steps[0].argv.filter((a, i, all) => all[i - 1] === "--agent"), ["codex"]);
  assert.ok(!steps[0].text.includes("--evil") && !steps[0].argv.includes("--evil") && !steps[0].argv.includes("-g"));
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  assert.throws(() => addSkill(cwd, "__proto__", { ...MAINT, log: quiet }), /no está en el catálogo/);
  assert.throws(() => addSkill(cwd, "../cierre", { ...MAINT, log: quiet }), /no está en el catálogo/);
});

test("skills add: externa sin --install queda pendiente en lock, pending y AGENTS.md", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const runner = () => assert.fail("sin consentimiento no se ejecuta");
  addSkill(cwd, "tdd", { ...MAINT, consent: "ninguno", runner, log: quiet });
  const lock = JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
  assert.equal(lock.skills.find((s) => s.id === "tdd").estado, "pendiente");
  assert.match(readFileSync(join(cwd, "memory/pending.md"), "utf8"), /Instalar la skill `tdd`/);
  assert.match(readFileSync(join(cwd, "AGENTS.md"), "utf8"), /`tdd`: .*pendiente de instalar/);
  assert.match(readFileSync(join(cwd, "AGENTS.md"), "utf8"), /## Este proyecto\nWeb de prueba/, "el bloque del proyecto no se toca");
});

test("skills add: una manual nunca se ejecuta, ni con permiso: queda pendiente; desconocida da error claro", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  addSkill(cwd, "shadcn", { ...MAINT, consent: "todos", runner: () => assert.fail("una manual no se ejecuta"), log: quiet });
  assert.equal(JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8")).skills.find((s) => s.id === "shadcn").estado, "pendiente");
  assert.throws(() => addSkill(cwd, "no-existe", { ...MAINT, log: quiet }), /no está en el catálogo/);
});

// Un lock de antes: la externa figura instalada (tk ya no produce este estado).
function lockConInstalada(cwd, id) {
  const lockP = join(cwd, "toolkit.lock.json");
  const lock = JSON.parse(readFileSync(lockP, "utf8"));
  Object.assign(lock.skills.find((s) => s.id === id), { estado: "instalada" });
  writeFileSync(lockP, JSON.stringify(lock, null, 2) + "\n");
}

test("skills remove: una externa de antes (instalada sin huella de tk) sale del lock y de AGENTS.md sin ejecutar nada ni borrar su carpeta", () => {
  const cwd = tmp();
  execute(newConfig({ modules: ["testing"], skills: ["tdd"] }), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  lockConInstalada(cwd, "tdd");
  mkdirSync(join(cwd, ".agents/skills/tdd"), { recursive: true });
  writeFileSync(join(cwd, ".agents/skills/tdd/SKILL.md"), "de antes\n");
  removeSkill(cwd, "tdd", { ...MAINT, consent: "todos", log: quiet });
  assert.equal(readFileSync(join(cwd, ".agents/skills/tdd/SKILL.md"), "utf8"), "de antes\n");
  const lock = JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
  assert.ok(!lock.skills.some((s) => s.id === "tdd"));
  assert.doesNotMatch(readFileSync(join(cwd, "AGENTS.md"), "utf8"), /`tdd`/);
});

test("skills remove: las del flujo no se quitan y una de antes se desvincula sin ejecutar nada", () => {
  const cwd = tmp();
  execute(newConfig({ modules: ["testing"], skills: ["tdd"] }), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  lockConInstalada(cwd, "tdd");
  assert.throws(() => removeSkill(cwd, "cierre", { ...MAINT, log: quiet }), /parte del flujo/);
  const r = removeSkill(cwd, "tdd", { ...MAINT, consent: "ninguno", log: quiet });
  assert.deepEqual([r.changed, r.code], [true, 0]);
});

test("skills: lista agrupada con estado", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const out = listSkills(catalog, { cwd, globalSkills: { humanizer: { dirs: ["~/.agents/skills"] } } });
  assert.match(out, /FLUJO \(PROPIAS\)\n\s+✓ cierre/);
  assert.match(out, /● humanizer/);
  assert.match(out, /… shadcn/);
  assert.match(out, /○ stripe/);
});

// ── perfil ──────────────────────────────────────────────────────────────────

import { loadProfile, applyProfileToIdentities } from "../src/profile.mjs";
import { pickIdentity } from "../src/identity.mjs";

function profileDir() {
  const dir = tmp();
  writeFileSync(join(dir, "profile.json"), JSON.stringify({ nombre: "yo", agents_md: "AGENTS.md", identidades: [
    { cuenta: "personal", github: "yo", email: "yo@example.org" },
    { cuenta: "trabajo", github: "yo-work", detectar: "global" },
  ] }));
  writeFileSync(join(dir, "AGENTS.md"), "## Reglas del autor\n- Sin raya larga.\n");
  return dir;
}

test("perfil: sin perfil no pasa nada; con --profile inexistente da error", () => {
  assert.equal(loadProfile({ home: tmp(), env: {} }), null);
  assert.throws(() => loadProfile({ home: tmp(), flag: "/no/existe.json", env: {} }), /No encuentro el perfil/);
});

test("perfil: se encuentra en ~/.config/tk/profile.json aunque sea un enlace", () => {
  const dir = profileDir(), home = tmp();
  mkdirSync(join(home, ".config/tk"), { recursive: true });
  symlinkSync(join(dir, "profile.json"), join(home, ".config/tk/profile.json"));
  const p = loadProfile({ home, env: {} });
  assert.equal(p.nombre, "yo");
  assert.match(p.block, /Reglas del autor/);
});

test("perfil: nombra las identidades y --git personal elige la del perfil", () => {
  const home = gitHome("[user]\n\tname = Yo\n\temail = work@example.org\n");
  const det = applyProfileToIdentities(detectIdentities({ home, cwd: tmp() }), loadProfile({ home, flag: join(profileDir(), "profile.json"), env: {} }));
  assert.deepEqual(det.candidates.map((c) => c.label), ["trabajo (yo-work)", "personal (yo)"]);
  assert.equal(det.decided, null, "dos identidades: hay que elegir");
  const c = pickIdentity(det, "personal");
  assert.equal(c.email, "yo@example.org");
  assert.equal(c.name, "Yo");
});

test("perfil: bloque propio en AGENTS.md, nombre en el lock y ningún email en el proyecto", () => {
  const cwd = tmp();
  const cfg = newConfig();
  cfg.profile = loadProfile({ home: tmp(), flag: join(profileDir(), "profile.json"), env: {} });
  execute(cfg, catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const agents = readFileSync(join(cwd, "AGENTS.md"), "utf8");
  assert.match(agents, /<!-- \/toolkit:public -->\n\n<!-- toolkit:profile yo -->\n## Reglas del autor[\s\S]*<!-- \/toolkit:profile -->\n\n<!-- toolkit:project -->/);
  assert.equal(JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8")).perfil, "yo");
  for (const f of ["AGENTS.md", "toolkit.lock.json"]) assert.ok(!readFileSync(join(cwd, f), "utf8").includes("@example.org"), f);
  assert.deepEqual(doctor(cwd, MAINT).warnings.filter((w) => /perfil/.test(w)), []);
  writeFileSync(join(cwd, "AGENTS.md"), agents.replace(/<!-- toolkit:profile[\s\S]*?<!-- \/toolkit:profile -->\n\n/, ""));
  assert.ok(doctor(cwd, MAINT).warnings.some((w) => /bloque del perfil yo/.test(w)));
});

test("doctor: un perfil con metacaracteres no rompe el aviso del bloque", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const p = join(cwd, "toolkit.lock.json");
  const lock = JSON.parse(readFileSync(p, "utf8"));
  lock.perfil = "a(b.c";
  writeFileSync(p, JSON.stringify(lock));
  const r = doctor(cwd, MAINT);
  assert.ok(r.warnings.some((w) => w.includes("bloque del perfil a(b.c")), r.warnings.join("\n"));
});

// ── paquete ─────────────────────────────────────────────────────────────────

test("npm pack solo lleva lo de la allowlist", () => {
  const r = spawnSync("npm", ["pack", "--dry-run", "--json"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  // npm 12 devuelve un objeto indexado por nombre de paquete; hasta npm 11, un array
  const salida = JSON.parse(r.stdout);
  const paquete = Array.isArray(salida) ? salida[0] : Object.values(salida)[0];
  const files = paquete.files.map((f) => f.path);
  for (const f of files) {
    assert.match(f, /^(bin|src|catalogo|modulos|arquitecturas|plantillas|assets)\/|^(package\.json|npm-shrinkwrap\.json|README\.md|LICENSE)$/, `no debería ir en el paquete: ${f}`);
  }
  assert.ok(files.includes("catalogo/catalog.json"));
  assert.ok(files.includes("npm-shrinkwrap.json"), "el shrinkwrap viaja en el paquete: fija el árbol de `skills`");
  assert.ok(!files.some((f) => f.startsWith("scripts/")), "scripts/ (pin-external, build) no va en el paquete");
});

// ── hook: ruta absoluta sin romper comandos ─────────────────────────────────

import { hookCommand, buildOps, hashDir } from "../src/project.mjs";

test("el hook entrecomilla la ruta de tk si lleva espacios o comillas", () => {
  assert.equal(hookCommand("/opt/tk/bin/tk"), "[ -x /opt/tk/bin/tk ] && /opt/tk/bin/tk start || true");
  assert.equal(hookCommand("/opt/mi tk/bin/tk"), "[ -x '/opt/mi tk/bin/tk' ] && '/opt/mi tk/bin/tk' start || true");
  assert.equal(hookCommand("/tmp/o'brien/tk"), "[ -x '/tmp/o'\\''brien/tk' ] && '/tmp/o'\\''brien/tk' start || true");
});

test("buildOps no escribe un hook sin la ruta absoluta de tk", () => {
  assert.throws(() => buildOps(newConfig(), catalog, { root: ROOT, version: "0.0.0-test" }), /tkBin/);
});

test("doctor --fix reemplaza solo la llamada a tk dentro de un comando compuesto", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const settings = join(cwd, ".claude/settings.json");
  const permisos = { allow: ["Bash(npm test)"], deny: ["Read(.env)"] };
  const original = {
    model: "opus",
    permissions: permisos,
    hooks: {
      SessionStart: [
        { matcher: "", hooks: [{ type: "command", command: "cd /x && tk start && ./notify.sh" }] },
        { hooks: [{ type: "command", command: "./otro-hook.sh --aviso" }] },
      ],
    },
  };
  writeFileSync(settings, JSON.stringify(original, null, 2) + "\n");

  const r = doctor(cwd, { ...MAINT, fix: true });
  const after = JSON.parse(readFileSync(settings, "utf8"));
  assert.equal(after.model, "opus");
  assert.deepEqual(after.permissions, permisos);
  assert.equal(after.hooks.SessionStart[0].hooks.length, 1);
  assert.equal(
    after.hooks.SessionStart[0].hooks[0].command,
    "cd /x && { [ -x /opt/tk/bin/tk ] && /opt/tk/bin/tk start || true; } && ./notify.sh",
  );
  assert.equal(after.hooks.SessionStart[1].hooks[0].command, "./otro-hook.sh --aviso", "un hook ajeno no se toca");
  assert.ok(r.fixed.some((f) => /sin tocar el resto del comando/.test(f)), r.fixed.join("\n"));

  // Doctor ya lo da por bueno: el arranque está dentro, por ruta fija
  const despues = doctor(cwd, MAINT);
  assert.ok(despues.ok.some((l) => /ruta fija \(dentro de un comando compuesto\)/.test(l)), despues.warnings.join("\n"));
});

test("doctor no confunde con hook de tk un comando que solo menciona tk", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const settings = join(cwd, ".claude/settings.json");
  const ajeno = 'echo "tk"; npm start';
  writeFileSync(settings, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: ajeno }] }] } }, null, 2) + "\n");
  const r = doctor(cwd, { ...MAINT, fix: true });
  assert.ok(r.warnings.some((w) => /sin hook de tk start/.test(w)), r.warnings.join("\n"));
  assert.equal(JSON.parse(readFileSync(settings, "utf8")).hooks.SessionStart[0].hooks[0].command, ajeno);
});

test("doctor avisa si hay dos arranques de tk y --fix deja uno sin tocar los demás", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const settings = join(cwd, ".claude/settings.json");
  const hook = "[ -x /opt/tk/bin/tk ] && /opt/tk/bin/tk start || true";
  writeFileSync(settings, JSON.stringify({ hooks: { SessionStart: [
    { hooks: [{ type: "command", command: hook }, { type: "command", command: "./otro.sh" }] },
    { hooks: [{ type: "command", command: hook }] },
  ] } }, null, 2) + "\n");

  const antes = doctor(cwd, MAINT);
  assert.ok(antes.warnings.some((w) => /repite el arranque de tk 2 veces/.test(w)), antes.warnings.join("\n"));
  assert.ok(!antes.ok.some((l) => /ruta fija/.test(l)), "dos hooks no pueden darse por buenos");

  doctor(cwd, { ...MAINT, fix: true });
  const after = JSON.parse(readFileSync(settings, "utf8"));
  const comandos = after.hooks.SessionStart.flatMap((e) => e.hooks.map((h) => h.command));
  assert.deepEqual(comandos, [hook, "./otro.sh"]);
  assert.ok(doctor(cwd, MAINT).ok.some((l) => /ruta fija/.test(l)));
});

test("doctor conserva un arranque por matcher: startup y resume no se tapan", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const settings = join(cwd, ".claude/settings.json");
  const hook = hookCommand("/opt/tk/bin/tk");
  writeFileSync(settings, JSON.stringify({ hooks: { SessionStart: [
    { matcher: "startup", hooks: [{ type: "command", command: "tk start" }] },
    { matcher: "resume", hooks: [{ type: "command", command: "tk start" }] },
  ] } }, null, 2) + "\n");

  const r = doctor(cwd, { ...MAINT, fix: true });
  const after = JSON.parse(readFileSync(settings, "utf8"));
  assert.deepEqual(after.hooks.SessionStart.map((e) => [e.matcher, e.hooks.map((h) => h.command)]), [
    ["startup", [hook]],
    ["resume", [hook]],
  ], "los dos matchers son eventos distintos y cada uno conserva su arranque");
  assert.ok(r.fixed.some((f) => /un arranque de tk por matcher/.test(f)), r.fixed.join("\n"));

  const despues = doctor(cwd, MAINT);
  assert.ok(despues.ok.some((l) => /por matcher, por ruta fija/.test(l)), despues.warnings.join("\n"));
  assert.ok(!despues.warnings.some((w) => /repite el arranque/.test(w)), despues.warnings.join("\n"));
});

test("doctor --fix deja un solo arranque por matcher y converge con dos comandos distintos", () => {
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const settings = join(cwd, ".claude/settings.json");
  const hook = hookCommand("/opt/tk/bin/tk");
  writeFileSync(settings, JSON.stringify({ hooks: { SessionStart: [
    { hooks: [
      { type: "command", command: "cd /x && tk start && ./notify.sh" },
      { type: "command", command: "tk start 2>/dev/null" },
    ] },
  ] } }, null, 2) + "\n");

  const antes = doctor(cwd, MAINT);
  assert.ok(antes.warnings.some((w) => /repite el arranque de tk 2 veces/.test(w)), antes.warnings.join("\n"));

  const r = doctor(cwd, { ...MAINT, fix: true });
  const after = JSON.parse(readFileSync(settings, "utf8"));
  assert.deepEqual(after.hooks.SessionStart[0].hooks.map((h) => h.command), [`cd /x && { ${hook}; } && ./notify.sh`]);
  assert.ok(r.fixed.some((f) => /1 copia\(s\) repetida\(s\) fuera/.test(f)), r.fixed.join("\n"));

  // El doctor siguiente ya no avisa: --fix converge en una pasada.
  const despues = doctor(cwd, MAINT);
  assert.ok(!despues.warnings.some((w) => /repite el arranque de tk/.test(w)), despues.warnings.join("\n"));
  assert.ok(despues.ok.some((l) => /ruta fija/.test(l)), despues.warnings.join("\n"));
});

test("doctor --fix no borra el resto del comando del arranque que se descarta", () => {
  // El caso contrario al anterior: el que sobrevive es el arranque pelado y el que se descarta
  // lleva `cd` y `./notify.sh`. Antes se perdía notify.sh entero.
  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const settings = join(cwd, ".claude/settings.json");
  writeFileSync(settings, JSON.stringify({ hooks: { SessionStart: [{
    hooks: [
      { type: "command", command: "tk start 2>/dev/null" },
      { type: "command", command: "cd /x && tk start && ./notify.sh" },
    ],
  }] } }, null, 2) + "\n");

  const r = doctor(cwd, { ...MAINT, fix: true });
  const after = JSON.parse(readFileSync(settings, "utf8")).hooks.SessionStart[0].hooks;
  assert.equal(after.length, 2, "la entrada con comandos propios no se descarta");
  assert.match(after[1].command, /^cd \/x && \{ true; \} && \.\/notify\.sh$/, after[1].command);
  assert.ok(r.fixed.some((f) => /neutralizado/.test(f)), r.fixed.join("\n"));

  // Y converge: el siguiente doctor no vuelve a avisar de un arranque repetido.
  const despues = doctor(cwd, MAINT);
  assert.ok(!despues.warnings.some((w) => /repite el arranque de tk/.test(w)), despues.warnings.join("\n"));
});

test("spliceTkHook deja la redirección sobre el bloque de tk", () => {
  const hook = hookCommand("/opt/tk/bin/tk");
  assert.equal(spliceTkHook("tk start 2>/dev/null", hook), `{ ${hook}; } 2>/dev/null`);
  assert.equal(spliceTkHook("tk start >/tmp/brief.log 2>&1", hook), `{ ${hook}; } >/tmp/brief.log 2>&1`);

  const cwd = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const settings = join(cwd, ".claude/settings.json");
  writeFileSync(settings, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "tk start 2>/dev/null" }] }] } }, null, 2) + "\n");
  doctor(cwd, { ...MAINT, fix: true });
  assert.equal(JSON.parse(readFileSync(settings, "utf8")).hooks.SessionStart[0].hooks[0].command, `{ ${hook}; } 2>/dev/null`);
  assert.ok(doctor(cwd, MAINT).ok.some((l) => /dentro de un comando compuesto/.test(l)));
});

test("spliceTkHook no reescribe lo que no sabe separar", () => {
  const hook = hookCommand("/opt/tk/bin/tk");
  assert.equal(spliceTkHook("cd /x && tk start && ./notify.sh", hook), `cd /x && { ${hook}; } && ./notify.sh`);
  assert.equal(spliceTkHook("command -v tk >/dev/null 2>&1 && tk start || true", hook), hook);
  assert.equal(spliceTkHook("tk start && tk start && ./x.sh", hook), null, "dos llamadas: no se adivina");
  assert.equal(spliceTkHook("echo tk; npm start", hook), null);
});

test("el CLI escribe el hook con la ruta de su propio bin/tk.mjs, no con un tk del PATH", () => {
  const cwd = tmp(), home = tmp(), fake = tmp();
  writeFileSync(join(fake, "tk"), `#!/bin/sh\ntouch "${join(home, "tk-falso-usado")}"\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [join(ROOT, "bin/tk.mjs"), "--preset", "landing", "--yes"], {
    cwd, encoding: "utf8", env: { ...process.env, TOOLKIT_HOME: home, PATH: `${fake}:${process.env.PATH}` },
  });
  assert.equal(r.status, 0, r.stderr);
  const cmd = JSON.parse(readFileSync(join(cwd, ".claude/settings.json"), "utf8")).hooks.SessionStart[0].hooks[0].command;
  assert.ok(cmd.includes(join(ROOT, "bin/tk.mjs")), cmd);
  assert.doesNotMatch(cmd, /\[ -x tk \]|&& tk start/);
  // Y al ejecutarlo, no llama al tk falso que va delante en el PATH
  spawnSync("sh", ["-c", cmd], { cwd, encoding: "utf8", env: { ...process.env, TOOLKIT_HOME: home, PATH: `${fake}:${process.env.PATH}` } });
  assert.ok(!existsSync(join(home, "tk-falso-usado")));
});

// ── skills globales: hash de todas las copias, revisión de la máquina ──────

test("una revisión del lock de skills solo vale si es un sha de 40 caracteres", () => {
  const home = tmp();
  const skills = { corto: "a".repeat(7), largo: "b".repeat(41), bueno: "c".repeat(40), basura: "no-es-un-sha" };
  for (const id of Object.keys(skills)) {
    mkdirSync(join(home, ".claude/skills", id), { recursive: true });
    writeFileSync(join(home, ".claude/skills", id, "SKILL.md"), "x\n");
  }
  mkdirSync(join(home, ".agents"), { recursive: true });
  writeFileSync(join(home, ".agents/.skill-lock.json"), JSON.stringify({ skills: Object.fromEntries(Object.entries(skills).map(([id, commit]) => [id, { commit }])) }));
  const { globalSkills } = detect({ home, cwd: tmp() });
  assert.equal(globalSkills.corto.commit, undefined);
  assert.equal(globalSkills.largo.commit, undefined);
  assert.equal(globalSkills.basura.commit, undefined);
  assert.equal(globalSkills.bueno.commit, "c".repeat(40));
});

test("globalSkillDir ignora una carpeta sin SKILL.md y sin home no inventa ruta", () => {
  const home = tmp();
  mkdirSync(join(home, ".claude/skills/vacia"), { recursive: true });
  assert.equal(globalSkillDir(home, "vacia"), null);
  mkdirSync(join(home, ".agents/skills/vacia"), { recursive: true });
  writeFileSync(join(home, ".agents/skills/vacia/SKILL.md"), "x\n");
  assert.equal(globalSkillDir(home, "vacia"), join(home, ".agents/skills/vacia"));
  assert.equal(globalSkillDir(null, "vacia"), null);
});

test("el lock anota la revisión que hay en la máquina, no la que traía la config", () => {
  const cwd = tmp(), home = tmp();
  mkdirSync(join(home, ".claude/skills/humanizer"), { recursive: true });
  writeFileSync(join(home, ".claude/skills/humanizer/SKILL.md"), "x\n");
  mkdirSync(join(home, ".agents"), { recursive: true });
  writeFileSync(join(home, ".agents/.skill-lock.json"), JSON.stringify({ skills: { humanizer: { commit: "a".repeat(40) } } }));
  const cfg = newConfig();
  cfg.skills.find((s) => s.id === "humanizer").revision = "f".repeat(40);
  execute(cfg, catalog, { cwd, ...ROOTS, home, globalSkills: detectGlobalSkills(home), dryRun: false, log: quiet });
  const lock = JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
  assert.equal(lock.skills.find((s) => s.id === "humanizer").revision, "a".repeat(40));
});

test("una skill propia anotada como global guarda el hash de lo que reparte el toolkit", () => {
  const cwd = tmp();
  const cfg = newConfig();
  const propia = cfg.skills.find((s) => s.id === "nuevo-proyecto");
  assert.ok(propia && propia.scope === "global");
  execute(cfg, catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const esperado = hashDir(join(ROOT, "assets/skills/nuevo-proyecto"));
  assert.equal(propia.hash, esperado, "annotateGlobals deja anotado el hash");
  const lock = JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
  assert.equal(lock.skills.find((s) => s.id === "nuevo-proyecto").hash, esperado);
});

test("doctor compara el hash con todas las copias de la skill, no solo con la primera", () => {
  const cwd = tmp(), home = tmp();
  for (const rel of [".claude/skills/humanizer", ".agents/skills/humanizer"]) {
    mkdirSync(join(home, rel), { recursive: true });
    writeFileSync(join(home, rel, "SKILL.md"), "v1\n");
  }
  const gs = () => detectGlobalSkills(home);
  const cfg = configFromFlags(catalog, { preset: "landing", modules: [], options: {}, skills: [], design: { kind: "reference" } }, { agents: ["claude-code", "codex", "hermes-agent"], globalSkills: gs() }, { chosen: null });
  execute(cfg, catalog, { cwd, ...ROOTS, home, globalSkills: gs(), dryRun: false, log: quiet });
  // Una externa global anotada con huella abreviada no es verificable (aviso), pero sin desajustes de copia
  const limpio = doctor(cwd, { ...MAINT, home, globalSkills: gs() }).warnings.filter((w) => /humanizer/.test(w));
  assert.deepEqual(limpio.map((w) => /huella abreviada/.test(w)), [true], limpio.join("\n"));
  assert.ok(!limpio.some((w) => /no coincide con el hash/.test(w)));

  writeFileSync(join(home, ".agents/skills/humanizer/SKILL.md"), "v2\n");
  const r = doctor(cwd, { ...MAINT, home, globalSkills: gs() });
  assert.ok(r.warnings.some((w) => /humanizer: la copia ~\/\.agents\/skills no coincide con el hash del lock/.test(w)), r.warnings.join("\n"));

  // Un desajuste es un aviso: --fix no lo tapa ni reescribe la copia
  const antes = readFileSync(join(cwd, "toolkit.lock.json"), "utf8");
  doctor(cwd, { ...MAINT, home, globalSkills: gs(), fix: true });
  assert.equal(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"), antes);
  assert.equal(readFileSync(join(home, ".agents/skills/humanizer/SKILL.md"), "utf8"), "v2\n");
});

test("doctor avisa si la revisión del lock ya no es la que hay instalada", () => {
  const cwd = tmp(), home = tmp();
  mkdirSync(join(home, ".claude/skills/humanizer"), { recursive: true });
  writeFileSync(join(home, ".claude/skills/humanizer/SKILL.md"), "x\n");
  mkdirSync(join(home, ".agents"), { recursive: true });
  const lockSkills = join(home, ".agents/.skill-lock.json");
  writeFileSync(lockSkills, JSON.stringify({ skills: { humanizer: { commit: "a".repeat(40) } } }));
  const gs = () => detectGlobalSkills(home);
  execute(newConfig(), catalog, { cwd, ...ROOTS, home, globalSkills: gs(), dryRun: false, log: quiet });

  writeFileSync(lockSkills, JSON.stringify({ skills: { humanizer: { commit: "b".repeat(40) } } }));
  const r = doctor(cwd, { ...MAINT, home, globalSkills: gs() });
  assert.ok(r.warnings.some((w) => /humanizer: el lock anota la revisión aaaaaaa y la copia instalada es del commit bbbbbbb/.test(w)), r.warnings.join("\n"));
});

test("una global externa instalada sin hash sale como no verificable (no como lock antiguo recuperable)", () => {
  const cwd = tmp(), home = tmp();
  mkdirSync(join(home, ".claude/skills/humanizer"), { recursive: true });
  writeFileSync(join(home, ".claude/skills/humanizer/SKILL.md"), "x\n");
  mkdirSync(join(home, ".agents"), { recursive: true });
  writeFileSync(join(home, ".agents/.skill-lock.json"), JSON.stringify({ skills: { humanizer: { commit: "a".repeat(40) } } }));
  const gs = () => detectGlobalSkills(home);
  execute(newConfig(), catalog, { cwd, ...ROOTS, home, globalSkills: gs(), dryRun: false, log: quiet });
  const lockP = join(cwd, "toolkit.lock.json");
  const lock = JSON.parse(readFileSync(lockP, "utf8"));
  Object.assign(lock.skills.find((s) => s.id === "humanizer"), { estado: "instalada", hash: null, revision: null });
  writeFileSync(lockP, JSON.stringify(lock, null, 2) + "\n");

  const r = doctor(cwd, { ...MAINT, home, globalSkills: gs() });
  assert.ok(r.warnings.some((w) => /humanizer: el lock la da por instalada sin huella; no verificable/.test(w)), r.warnings.join("\n"));
  assert.ok(!r.warnings.some((w) => /humanizer.*no anota revisión ni hash/.test(w)), r.warnings.join("\n"));
});

test("doctor rellena el hash de una propia global con lo que reparte tk, no con la copia de la máquina", () => {
  const cwd = tmp(), home = tmp();
  mkdirSync(join(home, ".claude/skills/nuevo-proyecto"), { recursive: true });
  writeFileSync(join(home, ".claude/skills/nuevo-proyecto/SKILL.md"), "copia vieja de la máquina\n");
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const lockP = join(cwd, "toolkit.lock.json");
  const lock = JSON.parse(readFileSync(lockP, "utf8"));
  const entry = lock.skills.find((s) => s.id === "nuevo-proyecto");
  Object.assign(entry, { estado: "global", hash: null, revision: null });
  writeFileSync(lockP, JSON.stringify(lock, null, 2) + "\n");

  doctor(cwd, { ...MAINT, home, globalSkills: detectGlobalSkills(home), fix: true });
  const despues = JSON.parse(readFileSync(lockP, "utf8")).skills.find((s) => s.id === "nuevo-proyecto");
  assert.equal(despues.hash, hashDir(join(ROOT, "assets/skills/nuevo-proyecto")));
  assert.notEqual(despues.hash, hashDir(join(home, ".claude/skills/nuevo-proyecto")));
});

test("doctor no trata las skills del proyecto como si fueran globales", () => {
  const cwd = tmp(), home = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const lockP = join(cwd, "toolkit.lock.json");
  const lock = JSON.parse(readFileSync(lockP, "utf8"));
  const cierre = lock.skills.find((s) => s.id === "cierre");
  cierre.hash = null;
  writeFileSync(lockP, JSON.stringify(lock, null, 2) + "\n");

  const r = doctor(cwd, { ...MAINT, home, globalSkills: {} });
  assert.ok(r.warnings.some((w) => /cierre.*no verificable/.test(w)), r.warnings.join("\n"));
  doctor(cwd, { ...MAINT, home, globalSkills: {}, fix: true });
  const despues = JSON.parse(readFileSync(lockP, "utf8")).skills.find((s) => s.id === "cierre");
  assert.equal(despues.hash, null, "el arreglo de globales no rellena el hash de una skill del proyecto");
});

test("doctor avisa de una tercera copia sin SKILL.md en vez de taparla", () => {
  const cwd = tmp(), home = tmp();
  for (const rel of [".claude/skills/humanizer", ".agents/skills/humanizer"]) {
    mkdirSync(join(home, rel), { recursive: true });
    writeFileSync(join(home, rel, "SKILL.md"), "v1\n");
  }
  mkdirSync(join(home, ".codex/skills/humanizer"), { recursive: true }); // la tercera copia, rota
  const gs = () => detectGlobalSkills(home);
  execute(newConfig(), catalog, { cwd, ...ROOTS, home, globalSkills: gs(), dryRun: false, log: quiet });
  const r = doctor(cwd, { ...MAINT, home, globalSkills: gs() });
  assert.ok(r.warnings.some((w) => /humanizer: la copia ~\/\.codex\/skills no tiene SKILL\.md/.test(w)), r.warnings.join("\n"));
});

test("doctor --fix no rellena el hash de una global externa; con hash anotado a mano compara sus copias", () => {
  const cwd = tmp(), home = tmp();
  mkdirSync(join(home, ".claude/skills/humanizer"), { recursive: true });
  writeFileSync(join(home, ".claude/skills/humanizer/SKILL.md"), "v1\n");
  const gs = () => detectGlobalSkills(home);
  execute(newConfig(), catalog, { cwd, ...ROOTS, home, globalSkills: gs(), dryRun: false, log: quiet });
  const lockP = join(cwd, "toolkit.lock.json");
  const lock = JSON.parse(readFileSync(lockP, "utf8"));
  Object.assign(lock.skills.find((s) => s.id === "humanizer"), { scope: "global", estado: "global", revision: "a".repeat(40), hash: null });
  writeFileSync(lockP, JSON.stringify(lock, null, 2) + "\n");

  const antes = doctor(cwd, { ...MAINT, home, globalSkills: gs() });
  assert.ok(antes.warnings.some((w) => /humanizer: la copia global no tiene huella en el lock; no verificable/.test(w)), antes.warnings.join("\n"));

  doctor(cwd, { ...MAINT, home, globalSkills: gs(), fix: true });
  const despues = JSON.parse(readFileSync(lockP, "utf8")).skills.find((s) => s.id === "humanizer");
  assert.equal(despues.hash, null, "--fix no legitima lo que hay en disco");
  assert.equal(despues.revision, "a".repeat(40), "la revisión no se toca");

  // Con hash anotado por el usuario, la copia se compara como cualquier otra: si cambia, avisa.
  const conHash = JSON.parse(readFileSync(lockP, "utf8"));
  conHash.skills.find((s) => s.id === "humanizer").hash = hashDir(join(home, ".claude/skills/humanizer"));
  writeFileSync(lockP, JSON.stringify(conHash, null, 2) + "\n");
  writeFileSync(join(home, ".claude/skills/humanizer/SKILL.md"), "v2\n");
  const r = doctor(cwd, { ...MAINT, home, globalSkills: gs() });
  assert.ok(r.warnings.some((w) => /humanizer: la copia ~\/\.claude\/skills no coincide con el hash del lock/.test(w)), r.warnings.join("\n"));
});

test("doctor agrupa por skill las copias divergentes y dice cuántas son", () => {
  const cwd = tmp(), home = tmp();
  for (const rel of [".claude/skills/humanizer", ".agents/skills/humanizer"]) {
    mkdirSync(join(home, rel), { recursive: true });
    writeFileSync(join(home, rel, "SKILL.md"), "v1\n");
  }
  const gs = () => detectGlobalSkills(home);
  const cfg = configFromFlags(catalog, { preset: "landing", modules: [], options: {}, skills: [], design: { kind: "reference" } }, { agents: ["claude-code", "codex", "hermes-agent"], globalSkills: gs() }, { chosen: null });
  execute(cfg, catalog, { cwd, ...ROOTS, home, globalSkills: gs(), dryRun: false, log: quiet });
  for (const rel of [".claude/skills/humanizer", ".agents/skills/humanizer"]) writeFileSync(join(home, rel, "SKILL.md"), "v2\n");
  const r = doctor(cwd, { ...MAINT, home, globalSkills: gs() });
  const avisos = r.warnings.filter((w) => /humanizer/.test(w) && /no coinciden con el hash/.test(w));
  assert.equal(avisos.length, 1, avisos.join("\n"));
  assert.match(avisos[0], /2 copias no coinciden con el hash del lock \(~\/\.claude\/skills, ~\/\.agents\/skills\)/);
});

test("tk doctor --strict sale con 1 si solo hay avisos; sin --strict sigue en 0", () => {
  const cwd = tmp(), home = tmp();
  execute(newConfig(), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  writeFileSync(join(cwd, ".agents/skills/cierre/SKILL.md"), "editada\n"); // un aviso real, no un error
  const env = { ...process.env, TOOLKIT_HOME: home };
  const libre = spawnSync(process.execPath, [join(ROOT, "bin/tk.mjs"), "doctor"], { cwd, encoding: "utf8", env });
  assert.equal(libre.status, 0, libre.stdout + libre.stderr);
  assert.match(libre.stdout, /aviso\(s\) que revisar/);
  const estricto = spawnSync(process.execPath, [join(ROOT, "bin/tk.mjs"), "doctor", "--strict"], { cwd, encoding: "utf8", env });
  assert.equal(estricto.status, 1, estricto.stdout + estricto.stderr);
  assert.match(estricto.stdout, /aviso\(s\) que revisar/);
});

test("AGENTS.md fija la versión probada de shadcn como devDependency", () => {
  const cwd = tmp();
  execute(newConfig({ modules: ["diseno"], design: { kind: "reference" } }), catalog, { cwd, ...ROOTS, dryRun: false, log: quiet });
  const agents = readFileSync(join(cwd, "AGENTS.md"), "utf8");
  assert.match(agents, /instala `shadcn@\^4\.23\.0` como devDependency/);
  assert.match(agents, /Nada de `@latest`/);
});

test("el módulo de diseño instala la versión probada de shadcn como devDependency", () => {
  assert.match(readFileSync(join(ROOT, "modulos/diseno/MODULO.md"), "utf8"), /npm install -D shadcn@\^4\.23\.0\nnpx shadcn init --base radix/);
});

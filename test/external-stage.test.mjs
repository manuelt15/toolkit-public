// TP-1218-2A-A: instalación aislada. Sin red y sin lanzar ningún instalador: el runner es falso
// y escribe fixtures; lo que se comprueba (lock, commit, origen, ruta, huella, entorno) es real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readdirSync, statSync, symlinkSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  stageExternal, buildAddArgv, buildEnv, resolveSkillsCli, checkNode, sanitizeOutput, defaultRunner,
  StageError, SKILLS_VERSION, TIMEOUT_MS,
} from "../src/external-stage.mjs";
import { SHA, SHA2, tmp, entradaAprobada, fakeRunner, skillFiles } from "./external-fixtures.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = createRequire(import.meta.url).resolve("skills/bin/cli.mjs");

// Cada test usa su propia carpeta base de temporales: así se ve que no queda nada tras fallar.
const preparar = (o = {}) => {
  const entry = entradaAprobada(o.entry);
  const base = tmp("toolkit-ext-base-");
  const runner = fakeRunner(entry, o.runner);
  const cwd = tmp("toolkit-ext-proyecto-");
  return { entry, base, runner, opts: { runner, tmpBase: base, cwd, ...o.opts } };
};
const restos = (base) => readdirSync(base);
const rechazado = (r, code, re) => {
  assert.equal(r.ok, false, "se esperaba rechazo");
  assert.equal(r.code, code, r.reason);
  if (re) assert.match(r.reason, re);
};

// ── el binario fijado ────────────────────────────────────────────────────────

test("resolveSkillsCli: encuentra skills/bin/cli.mjs dentro de node_modules del toolkit y comprueba su versión exacta", () => {
  const r = resolveSkillsCli();
  assert.equal(r.cli, join(ROOT, "node_modules/skills/bin/cli.mjs"));
  assert.equal(r.version, SKILLS_VERSION);
  assert.equal(SKILLS_VERSION, "1.11.0");
});

test("resolveSkillsCli: si falta o la versión no coincide, rechaza con diagnóstico y no busca otro", () => {
  const falsa = (version, name = "skills") => {
    const dir = tmp("toolkit-ext-falso-");
    mkdirSync(join(dir, "bin"), { recursive: true });
    writeFileSync(join(dir, "bin/cli.mjs"), "// falso\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version }));
    return dir;
  };
  const conRuta = (d) => (spec) => (spec === "skills/package.json" ? join(d, "package.json") : join(d, "bin/cli.mjs"));
  assert.throws(() => resolveSkillsCli({ resolve: () => { throw Object.assign(new Error("Cannot find module"), { code: "MODULE_NOT_FOUND" }); } }), (e) => e instanceof StageError && e.code === "installer-unavailable");
  assert.throws(() => resolveSkillsCli({ resolve: conRuta(falsa("1.10.9")) }), (e) => e instanceof StageError && e.code === "installer-version" && /1\.10\.9/.test(e.message));
  assert.throws(() => resolveSkillsCli({ resolve: conRuta(falsa("1.11.0", "otro")) }), (e) => e instanceof StageError && e.code === "installer-version");
  assert.deepEqual(resolveSkillsCli({ resolve: conRuta(falsa("1.11.0")) }).version, "1.11.0");
});

test("checkNode: exige 22.20.0 o superior", () => {
  for (const ok of ["22.20.0", "22.21.1", "24.0.0", "26.12.1"]) assert.doesNotThrow(() => checkNode(ok), ok);
  for (const mal of ["22.19.9", "20.18.0", "18.0.0", "21.99.0"]) assert.throws(() => checkNode(mal), (e) => e instanceof StageError && e.code === "node-version", mal);
});

test("buildAddArgv: el vector exacto de la especificación, sin -g, --all ni --bypass-audit", () => {
  const argv = buildAddArgv({ execPath: "/n/node", cli: "/c/cli.mjs", repo: "obra/superpowers", revision: SHA, id: "systematic-debugging" });
  assert.deepEqual(argv, [
    "/n/node", "/c/cli.mjs", "add", `obra/superpowers@${SHA}`, "--skill", "systematic-debugging",
    "--agent", "codex", "--copy", "--yes", "--no-config", "--no-gitignore", "--no-telemetry",
  ]);
  for (const prohibido of ["-g", "--global", "--all", "--bypass-audit", "--no-lockfile", "*"]) assert.ok(!argv.includes(prohibido), prohibido);
});

// ── el entorno ───────────────────────────────────────────────────────────────

test("buildEnv: se construye desde cero con exactamente las variables de la especificación (más las que fijan el transporte HTTPS sin credenciales)", () => {
  const root = "/tmp/tk-ext-x";
  const env = buildEnv(root);
  assert.deepEqual(Object.keys(env).sort(), [
    "DISABLE_TELEMETRY", "DO_NOT_TRACK", "GIT_ALLOW_PROTOCOL", "GIT_ASKPASS", "GIT_CONFIG_COUNT", "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_KEY_0", "GIT_CONFIG_KEY_1", "GIT_CONFIG_KEY_2", "GIT_CONFIG_KEY_3", "GIT_CONFIG_NOSYSTEM",
    "GIT_CONFIG_VALUE_0", "GIT_CONFIG_VALUE_1", "GIT_CONFIG_VALUE_2", "GIT_CONFIG_VALUE_3", "GIT_SSH_COMMAND", "GIT_TERMINAL_PROMPT",
    "HOME", "PATH", "SKILLS_NO_CONFIG", "TMPDIR", "XDG_CACHE_HOME", "XDG_CONFIG_HOME",
  ]);
  assert.equal(env.HOME, `${root}/home`);
  assert.equal(env.TMPDIR, `${root}/tmp`);
  assert.equal(env.XDG_CONFIG_HOME, `${root}/config`);
  assert.equal(env.XDG_CACHE_HOME, `${root}/cache`);
  assert.equal(env.SKILLS_NO_CONFIG, "1");
  assert.equal(env.GIT_CONFIG_NOSYSTEM, "1");
  assert.equal(env.GIT_CONFIG_GLOBAL, "/dev/null");
  assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(env.GIT_ALLOW_PROTOCOL, "https");
});

test("buildEnv: PATH es solo la carpeta bin del temporal (un enlace a git): nunca el PATH del proceso, ni node_modules/.bin, ni los directorios del sistema", () => {
  const antes = process.env.PATH;
  process.env.PATH = `/tmp/malo/node_modules/.bin:${ROOT}/node_modules/.bin:.:/usr/bin`;
  try {
    assert.equal(buildEnv("/tmp/x").PATH, "/tmp/x/bin");
    for (const d of ["/usr/bin", "/bin", "/usr/sbin", "/sbin", "/usr/local/bin", "/opt/homebrew/bin"]) assert.ok(!buildEnv("/tmp/x").PATH.split(":").includes(d), d);
  } finally { process.env.PATH = antes; }
});

test("sanitizeOutput: quita secuencias de escape y controles de terminal y recorta", () => {
  assert.equal(sanitizeOutput("\u001b[31mrojo\u001b[0m ok\u0007\u0000\r\n"), "rojo ok\n");
  assert.equal(sanitizeOutput("\u001b]0;título\u0007texto"), "texto");
  assert.equal(sanitizeOutput("x".repeat(50), 10), `${"x".repeat(10)}…`);
  assert.equal(sanitizeOutput("x".repeat(10), 10), "x".repeat(10), "justo en el límite no se recorta");
});

// ── camino feliz ─────────────────────────────────────────────────────────────

test("stage: argv exacto, shell no, HOME temporal, sin heredar secretos ni NODE_OPTIONS, y la huella cuadra", () => {
  const secretos = { GITHUB_TOKEN: "ghp_secreto", GH_TOKEN: "gh_secreto", NODE_OPTIONS: "--require /tmp/x.js", SSH_AUTH_SOCK: "/tmp/agent", NPM_TOKEN: "npm_x", GH_HOST: "evil", GIT_DIR: "/tmp/otro", npm_config_registry: "http://evil", AWS_SECRET_ACCESS_KEY: "aws" };
  const previo = {};
  for (const [k, v] of Object.entries(secretos)) { previo[k] = process.env[k]; process.env[k] = v; }
  try {
    const { entry, base, runner, opts } = preparar();
    const r = stageExternal(entry, opts);
    assert.equal(r.ok, true, r.reason);
    assert.equal(runner.calls.length, 1);
    const spec = runner.calls[0];
    assert.deepEqual(spec.argv, [process.execPath, CLI, "add", `mattpocock/skills@${SHA}`, "--skill", "tdd", "--agent", "codex", "--copy", "--yes", "--no-config", "--no-gitignore", "--no-telemetry"]);
    assert.equal(spec.timeoutMs, TIMEOUT_MS);
    assert.equal(TIMEOUT_MS, 120000);
    assert.ok(spec.maxBuffer > 0);
    // el entorno: ni una variable del proceso
    for (const k of Object.keys(secretos)) assert.ok(!(k in spec.env), `${k} no debe heredarse`);
    assert.ok(!Object.values(spec.env).some((v) => Object.values(secretos).includes(v)));
    assert.notEqual(spec.env.HOME, homedir());
    assert.notEqual(spec.env.HOME, process.env.HOME);
    // cwd y HOME dentro del temporal, fuera del proyecto y del HOME real
    assert.equal(spec.cwd, join(r.root, "work"));
    assert.equal(spec.env.HOME, join(r.root, "home"));
    assert.ok(r.root.startsWith(base));
    assert.equal(statSync(r.root).mode & 0o777, 0o700);
    for (const d of ["work", "home", "tmp", "config", "cache"]) assert.equal(statSync(join(r.root, d)).mode & 0o777, 0o700, d);
    // lo que devuelve
    assert.equal(r.hash, entry.integridad);
    assert.equal(r.skillDir, join(r.root, "work/.agents/skills/tdd"));
    assert.ok(r.inventory.files.some((f) => f.path === "scripts/ayuda.sh" && f.exec));
    r.cleanup();
    assert.deepEqual(restos(base), []);
    r.cleanup(); // idempotente
  } finally {
    for (const [k, v] of Object.entries(previo)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("stage: acepta la fuente normalizada (URL de GitHub, mayúsculas, .git) y un lock sin ref", () => {
  for (const source of ["MattPocock/Skills", "https://github.com/mattpocock/skills", "https://github.com/mattpocock/skills.git"]) {
    const { entry, opts } = preparar({ runner: { source, ref: null } });
    const r = stageExternal(entry, opts);
    assert.equal(r.ok, true, `${source}: ${r.reason}`);
    r.cleanup();
  }
});

// ── negativas: nada se activa y no queda temporal ────────────────────────────

const negativas = [
  ["lock ausente", { sinLock: true }, "lock-missing", /skills-lock\.json/],
  ["lock que no es JSON", { lockTexto: "{no json" }, "lock-invalid", undefined],
  ["lock de versión 1", { lockVersion: 1 }, "lock-invalid", /versión/],
  ["commit distinto", { commit: SHA2 }, "commit-mismatch", /commit/],
  ["commit ausente", { commit: null }, "commit-mismatch", /commit/],
  ["ref distinta", { ref: "main" }, "commit-mismatch", /ref/],
  ["origen distinto", { source: "otro/repo" }, "source-mismatch", /origen/],
  ["origen no GitHub", { source: "https://gitlab.com/mattpocock/skills" }, "source-mismatch", /origen/],
  ["tipo de fuente distinto", { sourceType: "git" }, "source-mismatch", /tipo|origen/],
  ["ruta equivocada", { skillPath: "skills/otra/SKILL.md" }, "path-mismatch", /ruta/],
  ["skill adicional en el lock", { lockExtra: { intrusa: { source: "x/y", commit: SHA } } }, "lock-entry", /una única entrada|entrada/],
  ["lock con otro id", { lockKey: "otra-skill" }, "lock-entry", /entrada/],
  ["skill adicional en disco", { extraSkill: "intrusa" }, "layout", /inesperad/],
  ["directorio inesperado junto al lock", { extraDir: ".codex" }, "layout", /inesperad/],
  ["fichero inesperado en work", { extraFile: "x.txt" }, "layout", /inesperad/],
  ["carpeta con otro nombre", { dirName: "otra-skill" }, "layout", /inesperad|tdd/],
  ["la carpeta de la skill no existe", { sinSkill: true }, "layout", /tdd/],
  ["huella incorrecta", { files: [["SKILL.md", "---\nname: tdd\n---\nALTERADO\n"]] }, "hash-mismatch", /huella/],
  ["huella distinta por bit ejecutable", { files: skillFiles("tdd").map(([r, c]) => [r, c, 0o644]) }, "hash-mismatch", /huella/],
];
for (const [nombre, runnerOpts, code, re] of negativas) {
  test(`stage rechaza: ${nombre}`, () => {
    const { entry, base, runner, opts } = preparar({ runner: runnerOpts });
    const r = stageExternal(entry, opts);
    rechazado(r, code, re);
    assert.equal(runner.calls.length, 1, "el instalador sí se había llamado");
    assert.deepEqual(restos(base), [], "no queda ningún temporal");
    assert.equal(r.skillDir, undefined);
  });
}

test("stage rechaza: enlace simbólico dentro de la skill, con el motivo de estructura", () => {
  const { entry, base, opts } = preparar({ runner: { despues: (spec, dir) => { writeFileSync(join(dir, "real"), "x"); } } });
  const ok = stageExternal(entry, opts);
  rechazado(ok, "hash-mismatch"); // un fichero de más ya cambia la huella
  assert.deepEqual(restos(base), []);
  const dos = preparar({ runner: { despues: (spec, dir) => symlinkSync("/etc/passwd", join(dir, "enlace")) } });
  const r = stageExternal(dos.entry, dos.opts);
  rechazado(r, "structure", /enlace/);
  assert.deepEqual(restos(dos.base), []);
});

test("stage: salida no cero, tiempo excedido y error de lanzamiento son fallo del proceso y limpian", () => {
  const a = preparar({ runner: { status: 1, stderr: "\u001b[31mfatal: no se pudo clonar\u001b[0m\n" } });
  const ra = stageExternal(a.entry, a.opts);
  rechazado(ra, "process", /código 1/);
  assert.match(ra.reason, /no se pudo clonar/);
  assert.ok(!ra.reason.includes("\u001b"));
  assert.deepEqual(restos(a.base), []);
  const b = preparar({ runner: { timedOut: true } });
  rechazado(stageExternal(b.entry, b.opts), "timeout", /tiempo/);
  assert.deepEqual(restos(b.base), []);
  const c = preparar({ runner: { error: { code: "ENOENT", message: "spawn ENOENT" } } });
  rechazado(stageExternal(c.entry, c.opts), "installer-unavailable", /no disponible/);
  assert.deepEqual(restos(c.base), []);
});

test("stage: instalador no disponible (falta o versión distinta) se rechaza antes de crear nada ni llamar al runner", () => {
  const { entry, base, runner, opts } = preparar();
  const r = stageExternal(entry, { ...opts, cli: undefined, resolve: () => { throw Object.assign(new Error("nope"), { code: "MODULE_NOT_FOUND" }); } });
  rechazado(r, "installer-unavailable");
  assert.equal(runner.calls.length, 0);
  assert.deepEqual(restos(base), []);
  const v = stageExternal(entry, { ...opts, nodeVersion: "22.19.0" });
  rechazado(v, "node-version");
  assert.equal(runner.calls.length, 0);
});

test("stage: una entrada sin pins completos o manual no llega ni a crear la carpeta temporal", () => {
  for (const cambio of [{ revision: undefined, integridad: undefined }, { revision: "main" }, { integridad: "sha256-corto" }, { modo: "manual", motivo_manual: "x" }, { repo: "docs.stripe.com" }]) {
    const { entry, base, runner, opts } = preparar();
    const r = stageExternal({ ...entry, ...cambio }, opts);
    rechazado(r, "not-approved");
    assert.equal(runner.calls.length, 0);
    assert.deepEqual(restos(base), []);
  }
});

test("stage: la carpeta temporal no puede estar dentro del proyecto", () => {
  const { entry, runner, opts } = preparar();
  const dentro = join(opts.cwd, "tmp-dentro");
  mkdirSync(dentro);
  const r = stageExternal(entry, { ...opts, tmpBase: dentro });
  rechazado(r, "unsafe-tmp");
  assert.equal(runner.calls.length, 0);
  assert.deepEqual(readdirSync(dentro), []);
});

// ── el guard de los tests ────────────────────────────────────────────────────

test("sin runner inyectado, bajo node --test el runner por defecto se niega antes de crear procesos", () => {
  assert.ok(process.env.NODE_TEST_CONTEXT, "este test solo tiene sentido bajo node --test");
  const { entry, base, opts } = preparar();
  const sinRunner = { ...opts };
  delete sinRunner.runner;
  assert.throws(() => stageExternal(entry, sinRunner), (/** @type {any} */ e) => e.code === "TK_TEST_GUARD" && /no ejecuta instaladores bajo los tests/.test(e.message));
  assert.deepEqual(restos(base), [], "el guard salta antes que cualquier efecto");
  assert.throws(() => defaultRunner({ argv: [process.execPath, "--version"], cwd: tmpdir(), env: {}, timeoutMs: 1000, maxBuffer: 1000 }), /no ejecuta instaladores bajo los tests/);
  assert.throws(() => defaultRunner([process.execPath, "--version"]), /no ejecuta instaladores bajo los tests/);
});

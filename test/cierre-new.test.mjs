// Cierre de tk new (TP-1218-C): --design contenido y applyOps que lee todos los orígenes antes de escribir.
// Hallazgos toolkit-public-2026-12-18-004 y toolkit-public-2026-12-02-002.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, symlinkSync, realpathSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { configFromFlags } from "../src/new.mjs";
import { buildOps, applyOps } from "../src/project.mjs";
import { checkDesignFile } from "../src/design.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo", "catalog.json"), "utf8"));
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), "tk-cierre-new-")));
const cli = (args, cwd, home) => spawnSync(process.execPath, [join(ROOT, "bin/tk.mjs"), ...args], {
  cwd, encoding: "utf8", env: { ...process.env, TOOLKIT_HOME: home },
});

// Todos los ficheros y enlaces de un árbol (sin descender por enlaces ni .git), ordenados
function walk(dir, base = dir, out = []) {
  for (const e of readdirSync(dir).sort()) {
    const p = join(dir, e);
    if (e === ".git") continue;
    if (lstatSync(p).isDirectory()) walk(p, base, out);
    else out.push(relative(base, p));
  }
  return out;
}

// ── --design (toolkit-public-2026-12-18-004 y la validación del 12-02-002) ──

test("--design con ruta inexistente falla antes de escribir nada", () => {
  const cwd = tmp(), home = tmp();
  const r = cli(["--preset", "landing", "--modules", "diseno", "--design", join(cwd, "no-existe.md"), "--yes"], cwd, home);
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /--design/);
  assert.deepEqual(readdirSync(cwd), []);
});

test("--design con un directorio falla antes de escribir nada", () => {
  const cwd = tmp(), home = tmp();
  mkdirSync(join(cwd, "carpeta.md"));
  const r = cli(["--preset", "landing", "--modules", "diseno", "--design", "carpeta.md", "--yes"], cwd, home);
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /--design/);
  assert.deepEqual(readdirSync(cwd), ["carpeta.md"]);
});

test("--design con un enlace simbólico falla antes de escribir nada", () => {
  const cwd = tmp(), home = tmp(), fuera = tmp();
  writeFileSync(join(fuera, "secreto.md"), "SECRETO");
  symlinkSync(join(fuera, "secreto.md"), join(cwd, "enlace.md"));
  const r = cli(["--preset", "landing", "--modules", "diseno", "--design", "enlace.md", "--yes"], cwd, home);
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /--design/);
  assert.deepEqual(readdirSync(cwd), ["enlace.md"]);
});

test("--design con un .md regular fuera del proyecto se acepta, se copia y se enseña su ruta real", () => {
  const cwd = tmp(), home = tmp(), fuera = tmp();
  writeFileSync(join(fuera, "ajeno.md"), "CONTENIDO AJENO");
  const r = cli(["--preset", "landing", "--modules", "diseno", "--design", join(fuera, "ajeno.md"), "--yes"], cwd, home);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(cwd, "DESIGN.md"), "utf8"), "CONTENIDO AJENO");
  assert.ok(r.stdout.includes(join(fuera, "ajeno.md")), `la salida no enseña la ruta real: ${r.stdout}`);
});

test("--design enseña la ruta real, no la del enlace por el que se llega a ella", () => {
  const cwd = tmp(), home = tmp(), fuera = tmp(), otro = tmp();
  writeFileSync(join(fuera, "real.md"), "X");
  symlinkSync(fuera, join(otro, "atajo"));
  const r = cli(["--preset", "landing", "--modules", "diseno", "--design", join(otro, "atajo", "real.md"), "--yes"], cwd, home);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(join(fuera, "real.md")), r.stdout);
});

test("--design con extensión que no es .md ni de tokens se rechaza sin escribir, dentro y fuera del proyecto", () => {
  const cwd = tmp(), home = tmp(), fuera = tmp();
  writeFileSync(join(cwd, "algo.txt"), "{}");
  writeFileSync(join(fuera, "notas.txt"), "x");
  for (const ruta of ["algo.txt", join(fuera, "notas.txt")]) {
    const r = cli(["--preset", "landing", "--modules", "diseno", "--design", ruta, "--yes"], cwd, home);
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(r.stderr, /--design: .*\.json.*\.md|--design: .*\.md.*\.json/s);
  }
  assert.deepEqual(readdirSync(cwd), ["algo.txt"]);
});

test("--design tokens.json fuera del proyecto se acepta y deja design/tokens.json con su contenido", () => {
  const cwd = tmp(), home = tmp(), fuera = tmp();
  writeFileSync(join(fuera, "tokens.json"), '{"color":"#000"}');
  const r = cli(["--preset", "landing", "--modules", "diseno", "--design", join(fuera, "tokens.json"), "--yes"], cwd, home);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(cwd, "design/tokens.json"), "utf8"), '{"color":"#000"}');
  assert.ok(r.stdout.includes(`se copia ${join(fuera, "tokens.json")} a design/tokens.json`), r.stdout);
});

test("--design con tokens que son un enlace simbólico se rechaza sin escribir", () => {
  const cwd = tmp(), home = tmp(), fuera = tmp();
  writeFileSync(join(fuera, "t.json"), "{}");
  symlinkSync(join(fuera, "t.json"), join(cwd, "tokens.json"));
  const r = cli(["--preset", "landing", "--modules", "diseno", "--design", "tokens.json", "--yes"], cwd, home);
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /enlace simbólico/);
  assert.deepEqual(readdirSync(cwd), ["tokens.json"]);
});

test("--design con un enlace .md que apunta fuera se rechaza aunque el destino sea un .md", () => {
  const cwd = tmp(), home = tmp(), fuera = tmp();
  writeFileSync(join(fuera, "secreto.md"), "SECRETO");
  symlinkSync(join(fuera, "secreto.md"), join(cwd, "enlace.md"));
  const r = cli(["--preset", "landing", "--modules", "diseno", "--design", "enlace.md", "--yes"], cwd, home);
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /enlace simbólico/);
  assert.deepEqual(readdirSync(cwd), ["enlace.md"]);
});

test("checkDesignFile: la validación compartida con el wizard cubre todos los casos", () => {
  const cwd = tmp(), fuera = tmp();
  writeFileSync(join(cwd, "a.md"), "a");
  writeFileSync(join(cwd, "B.MD"), "b");
  writeFileSync(join(fuera, "c.md"), "c");
  writeFileSync(join(fuera, "t.css"), "c");
  writeFileSync(join(cwd, "d.json"), "{}");
  mkdirSync(join(cwd, "e.md"));
  symlinkSync(join(fuera, "c.md"), join(cwd, "f.md"));
  assert.equal(checkDesignFile("a.md", cwd).real, join(cwd, "a.md"));
  assert.equal(checkDesignFile("B.MD", cwd).real, join(cwd, "B.MD"));
  assert.equal(checkDesignFile(join(fuera, "c.md"), cwd).real, join(fuera, "c.md"));
  assert.throws(() => checkDesignFile("no-existe.md", cwd), /no se puede leer/);
  assert.throws(() => checkDesignFile("d.json", cwd), /no termina en \.md/);
  assert.throws(() => checkDesignFile("d.json", cwd, "file"), /no termina en \.md/);
  // kind "tokens": solo extensiones de tokens, sin distinguir mayúsculas
  writeFileSync(join(cwd, "t1.JSON"), "{}");
  writeFileSync(join(cwd, "t2.scss"), "");
  writeFileSync(join(cwd, "t3.yml"), "");
  for (const f of ["d.json", "t1.JSON", "t2.scss", "t3.yml"]) assert.equal(checkDesignFile(f, cwd, "tokens").real, join(cwd, f));
  assert.equal(checkDesignFile(join(fuera, "t.css"), cwd, "tokens").real, join(fuera, "t.css"));
  assert.throws(() => checkDesignFile("a.md", cwd, "tokens"), /\.json.*\.css.*\.yml/);
  assert.throws(() => checkDesignFile("no-existe.json", cwd, "tokens"), /no se puede leer/);
  assert.throws(() => checkDesignFile("e.md", cwd, "tokens"), /no es un fichero/);
  symlinkSync(join(fuera, "t.css"), join(cwd, "g.css"));
  assert.throws(() => checkDesignFile("g.css", cwd, "tokens"), /enlace simbólico/);
  assert.throws(() => checkDesignFile("e.md", cwd), /no es un fichero/);
  assert.throws(() => checkDesignFile("f.md", cwd), /enlace simbólico/);
  assert.throws(() => checkDesignFile("", cwd), /no es un fichero|no se puede leer/);
  assert.throws(() => checkDesignFile(undefined, cwd), /no es un fichero|no se puede leer/);
});

test("--design con un fichero regular dentro del proyecto se copia a DESIGN.md", () => {
  const cwd = tmp(), home = tmp();
  writeFileSync(join(cwd, "mi-diseno.md"), "# Mi diseño\n");
  const r = cli(["--preset", "landing", "--modules", "diseno", "--design", "mi-diseno.md", "--yes"], cwd, home);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(cwd, "DESIGN.md"), "utf8"), "# Mi diseño\n");
});

// ── applyOps (toolkit-public-2026-12-02-002) ────────────────────────────────

test("applyOps: un copyFile ilegible en la última op no deja escrita ninguna de las anteriores", () => {
  const cwd = tmp();
  const ops = [
    { type: "file", path: "AGENTS.md", content: "a" },
    { type: "file", path: "memory/MEMORY.md", content: "m" },
    { type: "lines", path: ".gitignore", lines: ["x"] },
    { type: "copyFile", path: "DESIGN.md", from: join(cwd, "no-existe.md") },
  ];
  assert.throws(() => applyOps(cwd, ops, { stamp: "t" }), /no-existe\.md/);
  assert.deepEqual(readdirSync(cwd), []);
});

test("applyOps: un copyDir con origen inexistente tampoco deja nada escrito", () => {
  const cwd = tmp();
  const ops = [
    { type: "file", path: "AGENTS.md", content: "a" },
    { type: "copyDir", path: ".agents/skills/x", from: join(cwd, "no-existe") },
  ];
  assert.throws(() => applyOps(cwd, ops, { stamp: "t" }), /no-existe/);
  assert.deepEqual(readdirSync(cwd), []);
});

test("applyOps: un proyecto normal produce exactamente los ficheros que dicen sus ops", () => {
  const cwd = tmp();
  const det = { agents: ["claude-code", "codex", "hermes-agent"], globalSkills: {} };
  const cfg = configFromFlags(catalog, { preset: "landing", modules: ["diseno"], options: {}, skills: [], alsoInProject: [], description: "Web", design: { kind: "reference" } }, det, { chosen: null });
  const ops = buildOps(cfg, catalog, { root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk" });
  applyOps(cwd, ops, { stamp: "t" });
  const esperado = [];
  for (const op of ops) {
    if (op.type === "copyDir") esperado.push(...walk(/** @type {any} */ (op).from).map((f) => join(op.path, f)));
    else esperado.push(op.path);
  }
  assert.deepEqual(walk(cwd), [...new Set(esperado)].sort());
  assert.equal(readFileSync(join(cwd, "AGENTS.md"), "utf8").includes("## Diseño"), true);
});

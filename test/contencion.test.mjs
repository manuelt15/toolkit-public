// Hallazgo 002 del informe sellado: tk no puede escribir fuera de la carpeta del proyecto,
// ni siquiera cuando un enlace simbólico del repo apunta fuera. Enlaces reales en temporales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, symlinkSync, realpathSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { applyOps, isInside, resolveInside } from "../src/project.mjs";
import { addSkill } from "../src/maintain.mjs";
import { configFromFlags, execute } from "../src/new.mjs";
import { close, commitClose, prunePending } from "../src/session.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "toolkit-test-"));
const stamp = "20261125-1000";

test("applyOps escribe dentro del proyecto y resuelve la ruta real", () => {
  const cwd = tmp();
  applyOps(cwd, [{ type: "file", path: "memory/MEMORY.md", content: "memoria\n" }], { stamp });
  assert.equal(readFileSync(join(cwd, "memory/MEMORY.md"), "utf8"), "memoria\n");
  assert.equal(resolveInside(cwd, "memory/MEMORY.md"), join(cwd, "memory/MEMORY.md"));
  assert.ok(isInside(realpathSync(cwd), realpathSync(join(cwd, "memory/MEMORY.md"))));
});

test("applyOps no escribe fuera cuando memory/ es un enlace a otra carpeta", () => {
  const cwd = tmp(), fuera = tmp();
  symlinkSync(fuera, join(cwd, "memory"));
  assert.throws(
    () => applyOps(cwd, [{ type: "file", path: "memory/MEMORY.md", content: "memoria\n" }], { stamp }),
    (e) => e instanceof Error && e.message.includes(realpathSync(fuera)) && /sale del proyecto/.test(e.message),
  );
  assert.deepEqual(readdirSync(fuera), []);
});

test("applyOps no toca un .gitignore enlazado a un fichero de fuera", () => {
  const cwd = tmp(), fuera = tmp();
  const externo = join(fuera, "zshrc");
  writeFileSync(externo, "export PATH=x\n");
  symlinkSync(externo, join(cwd, ".gitignore"));
  assert.throws(
    () => applyOps(cwd, [{ type: "lines", path: ".gitignore", lines: ["node_modules/"] }], { stamp }),
    (e) => e instanceof Error && e.message.includes(realpathSync(externo)),
  );
  assert.equal(readFileSync(externo, "utf8"), "export PATH=x\n");
});

test("un enlace relativo que no sale del proyecto sigue funcionando", () => {
  const cwd = tmp();
  mkdirSync(join(cwd, ".agents/skills/cierre"), { recursive: true });
  mkdirSync(join(cwd, ".claude"));
  symlinkSync("../.agents/skills", join(cwd, ".claude/skills"));
  applyOps(cwd, [{ type: "file", path: ".claude/skills/cierre/NOTAS.md", content: "dentro\n" }], { stamp });
  assert.equal(readFileSync(join(cwd, ".agents/skills/cierre/NOTAS.md"), "utf8"), "dentro\n");
  assert.equal(readFileSync(join(cwd, ".claude/skills/cierre/NOTAS.md"), "utf8"), "dentro\n");
});

test("tk skills add no copia fuera cuando .agents/skills es un enlace a otra carpeta", () => {
  const cwd = tmp(), fuera = tmp(), root = tmp();
  mkdirSync(join(root, "assets/skills/cierre"), { recursive: true });
  writeFileSync(join(root, "assets/skills/cierre/SKILL.md"), "skill\n");
  writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify({ version: "0.1.1", arquitectura: "web", modulos: [], opciones: {}, skills: [], agentes: [] }));
  mkdirSync(join(cwd, ".agents"), { recursive: true });
  symlinkSync(fuera, join(cwd, ".agents/skills"));
  const catalog = { modules: {}, skills: { cierre: { id: "cierre", origen: "propia", nivel: "incluida", para_que: "cierre" } } };
  assert.throws(
    () => addSkill(cwd, "cierre", { catalog, root, version: "0.1.1", log: () => {} }),
    (e) => e instanceof Error && e.message.includes(realpathSync(fuera)) && /sale del proyecto/.test(e.message),
  );
  assert.deepEqual(readdirSync(fuera), []);
});

test("tk close no escribe fuera cuando memory/ es un enlace a otra carpeta", () => {
  const cwd = tmp(), fuera = tmp();
  writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify({ version: "0.1.1", arquitectura: "web", modulos: [], opciones: {}, skills: [], agentes: [] }));
  symlinkSync(fuera, join(cwd, "memory"));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", ...args], { cwd, stdio: "ignore" });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "inicio");
  assert.throws(
    () => close(cwd, { today: "2026-12-11", log: () => {} }),
    (e) => e instanceof Error && e.message.includes(realpathSync(fuera)) && /sale del proyecto/.test(e.message),
  );
  assert.deepEqual(readdirSync(fuera), []);
});

test("tk close --commit no archiva pending fuera cuando memory/ es un enlace", () => {
  const cwd = tmp(), fuera = tmp();
  const pending = "# Pendientes\n\n## ⏳ Abierto\n- a\n\n## ✅ Hecho X\ndetalle\n";
  writeFileSync(join(fuera, "pending.md"), pending);
  symlinkSync(fuera, join(cwd, "memory"));
  assert.throws(
    () => commitClose(cwd, { today: "2026-12-11", log: () => {} }),
    (e) => e instanceof Error && e.message.includes(realpathSync(fuera)) && /sale del proyecto/.test(e.message),
  );
  assert.deepEqual(readdirSync(fuera), ["pending.md"]);
  assert.equal(readFileSync(join(fuera, "pending.md"), "utf8"), pending);
});

// Enlaces ROTOS (destino inexistente): realpath da ENOENT y la escritura crearía el destino fuera
test("resolveInside rechaza un enlace roto que apunta fuera del proyecto", () => {
  const cwd = tmp(), fuera = tmp();
  const destino = join(fuera, "no-existe.md");
  symlinkSync(destino, join(cwd, "colgante.md"));
  assert.throws(
    () => resolveInside(cwd, "colgante.md"),
    (e) => e instanceof Error && /enlace roto/.test(e.message),
  );
  assert.equal(existsSync(destino), false);
});

test("resolveInside rechaza un enlace roto en un directorio intermedio", () => {
  const cwd = tmp(), fuera = tmp();
  symlinkSync(join(fuera, "no-existe"), join(cwd, "memory"));
  assert.throws(() => resolveInside(cwd, "memory/MEMORY.md"), /enlace roto/);
});

test("prunePending no crea pending-archive.md fuera cuando es un enlace roto", () => {
  const cwd = tmp(), fuera = tmp();
  mkdirSync(join(cwd, "memory"));
  writeFileSync(join(cwd, "memory/pending.md"), "# P\n\n## ✅ Hecho X\ndetalle\n");
  const destino = join(fuera, "archivo.md");
  symlinkSync(destino, join(cwd, "memory/pending-archive.md"));
  assert.throws(() => prunePending(join(cwd, "memory"), "2026-12-18", { cwd }), /enlace roto/);
  assert.equal(existsSync(destino), false);
});

test("applyOps no crea fuera un .gitignore que es un enlace roto", () => {
  const cwd = tmp(), fuera = tmp();
  const destino = join(fuera, "zshrc");
  symlinkSync(destino, join(cwd, ".gitignore"));
  assert.throws(
    () => applyOps(cwd, [{ type: "lines", path: ".gitignore", lines: ["node_modules/"] }], { stamp }),
    /enlace roto/,
  );
  assert.equal(existsSync(destino), false);
});

test("un enlace roto con destino dentro del proyecto tambien se rechaza", () => {
  const cwd = tmp();
  symlinkSync(join(cwd, "no-existe.md"), join(cwd, "colgante.md"));
  assert.throws(() => resolveInside(cwd, "colgante.md"), /enlace roto/);
});

// Hallazgo 004: tras los comandos de terceros, la reescritura de lock/pending/AGENTS.md vuelve a comprobar la
// ruta. Con las externas ya fijadas el instalador sí se llama (con permiso): si deja AGENTS.md como enlace a un
// fichero de fuera, tk se niega a reescribirlo y no escribe fuera.
test("execute no escribe fuera aunque un instalador deje AGENTS.md como enlace", () => {
  const cwd = tmp(), fuera = tmp();
  const ROOT = join(import.meta.dirname, "..");
  const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo/catalog.json"), "utf8"));
  const externo = join(fuera, "zshrc");
  writeFileSync(externo, "export PATH=x\n");
  let llamado = false;
  const runner = () => {
    llamado = true;
    rmSync(join(cwd, "AGENTS.md"));
    symlinkSync(externo, join(cwd, "AGENTS.md"));
    return { status: 1, stdout: "", stderr: "" };
  };
  const cfg = configFromFlags(catalog,
    { preset: "landing", modules: ["testing"], options: {}, skills: ["tdd"], alsoInProject: [], description: "Web de prueba", design: { kind: "reference" } },
    { agents: ["claude-code", "codex", "hermes-agent"], globalSkills: {} }, { chosen: null });
  assert.throws(() => execute(cfg, catalog, { cwd, root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk", dryRun: false, consent: "todos", runner, log: () => {} }), /sale del proyecto/);
  assert.equal(llamado, true);
  assert.equal(readFileSync(externo, "utf8"), "export PATH=x\n");
});

// Hallazgo 002 del informe sellado: tk no puede escribir fuera de la carpeta del proyecto,
// ni siquiera cuando un enlace simbólico del repo apunta fuera. Enlaces reales en temporales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { applyOps, isInside, resolveInside } from "../src/project.mjs";
import { addSkill } from "../src/maintain.mjs";
import { close, commitClose } from "../src/session.mjs";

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

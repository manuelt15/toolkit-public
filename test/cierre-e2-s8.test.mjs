// TP-1218-E2 S8: applyOps es todo o nada de verdad.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, readlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { applyOps } from "../src/project.mjs";
import { tmp, arbol } from "./e2-ayudas.mjs";

test("S8 applyOps: si una operación posterior falla, el proyecto queda exactamente como estaba", () => {
  const cwd = tmp();
  writeFileSync(join(cwd, "AGENTS.md"), "viejo\n");
  writeFileSync(join(cwd, ".gitignore"), "existente\n");
  mkdirSync(join(cwd, ".agents/skills/propia"), { recursive: true });
  writeFileSync(join(cwd, ".agents/skills/propia/a.txt"), "a-vieja");
  writeFileSync(join(cwd, "bloqueo"), "soy un fichero");
  const origen = tmp();
  writeFileSync(join(origen, "b.txt"), "b-nueva");
  const antes = arbol(cwd);
  const ops = [
    { type: "file", path: "AGENTS.md", content: "nuevo\n" },
    { type: "lines", path: ".gitignore", lines: ["node_modules/"] },
    { type: "symlink", path: ".claude/skills", target: "../.agents/skills" },
    { type: "copyDir", path: ".agents/skills/propia", from: origen },
    { type: "file", path: "docs/nuevo.md", content: "n" },
    { type: "file", path: "bloqueo/x.md", content: "z" }, // falla: «bloqueo» es un fichero
  ];
  assert.throws(() => applyOps(cwd, ops, { stamp: "t" }), /bloqueo\/x\.md/);
  assert.deepEqual(arbol(cwd), antes);
});

test("S8 applyOps: el error dice que se revirtió y conserva la causa", () => {
  const cwd = tmp();
  writeFileSync(join(cwd, "bloqueo"), "x");
  let err;
  try { applyOps(cwd, [{ type: "file", path: "a.md", content: "a" }, { type: "file", path: "bloqueo/x.md", content: "z" }], { stamp: "t" }); } catch (e) { err = e; }
  assert.ok(err);
  assert.match(err.message, /revertid/i);
  assert.ok(err.cause, "falta la causa original");
  assert.equal(existsSync(join(cwd, "a.md")), false);
});

test("S8 applyOps: sin fallos escribe todo", () => {
  const cwd = tmp();
  const informe = applyOps(cwd, [
    { type: "file", path: "memory/a.md", content: "a" },
    { type: "symlink", path: ".claude/skills", target: "../.agents/skills" },
  ], { stamp: "t" });
  assert.equal(informe.length, 2);
  assert.equal(readFileSync(join(cwd, "memory/a.md"), "utf8"), "a");
  assert.equal(readlinkSync(join(cwd, ".claude/skills")), "../.agents/skills");
});

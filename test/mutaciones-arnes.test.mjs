// Comprueba el criterio del arnés de mutaciones sin lanzar la suite entera.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { contar, testsRojos, clasificar, MUTANTES } from "./mutaciones.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("cada mutante encuentra su fragmento exactamente una vez", () => {
  for (const m of MUTANTES) {
    const texto = readFileSync(join(ROOT, m.file), "utf8");
    assert.equal(texto.split(m.old).length - 1, 1, `${m.id}: el fragmento debe aparecer una sola vez en ${m.file}`);
  }
});

const spec = (pass, fail, rojos = []) => [
  ...rojos.map((n) => `✖ ${n} (1.2ms)`),
  `ℹ tests ${pass + fail}`,
  `ℹ pass ${pass}`,
  `ℹ fail ${fail}`,
].join("\n");

test("cuenta el resumen de node --test en spec y en TAP", () => {
  assert.deepEqual(contar(spec(86, 2)), { pass: 86, fail: 2 });
  assert.deepEqual(contar("# tests 4\n# pass 3\n# fail 1"), { pass: 3, fail: 1 });
  assert.deepEqual(contar("sin resumen"), { pass: null, fail: null });
});

test("un mutante que rompe un módulo es fallo del arnés, no un mutante muerto", () => {
  for (const roto of [
    "SyntaxError: Unexpected end of input",
    "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/x'",
    "Error: Cannot find module '/x'",
  ]) {
    const r = clasificar({ status: 1, stdout: `✖ test/toolkit.test.mjs (12ms)\nℹ pass 2\nℹ fail 1\n${roto}`, stderr: "" });
    assert.equal(r.estado, "ARNES", roto);
  }
});

test("un proceso sin código de salida es fallo del arnés", () => {
  assert.equal(clasificar({ status: null, stdout: spec(80, 1, ["algo"]), stderr: "" }).estado, "ARNES");
});

test("sin test nombrado no hay KILLED: es fallo del arnés", () => {
  const r = clasificar({ status: 1, stdout: "ℹ pass 84\nℹ fail 1", stderr: "" });
  assert.equal(r.estado, "ARNES");
});

test("KILLED exige fail > 0 y un test con nombre", () => {
  const r = clasificar({ status: 1, stdout: spec(84, 2, ["doctor avisa", "doctor --fix"]), stderr: "" });
  assert.deepEqual(r, { estado: "KILLED", pass: 84, fail: 2, rojos: ["doctor avisa", "doctor --fix"] });
  assert.deepEqual(testsRojos(spec(84, 1, ["doctor avisa", "doctor avisa"])), ["doctor avisa"]);
});

test("con fail 0 el mutante sobrevive aunque la suite salga con código 0", () => {
  const r = clasificar({ status: 0, stdout: spec(86, 0), stderr: "" });
  assert.equal(r.estado, "SURVIVES");
  assert.equal(r.pass, 86);
});

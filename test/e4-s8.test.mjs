// TP-1218-E4 S8: el rollback de un enlace creado por applyOps solo borra lo que creó él y solo si sigue siendo lo mismo.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { readFileSync, readlinkSync, lstatSync, existsSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { applyOps } from "../src/project.mjs";
import { tmp } from "./e2-ayudas.mjs";

const existe = (p) => { try { lstatSync(p); return true; } catch { return false; } };
const parchea = (nombre, fn) => {
  const f = /** @type {any} */ (fs);
  const orig = f[nombre];
  f[nombre] = fn(orig);
  syncBuiltinESMExports();
  return () => { f[nombre] = orig; syncBuiltinESMExports(); };
};

test("S8: si crear el enlace falla porque alguien puso un fichero ahí, el rollback no borra ese fichero (no lo creó applyOps)", () => {
  const cwd = tmp();
  const ajeno = join(cwd, ".claude/skills");
  const restaura = parchea("symlinkSync", (orig) => (/** @type {any} */ target, /** @type {any} */ ruta, /** @type {any[]} */ ...r) => {
    if (String(ruta) === ajeno) { writeFileSync(ruta, "AJENO"); throw Object.assign(new Error("EEXIST: carrera simulada"), { code: "EEXIST" }); }
    return orig(target, ruta, ...r);
  });
  try {
    assert.throws(() => applyOps(cwd, [{ type: "symlink", path: ".claude/skills", target: "../.agents/skills" }], { stamp: "t" }));
  } finally { restaura(); }
  assert.ok(existe(ajeno), "el rollback borró un fichero que applyOps no creó");
  assert.equal(readFileSync(ajeno, "utf8"), "AJENO");
});

test("S8: si el enlace creado se cambió entretanto por otro, el rollback no lo borra y lo dice", () => {
  const cwd = tmp();
  const enlace = join(cwd, ".claude/skills");
  const restaura = parchea("writeFileSync", (orig) => (/** @type {any} */ ruta, /** @type {any} */ datos, /** @type {any[]} */ ...r) => {
    if (String(ruta) === join(cwd, "a.txt")) {
      rmSync(enlace);
      symlinkSync("/tmp/otro-destino-del-usuario", enlace); // el usuario lo cambia mientras se aplica
      throw Object.assign(new Error("EIO: fallo simulado"), { code: "EIO" });
    }
    return orig(ruta, datos, ...r);
  });
  let error;
  try {
    applyOps(cwd, [{ type: "symlink", path: ".claude/skills", target: "../.agents/skills" }, { type: "file", path: "a.txt", content: "x" }], { stamp: "t" });
  } catch (e) { error = e; } finally { restaura(); }
  assert.ok(error, "debía fallar");
  assert.ok(existe(enlace), "el rollback borró un enlace que ya no era el suyo");
  assert.equal(lstatSync(enlace).isSymbolicLink(), true);
  assert.equal(readlinkSync(enlace), "/tmp/otro-destino-del-usuario");
  assert.match(error.message, /NO se pudo revertir del todo/);
  assert.match(error.message, /\.claude\/skills/);
});

test("S8: el caso normal sigue revirtiendo: el enlace creado por applyOps se borra si una operación posterior falla", () => {
  const cwd = tmp();
  const restaura = parchea("writeFileSync", (orig) => (/** @type {any} */ ruta, /** @type {any} */ datos, /** @type {any[]} */ ...r) => {
    if (String(ruta) === join(cwd, "a.txt")) throw Object.assign(new Error("EIO: fallo simulado"), { code: "EIO" });
    return orig(ruta, datos, ...r);
  });
  try {
    assert.throws(() => applyOps(cwd, [{ type: "symlink", path: ".claude/skills", target: "../.agents/skills" }, { type: "file", path: "a.txt", content: "x" }], { stamp: "t" }), /Se ha revertido todo/);
  } finally { restaura(); }
  assert.ok(!existsSync(join(cwd, ".claude/skills")) && !existsSync(join(cwd, ".claude")));
});

// TP-1218-E8: el rollback trata una ruta inexistente por ENOTDIR igual que por ENOENT.
// Node 22.20 en Linux hace que rmSync({force:true}) lance ENOTDIR cuando el padre es un fichero;
// aquí se inyecta ese error para que el test no dependa de la plataforma.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { restaurar } from "../src/project.mjs";
import { tmp } from "./e2-ayudas.mjs";

const fallo = (code) => () => { throw Object.assign(new Error(code), { code }); };

test("E8 restaurar: ENOTDIR al quitar lo escrito es «no existe», no un fallo", () => {
  const cwd = tmp();
  assert.doesNotThrow(() => restaurar(join(cwd, "bloqueo/x.md"), { bak: null, escrito: true }, fallo("ENOTDIR")));
});

test("E8 restaurar: ENOENT sigue siendo ausencia", () => {
  const cwd = tmp();
  assert.doesNotThrow(() => restaurar(join(cwd, "x.md"), { bak: null, escrito: true }, fallo("ENOENT")));
});

test("E8 restaurar: un fallo real al quitar (EACCES) sigue propagándose", () => {
  const cwd = tmp();
  assert.throws(() => restaurar(join(cwd, "x.md"), { bak: null, escrito: true }, fallo("EACCES")), { code: "EACCES" });
});

test("E8 restaurar: con ENOTDIR al quitar, la copia anterior igualmente vuelve a su sitio", () => {
  const cwd = tmp();
  const dest = join(cwd, "a.md");
  const bak = `${dest}.bak-toolkit-t`;
  writeFileSync(bak, "anterior");
  restaurar(dest, { bak, escrito: true }, fallo("ENOTDIR"));
  assert.equal(readFileSync(dest, "utf8"), "anterior");
  assert.equal(existsSync(bak), false);
});

test("E8 restaurar: sin ENOTDIR, el caso real (ruta bajo un fichero) no lanza en esta plataforma", () => {
  const cwd = tmp();
  writeFileSync(join(cwd, "bloqueo"), "x");
  assert.doesNotThrow(() => restaurar(join(cwd, "bloqueo/x.md"), { bak: null, escrito: true }));
});

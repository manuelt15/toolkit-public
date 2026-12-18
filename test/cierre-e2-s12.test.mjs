// TP-1218-E2 S12: temporales exclusivos del lock y del cierre.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdirSync, writeFileSync, readFileSync, readdirSync, symlinkSync, lstatSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import * as project from "../src/project.mjs";
import { prunePending } from "../src/session.mjs";
import { tmp } from "./e2-ayudas.mjs";

test("S12 writeLockAtomic: un enlace plantado en el nombre antiguo del temporal no desvía la escritura", () => {
  const cwd = tmp();
  const fuera = join(tmp(), "ajeno.txt");
  writeFileSync(fuera, "ORIGINAL");
  symlinkSync(fuera, join(cwd, `toolkit.lock.json.tmp-${process.pid}`));
  project.writeLockAtomic(cwd, { toolkit: "0.3.0", modulos: [] });
  assert.equal(readFileSync(fuera, "utf8"), "ORIGINAL", "se escribió a través del enlace");
  assert.equal(lstatSync(join(cwd, "toolkit.lock.json")).isSymbolicLink(), false);
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8")), { toolkit: "0.3.0", modulos: [] });
});

test("S12 writeAtomicExclusive: si el temporal ya existe falla sin seguirlo ni borrarlo (no es suyo)", () => {
  const cwd = tmp();
  const fuera = join(tmp(), "ajeno.txt");
  writeFileSync(fuera, "ORIGINAL");
  const dest = join(cwd, "destino.txt");
  writeFileSync(dest, "VIEJO");
  const tmpAjeno = join(cwd, `.destino.txt.tmp-${process.pid}-fijo`);
  symlinkSync(fuera, tmpAjeno);
  assert.throws(() => project.writeAtomicExclusive(dest, "NUEVO", { rand: () => "fijo" }), /EEXIST/);
  assert.equal(readFileSync(fuera, "utf8"), "ORIGINAL");
  assert.equal(readFileSync(dest, "utf8"), "VIEJO");
  assert.equal(lstatSync(tmpAjeno).isSymbolicLink(), true, "limpió un temporal que no era suyo");
});

test("S12 writeAtomicExclusive: el nombre del temporal lleva sufijo aleatorio y se abre en modo exclusivo", () => {
  const cwd = tmp();
  const f = /** @type {any} */ (fs);
  const orig = f.openSync;
  /** @type {Array<[string, string]>} */
  const abiertos = [];
  f.openSync = (/** @type {any[]} */ ...a) => { abiertos.push([String(a[0]), String(a[1])]); return orig(...a); };
  syncBuiltinESMExports();
  try {
    project.writeAtomicExclusive(join(cwd, "d.txt"), "uno");
    project.writeAtomicExclusive(join(cwd, "d.txt"), "dos");
  } finally {
    f.openSync = orig;
    syncBuiltinESMExports();
  }
  assert.equal(abiertos.length, 2);
  assert.notEqual(abiertos[0][0], abiertos[1][0], "dos escrituras usaron el mismo nombre de temporal");
  for (const [ruta, modo] of abiertos) {
    assert.match(ruta, /\.d\.txt\.tmp-\d+-[0-9a-f]{12}$/);
    assert.equal(modo, "wx");
  }
});

test("S12 writeAtomicExclusive: si el rename falla borra su propio temporal", () => {
  const cwd = tmp();
  mkdirSync(join(cwd, "destino")); // un directorio no admite el rename de un fichero encima
  writeFileSync(join(cwd, "destino", "dentro"), "x");
  assert.throws(() => project.writeAtomicExclusive(join(cwd, "destino"), "NUEVO"));
  assert.deepEqual(readdirSync(cwd).filter((f) => f.includes(".tmp-")), []);
});

test("S12 cierre: un enlace plantado en el temporal del cierre no desvía la escritura de pending.md", () => {
  const cwd = tmp();
  const mem = join(cwd, "memory");
  mkdirSync(mem);
  writeFileSync(join(mem, "pending.md"), "# Pendientes\n\n## ⏳ Abierto\n- a\n\n## ✅ Hecho X\ndetalle\n");
  const fuera = join(tmp(), "ajeno.txt");
  writeFileSync(fuera, "ORIGINAL");
  symlinkSync(fuera, join(mem, `.pending.md.tmp-${process.pid}-1`));
  symlinkSync(fuera, join(mem, `.pending-archive.md.tmp-${process.pid}-1`));
  const m = mock.method(Date, "now", () => 1);
  try {
    assert.deepEqual(prunePending(mem, "2026-12-18", { cwd }), ["## ✅ Hecho X"]);
  } finally { m.mock.restore(); }
  assert.equal(readFileSync(fuera, "utf8"), "ORIGINAL", "se escribió a través del enlace");
  assert.equal(lstatSync(join(mem, "pending.md")).isSymbolicLink(), false);
});

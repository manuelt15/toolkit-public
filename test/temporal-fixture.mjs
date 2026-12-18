// Fichero de pruebas de juguete para test/temporal.test.mjs: ensucia el temporal como lo hacen
// los tests reales (mkdtempSync(tmpdir())) y no se recoge en la suite (no acaba en .test.mjs).
//   FIXTURE_FALLA=1   hace que el test falle (el envoltorio debe limpiar igualmente)
//   FIXTURE_ESPERA=1  avisa con "listo" y se queda esperando una señal
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("ensucia el temporal", async () => {
  console.log(`TMPDIR_DEL_TEST=${tmpdir()}`);
  for (const prefijo of ["toolkit-fix-", "tk-fix-"]) {
    const d = mkdtempSync(join(tmpdir(), prefijo));
    mkdirSync(join(d, "a/b"), { recursive: true });
    writeFileSync(join(d, "a/b/f.txt"), "x");
    // Un test que cierra los permisos de una carpeta no puede impedir que se borre la raíz.
    mkdirSync(join(d, "cerrada"));
    writeFileSync(join(d, "cerrada/f.txt"), "x");
    chmodSync(join(d, "cerrada"), 0o000);
  }
  if (process.env.FIXTURE_FALLA) throw new Error("fallo a propósito");
  if (process.env.FIXTURE_ESPERA) {
    console.log("listo");
    await new Promise(() => setInterval(() => {}, 1000));
  }
});

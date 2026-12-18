// Segunda red del temporal: lo que un fichero de tests crea con `crearTmp` se borra al terminar el
// fichero. La primera red es scripts/con-temporal.mjs (una raíz por ejecución); esta evita que un
// fichero acumule carpetas mientras corre y cubre `node --test` lanzado a mano.
import { after } from "node:test";
import { mkdtempSync, rmSync, readdirSync, lstatSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const creadas = new Set();

const abrir = (p) => {
  let st; try { st = lstatSync(p); } catch { return; }
  if (st.isSymbolicLink() || !st.isDirectory()) return;
  try { chmodSync(p, 0o700); } catch { /* ya no está */ }
  let ns; try { ns = readdirSync(p); } catch { return; }
  for (const n of ns) abrir(join(p, n));
};

after(() => {
  for (const d of creadas) {
    try { rmSync(d, { recursive: true, force: true }); } catch { abrir(d); rmSync(d, { recursive: true, force: true }); }
  }
  creadas.clear();
});

export function crearTmp(prefijo) {
  const d = mkdtempSync(join(tmpdir(), prefijo));
  creadas.add(d);
  return d;
}

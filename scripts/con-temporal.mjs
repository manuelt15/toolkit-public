#!/usr/bin/env node
// Ejecuta un comando con un temporal propio y lo borra entero al terminar.
//
//   node scripts/con-temporal.mjs <comando> [args...]
//
// Por qué: los tests crean carpetas `toolkit-*`/`tk-*` con mkdtempSync(tmpdir()) y el arnés de
// mutaciones repite la suite una vez por mutante. Sin raíz propia cada ejecución deja cientos de
// miles de carpetas en el temporal del sistema (llenaron el disco una vez). Con TMPDIR/TMP/TEMP
// apuntando a una raíz de la ejecución, `tmpdir()` de los tests cae dentro y todo se va con ella.
//
// La raíz se borra al terminar el comando, y también si llega SIGINT/SIGTERM/SIGHUP (se reenvía
// la señal al hijo, se espera a que acabe y se borra). Un SIGKILL del propio envoltorio no se
// puede atrapar: ahí la raíz `tk-run-*` queda a la vista y se borra a mano.
import { mkdtempSync, rmSync, realpathSync, readdirSync, lstatSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename, resolve } from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

export const PREFIJO_RAIZ = "tk-run-";

// Crea la raíz de una ejecución dentro de `base` (por defecto, el temporal del sistema).
export function crearRaiz(base = tmpdir(), prefijo = PREFIJO_RAIZ) {
  return realpathSync(mkdtempSync(join(base, prefijo)));
}

// Entorno con todos los nombres que usan los programas para localizar el temporal.
export function entornoTemporal(raiz, env = process.env) {
  return { ...env, TMPDIR: raiz, TMP: raiz, TEMP: raiz };
}

function devolverPermisos(dir) {
  let st;
  try { st = lstatSync(dir); } catch { return; }
  if (st.isSymbolicLink() || !st.isDirectory()) return;
  try { chmodSync(dir, 0o700); } catch { /* ya no está */ }
  let nombres;
  try { nombres = readdirSync(dir); } catch { return; }
  for (const n of nombres) devolverPermisos(join(dir, n));
}

// Borra la raíz. Solo borra carpetas con el prefijo de raíz: un fallo de ruta nunca borra otra cosa.
export function borrarRaiz(raiz, prefijo = PREFIJO_RAIZ) {
  if (!raiz || !basename(raiz).startsWith(prefijo)) throw new Error(`se niega a borrar una ruta que no es una raíz ${prefijo}*: ${raiz}`);
  try {
    rmSync(raiz, { recursive: true, force: true });
  } catch {
    // Un test que dejó una carpeta sin permisos (chmod 000) impide el borrado: se devuelven y se reintenta.
    devolverPermisos(raiz);
    rmSync(raiz, { recursive: true, force: true });
  }
}

// Lanza `argv` con la raíz propia y devuelve el código de salida (128+n si lo mató una señal).
export function conTemporal(argv, { base = tmpdir(), env = process.env, cwd = process.cwd() } = {}) {
  const raiz = crearRaiz(base);
  return new Promise((listo, falla) => {
    let hijo = null, pedida = null, cerrado = false;
    const manejadores = {};
    const salir = (fn) => (arg) => {
      if (cerrado) return;
      cerrado = true;
      for (const [s, h] of Object.entries(manejadores)) process.off(s, h);
      try { borrarRaiz(raiz); } catch (e) { return falla(e); }
      fn(arg);
    };
    const fin = salir(listo), error = salir(falla);
    for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      manejadores[s] = () => {
        pedida = s;
        hijo?.kill(s);
        // Un hijo que ignora la señal no puede dejar la raíz viva para siempre.
        setTimeout(() => hijo?.kill("SIGKILL"), 5000).unref();
      };
      process.on(s, manejadores[s]);
    }
    hijo = spawn(argv[0], argv.slice(1), { cwd, env: entornoTemporal(raiz, env), stdio: "inherit" });
    hijo.on("error", error);
    hijo.on("close", (codigo, senal) => {
      if (senal) return fin(128 + (({ SIGINT: 2, SIGHUP: 1, SIGTERM: 15, SIGKILL: 9 })[senal] ?? 0));
      fin(pedida && codigo === 0 ? 128 : codigo ?? 1);
    });
  });
}

const esPrincipal = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (esPrincipal) {
  const argv = process.argv.slice(2);
  if (!argv.length) {
    console.error("uso: node scripts/con-temporal.mjs <comando> [args...]");
    process.exit(2);
  }
  conTemporal(argv).then(
    (c) => process.exit(c),
    (e) => { console.error(e.message); process.exit(2); },
  );
}

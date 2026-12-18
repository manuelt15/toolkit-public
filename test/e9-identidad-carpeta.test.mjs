// TP-1218-E9: la identidad de la carpeta que creó applyOps no puede depender solo del número de inodo.
// En ext4/Linux, borrar una carpeta y crear otra en la misma ruta reutiliza el inodo, y el rollback
// la daba por suya. Aquí el caso se fuerza de forma determinista (sin depender del sistema de ficheros).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { lstatSync, mkdirSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { applyOps } from "../src/project.mjs";
import { tmp } from "./external-fixtures.mjs";

const parchea = (nombre, fn) => {
  const f = /** @type {any} */ (fs);
  const orig = f[nombre];
  f[nombre] = fn(orig);
  syncBuiltinESMExports();
  return () => { f[nombre] = orig; syncBuiltinESMExports(); };
};

const OPS = [{ type: "symlink", path: ".claude/skills", target: "../.agents/skills" }, { type: "file", path: "a.txt", content: "x" }];
const existe = (p) => { try { lstatSync(p); return true; } catch { return false; } };

/** Falla la escritura de a.txt con EIO; antes, ejecuta `antes()`. */
function conFalloEnA(cwd, antes) {
  return parchea("writeFileSync", (orig) => (/** @type {any} */ p, /** @type {any} */ datos, /** @type {any[]} */ ...r) => {
    if (String(p) === join(cwd, "a.txt")) { antes(); throw Object.assign(new Error("EIO: fallo simulado"), { code: "EIO" }); }
    return orig(p, datos, ...r);
  });
}

/**
 * La carpeta de applyOps es sustituida por otra y el «sistema de ficheros» devuelve, al deshacer, la identidad
 * que `falsea(vista, bigint)` diga sobre la que se vio al crearla. Devuelve el error de applyOps y la carpeta.
 */
function sustituidaConIdentidad(falsea) {
  const cwd = tmp("toolkit-e9-");
  const dir = join(cwd, ".claude");
  let vista = null, sustituida = false;
  const restauraLstat = parchea("lstatSync", (orig) => (/** @type {any} */ p, /** @type {any[]} */ ...r) => {
    const st = orig(p, ...r);
    if (String(p) !== dir) return st;
    vista ??= st;
    if (!sustituida) return st;
    return Object.assign(Object.create(st), falsea(vista, typeof st.ino === "bigint"));
  });
  const restauraWrite = conFalloEnA(cwd, () => { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir); sustituida = true; });
  let error;
  try { applyOps(cwd, OPS, { stamp: "t" }); } catch (e) { error = /** @type {any} */ (e); } finally { restauraWrite(); restauraLstat(); }
  return { error, dir };
}

test("E9-1: una carpeta sustituida que reutiliza el mismo inodo pero nació en otro instante no se borra", () => {
  // El sistema de ficheros «reutiliza» el inodo: mismo ino y dev que la carpeta creada, distinta fecha de nacimiento.
  const { error, dir } = sustituidaConIdentidad((vista, bigint) => ({
    ino: vista.ino, dev: vista.dev,
    ...(bigint ? { birthtimeNs: vista.birthtimeNs + 5_000_000_000n } : { birthtimeMs: vista.birthtimeMs + 5000 }),
  }));
  assert.ok(error, "debía fallar");
  assert.match(error.message, /NO se pudo revertir del todo/, error.message);
  assert.match(error.message, /otra fecha de nacimiento/, `no se rechazó por la fecha de nacimiento: ${error.message}`);
  assert.equal(existe(dir), true, "el rollback borró una carpeta que reutilizaba el inodo pero no era la creada");
});

test("E9-4: otro inodo con la misma fecha de nacimiento (reloj grueso del kernel) tampoco se borra", () => {
  const { error, dir } = sustituidaConIdentidad((vista) => ({ ino: vista.ino + 1n, dev: vista.dev, birthtimeNs: vista.birthtimeNs }));
  assert.ok(error, "debía fallar");
  assert.match(error.message, /NO se pudo revertir del todo/, error.message);
  assert.match(error.message, /ya no es la carpeta que se creó: no se borra/, error.message);
  assert.equal(existe(dir), true, "el rollback borró una carpeta con otro inodo");
});

/** Registra los descriptores que abre y cierra applyOps sobre `dir`. */
function espiaDescriptores(dir) {
  const abiertos = [], cerrados = [];
  const restauraOpen = parchea("openSync", (orig) => (/** @type {any} */ p, /** @type {any[]} */ ...r) => {
    const fd = orig(p, ...r);
    if (String(p) === dir) abiertos.push(fd);
    return fd;
  });
  const restauraClose = parchea("closeSync", (orig) => (/** @type {any} */ fd) => { cerrados.push(fd); return orig(fd); });
  return { abiertos, cerrados, restaura: () => { restauraOpen(); restauraClose(); } };
}

test("E9-2: applyOps mantiene abierta la carpeta que creó mientras dura la operación (un inodo abierto no se reutiliza) y la cierra al fallar", () => {
  const cwd = tmp("toolkit-e9-");
  const dir = join(cwd, ".claude");
  const esp = espiaDescriptores(dir);
  let abiertosAlFallar = -1, cerradosAlFallar = -1;
  const restauraWrite = conFalloEnA(cwd, () => { abiertosAlFallar = esp.abiertos.length; cerradosAlFallar = esp.cerrados.filter((fd) => esp.abiertos.includes(fd)).length; });
  try { applyOps(cwd, OPS, { stamp: "t" }); } catch { /* esperado */ } finally { restauraWrite(); esp.restaura(); }
  assert.equal(abiertosAlFallar, 1, "no mantuvo abierta la carpeta creada hasta el fallo");
  assert.equal(cerradosAlFallar, 0, "cerró la carpeta antes de terminar el rollback");
  assert.deepEqual(esp.cerrados.filter((fd) => esp.abiertos.includes(fd)), esp.abiertos, "no cerró lo que abrió tras el fallo");
  assert.equal(existe(dir), false, "el rollback normal debe quitar la carpeta vacía que creó");
});

test("E9-3: si applyOps termina bien tampoco deja abierta la carpeta que creó", () => {
  const cwd = tmp("toolkit-e9-");
  const dir = join(cwd, ".claude");
  const esp = espiaDescriptores(dir);
  try { applyOps(cwd, OPS, { stamp: "t" }); } finally { esp.restaura(); }
  assert.equal(esp.abiertos.length, 1, "debía haber sostenido la carpeta creada");
  assert.deepEqual(esp.cerrados.filter((fd) => esp.abiertos.includes(fd)), esp.abiertos, "se quedó un descriptor abierto tras terminar bien");
  assert.equal(existe(dir), true);
});

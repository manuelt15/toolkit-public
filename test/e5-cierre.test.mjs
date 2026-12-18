// TP-1218-E5: cierre de los puntos que dejó abiertos la tercera pasada de las puertas.
// Ficheros temporales reales; sin red y sin instalador de verdad (los runners son falsos).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdirSync, writeFileSync, readFileSync, symlinkSync, lstatSync, chmodSync, readlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { writeAtomicExclusive, updateExternalPending } from "../src/project.mjs";
import { externalSteps } from "../src/external.mjs";
import { installExternals } from "../src/external-cli.mjs";
import { tmp } from "./external-fixtures.mjs";
import { proyecto, agregar, runnerPara, NOW } from "./e4-ayudas.mjs";

const parchea = (nombre, fn) => {
  const f = /** @type {any} */ (fs);
  const orig = f[nombre];
  f[nombre] = fn(orig);
  syncBuiltinESMExports();
  return () => { f[nombre] = orig; syncBuiltinESMExports(); };
};

test("E5-1: writeAtomicExclusive conserva el modo del fichero regular que sustituye", () => {
  const cwd = tmp("toolkit-e5-");
  const dest = join(cwd, "AGENTS.md");
  writeFileSync(dest, "viejo");
  chmodSync(dest, 0o640);
  writeAtomicExclusive(dest, "nuevo");
  assert.equal(readFileSync(dest, "utf8"), "nuevo");
  assert.equal(lstatSync(dest).mode & 0o777, 0o640);
});

test("E5-1: writeAtomicExclusive crea un fichero nuevo con 0600 y escribe el temporal ya en 0600", () => {
  const cwd = tmp("toolkit-e5-");
  const antes = process.umask(0o022);
  const modos = [];
  const restaura = parchea("writeFileSync", (orig) => (/** @type {any} */ d, /** @type {any} */ datos, /** @type {any[]} */ ...r) => {
    if (typeof d === "number") modos.push(fs.fstatSync(d).mode & 0o777);
    return orig(d, datos, ...r);
  });
  try {
    writeAtomicExclusive(join(cwd, "nuevo.txt"), "dato sensible");
  } finally { restaura(); process.umask(antes); }
  assert.equal(lstatSync(join(cwd, "nuevo.txt")).mode & 0o777, 0o600);
  assert.deepEqual(modos, [0o600], "el temporal se escribió con otro modo");
});

test("E5-1: writeAtomicExclusive rechaza un destino que es un enlace simbólico y no sustituye el enlace", () => {
  const cwd = tmp("toolkit-e5-");
  const real = join(cwd, "real.md");
  writeFileSync(real, "original");
  const enlace = join(cwd, "pending.md");
  symlinkSync("real.md", enlace);
  assert.throws(() => writeAtomicExclusive(enlace, "nuevo"), /enlace/);
  assert.equal(lstatSync(enlace).isSymbolicLink(), true, "sustituyó el enlace");
  assert.equal(readlinkSync(enlace), "real.md");
  assert.equal(readFileSync(real, "utf8"), "original");
});

test("E5-1: updateExternalPending rechaza memory/pending.md enlazado dentro del proyecto", () => {
  const cwd = tmp("toolkit-e5-");
  mkdirSync(join(cwd, "memory"));
  writeFileSync(join(cwd, "memory", "real.md"), "# Pendientes\n\n## ⏳ Abierto\n- Instalar la skill `tdd`: x\n");
  symlinkSync("real.md", join(cwd, "memory", "pending.md"));
  assert.throws(() => updateExternalPending(cwd, { drop: ["tdd"] }), /enlace/);
  assert.equal(lstatSync(join(cwd, "memory", "pending.md")).isSymbolicLink(), true);
  assert.match(readFileSync(join(cwd, "memory", "real.md"), "utf8"), /skill `tdd`/);
});

test("E5-1: al restaurar el inventario se conservan los bytes exactos y el modo de cada fichero", () => {
  const { cat, cwd, home } = proyecto();
  const agents = join(cwd, "AGENTS.md");
  const originales = Buffer.concat([readFileSync(agents), Buffer.from([0xff, 0x0a])]);
  writeFileSync(agents, originales);
  chmodSync(agents, 0o640);
  const steps = externalSteps(cat, [{ id: "tdd" }], ["claude-code", "codex", "hermes-agent"]);
  const out = installExternals({
    steps, catalog: cat, cwd, home, consent: "proyecto", runner: runnerPara(cat), log: () => {}, now: NOW,
    refreshAgents: () => { writeFileSync(agents, "pisado"); chmodSync(agents, 0o600); throw new Error("fallo simulado"); },
  });
  assert.equal(out.results[0].status, "failed", JSON.stringify(out.results[0]));
  assert.deepEqual(readFileSync(agents), originales, "AGENTS.md no volvió byte a byte");
  assert.equal(lstatSync(agents).mode & 0o777, 0o640);
});

test("E5-1: un fallo al confirmar restaura también el lock con su modo original", () => {
  const { cat, cwd, home } = proyecto();
  const lock = join(cwd, "toolkit.lock.json");
  chmodSync(lock, 0o640);
  const lockAntes = readFileSync(lock);
  const restaura = parchea("writeFileSync", (orig) => (/** @type {any} */ destino, /** @type {any} */ datos, /** @type {any[]} */ ...r) => {
    const texto = typeof datos === "string" ? datos : Buffer.isBuffer(datos) ? datos.toString("utf8") : "";
    if (texto.includes("<!-- toolkit:public")) throw Object.assign(new Error("EIO: fallo simulado"), { code: "EIO" });
    return orig(destino, datos, ...r);
  });
  let out;
  try { out = agregar(cwd, home, cat, "tdd", { consent: "proyecto", runner: runnerPara(cat), log: () => {} }); } finally { restaura(); }
  assert.equal(out.results[0].status, "failed", JSON.stringify(out.results[0]));
  assert.deepEqual(readFileSync(lock), lockAntes);
  assert.equal(lstatSync(lock).mode & 0o777, 0o640);
});

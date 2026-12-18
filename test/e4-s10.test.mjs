// TP-1218-E4 S10: los nombres de reserva se validan y todo lo que doctor imprime sale saneado (sin controles ni invisibles),
// venga del nombre de una carpeta, del lock del repo o del diario.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { doctor } from "../src/maintain.mjs";
import { findIncompleteTransactions } from "../src/external-activate.mjs";
import { tmp } from "./external-fixtures.mjs";
import { proyecto, mantener, tocarLock, lockDe, leer } from "./e4-ayudas.mjs";

const ESC = String.fromCharCode(27);
const HOSTIL = `x${ESC}[31mROJO${ESC}[0m\u202Efdp\u200B\u0007`;
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/u;
const lineasSucias = (r) => ["errors", "warnings", "fixed", "ok"].flatMap((k) => r[k].filter((l) => INVISIBLE.test(l.replace(/[\n\t]/g, ""))).map((l) => `${k}: ${JSON.stringify(l)}`));

test("S10: una reserva con un nombre no canónico (controles, bidi) no se lee, no da id ni ruta con caracteres de control y se marca", () => {
  const base = tmp("toolkit-e4-base-");
  const reserva = join(base, ".agents/.tk-tx", `${HOSTIL}.lock`);
  mkdirSync(reserva, { recursive: true });
  writeFileSync(join(reserva, "journal.json"), JSON.stringify({ phase: "no debe leerse", backup: ".agents/.tk-backup/x" }));
  const t = findIncompleteTransactions(base);
  assert.equal(t.length, 1);
  assert.equal(INVISIBLE.test(`${t[0].id}${t[0].lock}${t[0].problem ?? ""}`), false, JSON.stringify(t[0]));
  assert.match(t[0].problem ?? "", /nombre no canónico/);
  assert.equal(t[0].journal, null, "no se lee el diario de una reserva con nombre no canónico");
  assert.equal(t[0].backup, null);
});

test("S10: una reserva con nombre canónico sigue leyéndose igual", () => {
  const base = tmp("toolkit-e4-base-");
  mkdirSync(join(base, ".agents/.tk-tx/tdd.lock"), { recursive: true });
  writeFileSync(join(base, ".agents/.tk-tx/tdd.lock/journal.json"), JSON.stringify({ phase: "swapping", backup: ".agents/.tk-backup/tdd-1" }));
  const [t] = findIncompleteTransactions(base);
  assert.deepEqual([t.id, t.lock, t.journal.phase, t.backup, t.problem], ["tdd", ".agents/.tk-tx/tdd.lock", "swapping", ".agents/.tk-backup/tdd-1", undefined]);
});

test("S10: doctor con una reserva de nombre no canónico: ninguna línea del diagnóstico lleva controles ni invisibles", () => {
  const { cat, cwd, home } = proyecto();
  mkdirSync(join(cwd, ".agents/.tk-tx", `${HOSTIL}.lock`), { recursive: true });
  const r = doctor(cwd, mantener(cat, home));
  assert.ok(r.errors.some((e) => /Activación interrumpida/.test(e) && /nombre no canónico/.test(e)), r.errors.join("\n"));
  assert.deepEqual(lineasSucias(r), []);
});

test("S10: doctor con un lock del repo lleno de caracteres de control (perfil, ámbito, versión, huella, id): ninguna línea sale sucia", () => {
  const { cat, cwd, home } = proyecto();
  const lock = lockDe(cwd);
  lock.perfil = HOSTIL;
  lock.skills.push({ id: `tdd${HOSTIL}`, scope: HOSTIL, origen: "externa", estado: "instalada", hash: HOSTIL });
  writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify(lock, null, 2));
  tocarLock(cwd, "cierre", { version: HOSTIL });
  const r = doctor(cwd, mantener(cat, home));
  assert.ok(r.warnings.some((w) => /perfil/.test(w)) && r.errors.some((e) => /no está en el catálogo/.test(e)), `${r.warnings.join("\n")}\n${r.errors.join("\n")}`);
  assert.deepEqual(lineasSucias(r), []);
});

test("S10: doctor con un lock que no es JSON válido no repite en el error trozos de lo que había dentro con controles", () => {
  const { cat, cwd, home } = proyecto();
  writeFileSync(join(cwd, "toolkit.lock.json"), `{ "x": ${HOSTIL} `);
  const r = doctor(cwd, mantener(cat, home));
  assert.ok(r.errors.length >= 1);
  assert.deepEqual(lineasSucias(r), []);
  assert.ok(leer(join(cwd, "toolkit.lock.json")).includes(HOSTIL), "el fichero no se toca");
});

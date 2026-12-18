// TP-1218-E1: cierre de los hallazgos de las puertas sobre 83216d8 (instalación de externas, doctor, remove, wizard).
// Todo con ficheros temporales reales; sin red y sin lanzar ningún instalador (los runners son falsos).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync, writeFileSync, readFileSync, existsSync, lstatSync, readlinkSync, readdirSync, symlinkSync, statSync,
} from "node:fs";
import { join } from "node:path";
import { activateExternal, findIncompleteTransactions } from "../src/external-activate.mjs";
import { tmp, entradaAprobada, escribirArbol, skillFiles } from "./external-fixtures.mjs";

const AGENTES = ["claude-code", "codex", "hermes-agent"];
const NOW = () => new Date("2026-12-18T12:00:00.000Z");

/** Un proyecto, un HOME y una skill ya "preparada" (verificada) en una carpeta aparte. */
function montar(o = {}) {
  const entry = entradaAprobada({ scope: "proyecto", ...o.entry });
  const staged = escribirArbol(tmp("toolkit-e1-staged-"), skillFiles(entry.id));
  return { entry, staged, cwd: tmp("toolkit-e1-cwd-"), home: tmp("toolkit-e1-home-") };
}
const act = (m, o = {}) => activateExternal({ entry: m.entry, stagedDir: m.staged, cwd: m.cwd, home: m.home, agents: AGENTES, now: NOW, ...o });
// Instantánea de un árbol (ruta -> contenido o destino del enlace), para ver que NO cambia nada
function foto(dir, rel = "") {
  const out = {};
  for (const n of readdirSync(join(dir, rel)).sort()) {
    const r = rel ? `${rel}/${n}` : n, st = lstatSync(join(dir, r));
    if (st.isSymbolicLink()) out[r] = `->${readlinkSync(join(dir, r))}`;
    else if (st.isDirectory()) { out[r] = "dir"; Object.assign(out, foto(dir, r)); } else out[r] = readFileSync(join(dir, r), "utf8");
  }
  return out;
}

// ── S1: diario y copia de trabajo no se crean en rutas que el repo pueda traer ya hechas ──────────────────

test("S1: un diario que el repo trae como enlace no se sigue: el fichero de fuera ni se trunca ni se escribe", () => {
  const m = montar();
  const fuera = tmp("toolkit-e1-fuera-");
  writeFileSync(join(fuera, "victima.txt"), "no tocar\n");
  mkdirSync(join(m.cwd, ".agents/.tk-tx"), { recursive: true });
  symlinkSync(join(fuera, "victima.txt"), join(m.cwd, ".agents/.tk-tx/tdd.journal.json"));
  const antes = foto(m.cwd);
  const r = act(m);
  assert.equal(readFileSync(join(fuera, "victima.txt"), "utf8"), "no tocar\n", "el fichero de fuera queda intacto");
  assert.equal(r.status, "conflict", r.reason);
  assert.match(r.reason, /tdd\.journal\.json/);
  assert.deepEqual(foto(m.cwd), antes, "el árbol del proyecto queda como estaba");
  assert.ok(!existsSync(join(m.cwd, ".agents/skills/tdd")));
});

test("S1: una copia `<id>.new` que el repo trae como enlace a una carpeta de fuera no se usa ni se borra", () => {
  const m = montar();
  const fuera = tmp("toolkit-e1-fuera-");
  writeFileSync(join(fuera, "mio.txt"), "de otro\n");
  mkdirSync(join(m.cwd, ".agents/.tk-tx"), { recursive: true });
  symlinkSync(fuera, join(m.cwd, ".agents/.tk-tx/tdd.new"));
  const antes = foto(m.cwd);
  const r = act(m);
  assert.equal(r.status, "conflict", r.reason);
  assert.match(r.reason, /tdd\.new/);
  assert.equal(readFileSync(join(fuera, "mio.txt"), "utf8"), "de otro\n");
  assert.deepEqual(readdirSync(fuera), ["mio.txt"], "no se escribió nada fuera");
  assert.equal(readlinkSync(join(m.cwd, ".agents/.tk-tx/tdd.new")), fuera, "el enlace ajeno sigue ahí: tk no borra lo que no creó");
  assert.deepEqual(foto(m.cwd), antes);
});

test("S1: un residuo ajeno regular (un fichero o una carpeta que tk no creó) también se rechaza sin tocarlo", () => {
  /** @type {Array<[string, (p: string) => void]>} */
  const casos = [["tdd.journal.json", (p) => writeFileSync(p, "ajeno\n")], ["tdd.new", (p) => { mkdirSync(p); }]];
  for (const [nombre, crear] of casos) {
    const m = montar();
    mkdirSync(join(m.cwd, ".agents/.tk-tx"), { recursive: true });
    crear(join(m.cwd, ".agents/.tk-tx", nombre));
    const antes = foto(m.cwd);
    const r = act(m);
    assert.equal(r.status, "conflict", `${nombre}: ${r.reason}`);
    assert.deepEqual(foto(m.cwd), antes, nombre);
  }
});

test("S1: el diario y la copia de trabajo viven dentro de un directorio privado y exclusivo de la transacción", () => {
  const m = montar();
  const r = act(m);
  assert.equal(r.status, "verified", r.reason);
  assert.deepEqual(readdirSync(join(m.cwd, ".agents/.tk-tx")), ["tdd.lock"], "nada suelto al lado de la reserva");
  const lock = join(m.cwd, ".agents/.tk-tx/tdd.lock");
  assert.equal(statSync(lock).mode & 0o777, 0o700);
  assert.ok(lstatSync(join(lock, "journal.json")).isFile());
  assert.equal(JSON.parse(readFileSync(join(lock, "journal.json"), "utf8")).id, "tdd");
  assert.equal(findIncompleteTransactions(m.cwd)[0].journal.id, "tdd", "doctor lee el diario de ahí");
  r.commit();
  assert.ok(!existsSync(join(m.cwd, ".agents/.tk-tx")));
});

test("S1: findIncompleteTransactions no lee un diario a través de una reserva que es un enlace, ni inventa una copia anterior", () => {
  const cwd = tmp("toolkit-e1-cwd-");
  const fuera = tmp("toolkit-e1-fuera-");
  writeFileSync(join(fuera, "journal.json"), JSON.stringify({ id: "x", phase: "filtrado", backup: "../../etc/passwd" }));
  mkdirSync(join(cwd, ".agents/.tk-tx"), { recursive: true });
  symlinkSync(fuera, join(cwd, ".agents/.tk-tx/x.lock"));
  const [t] = findIncompleteTransactions(cwd);
  assert.equal(t.id, "x");
  assert.equal(t.journal, null, "el contenido de fuera no se lee");
  assert.equal(t.backup, null);
});

test("S1: una copia anterior anotada en un diario con una ruta que no es de .tk-backup no se muestra", () => {
  const cwd = tmp("toolkit-e1-cwd-");
  mkdirSync(join(cwd, ".agents/.tk-tx/x.lock"), { recursive: true });
  writeFileSync(join(cwd, ".agents/.tk-tx/x.lock/journal.json"), JSON.stringify({ id: "x", phase: "swapping", backup: "../../../etc/passwd" }));
  assert.equal(findIncompleteTransactions(cwd)[0].backup, null);
  writeFileSync(join(cwd, ".agents/.tk-tx/x.lock/journal.json"), JSON.stringify({ id: "x", phase: "swapping", backup: ".agents/.tk-backup/x-2026" }));
  assert.equal(findIncompleteTransactions(cwd)[0].backup, ".agents/.tk-backup/x-2026");
});

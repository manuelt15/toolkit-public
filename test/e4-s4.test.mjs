// TP-1218-E4 S4: el inventario (AGENTS.md, toolkit.lock.json y memory/pending.md) se escribe de forma atómica y su
// restauración se comprueba: si una restauración falla, se dice qué fichero quedó incoherente y se conserva el diario.
// Todo con ficheros temporales reales; sin red y sin ningún instalador (el runner es falso).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { readFileSync, readdirSync, existsSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { configFromFlags, execute } from "../src/new.mjs";
import { addSkill, refreshAgentsPublic, doctor } from "../src/maintain.mjs";
import { updateExternalPending } from "../src/project.mjs";
import { findIncompleteTransactions } from "../src/external-activate.mjs";
import { detectGlobalSkills } from "../src/detect.mjs";
import { tmp, entradaAprobada, fakeRunner } from "./external-fixtures.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAINT = { root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk" };
const NOW = () => new Date("2026-12-18T12:00:00.000Z");
const quiet = () => {};
const AGENTES = ["claude-code", "codex", "hermes-agent"];
const real = JSON.parse(readFileSync(join(ROOT, "catalogo/catalog.json"), "utf8"));
for (const s of Object.values(real.skills)) if (s.modo === "automatica") { delete s.revision; delete s.integridad; }

function catalogoConTdd() {
  const c = structuredClone(real);
  const r = real.skills.tdd;
  c.skills.tdd = { ...r, ...entradaAprobada({ id: "tdd", repo: r.repo, ruta: r.ruta, scope: r.scope, nivel: r.nivel }) };
  return c;
}
/** Proyecto montado con tdd pendiente. */
function proyectoPendiente() {
  const cat = catalogoConTdd();
  const cwd = tmp("toolkit-e4-cwd-"), home = tmp("toolkit-e4-home-");
  const config = configFromFlags(cat, { preset: "landing", modules: ["testing"], options: {}, skills: ["tdd"], alsoInProject: [], description: "Web de prueba", design: { kind: "reference" } }, { agents: AGENTES, globalSkills: {} }, { chosen: null });
  execute(config, cat, { cwd, ...MAINT, dryRun: false, log: quiet, now: NOW, home });
  return { cat, cwd, home };
}
const agregar = (cwd, home, cat, o = {}) => addSkill(cwd, "tdd", { catalog: cat, ...MAINT, globalSkills: {}, home, log: quiet, now: NOW, consent: "proyecto", runner: fakeRunner(cat.skills.tdd), ...o });
const leer = (p) => readFileSync(p, "utf8");
const restosTmp = (dir) => readdirSync(dir).filter((f) => f.includes(".tmp-"));

/** Hace que la escritura de un texto con `marca` se quede a medias: escribe la mitad y falla (como un disco lleno). */
function escrituraParcial(marca, veces = 1) {
  const f = /** @type {any} */ (fs);
  const orig = f.writeFileSync;
  let fallos = 0;
  f.writeFileSync = (/** @type {any} */ destino, /** @type {any} */ datos, /** @type {any[]} */ ...r) => {
    const texto = typeof datos === "string" ? datos : Buffer.isBuffer(datos) ? datos.toString("utf8") : "";
    if (fallos < veces && texto.includes(marca)) { fallos++; orig(destino, texto.slice(0, Math.floor(texto.length / 2)), ...r); throw Object.assign(new Error("EIO: disco lleno simulado"), { code: "EIO" }); }
    return orig(destino, datos, ...r);
  };
  syncBuiltinESMExports();
  return () => { f.writeFileSync = orig; syncBuiltinESMExports(); };
}

test("S4: una escritura parcial de AGENTS.md deja el fichero como estaba y ningún temporal", () => {
  const { cat, cwd } = proyectoPendiente();
  const antes = leer(join(cwd, "AGENTS.md"));
  const lock = JSON.parse(leer(join(cwd, "toolkit.lock.json")));
  lock.skills = lock.skills.filter((s) => s.id !== "tdd"); // distinto del bloque actual: obliga a reescribir
  const fin = escrituraParcial("<!-- toolkit:public");
  try { assert.throws(() => refreshAgentsPublic(cwd, lock, cat, "0.0.0-test"), /EIO/); } finally { fin(); }
  assert.equal(leer(join(cwd, "AGENTS.md")), antes, "AGENTS.md quedó a medias");
  assert.deepEqual(restosTmp(cwd), []);
});

test("S4: una escritura parcial de memory/pending.md deja el fichero como estaba y ningún temporal", () => {
  const { cwd } = proyectoPendiente();
  const antes = leer(join(cwd, "memory/pending.md"));
  assert.match(antes, /skill `tdd`/);
  const fin = escrituraParcial("## ⏳ Abierto");
  try { assert.throws(() => updateExternalPending(cwd, { drop: ["tdd"] }), /EIO/); } finally { fin(); }
  assert.equal(leer(join(cwd, "memory/pending.md")), antes, "pending.md quedó a medias");
  assert.deepEqual(restosTmp(join(cwd, "memory")), []);
});

test("S4: si AGENTS.md se queda a medias al confirmar, la skill se revierte: AGENTS.md y el lock como estaban, y tdd sigue pendiente en pending.md", () => {
  const { cat, cwd, home } = proyectoPendiente();
  const antes = ["AGENTS.md", "toolkit.lock.json"].map((r) => [r, leer(join(cwd, r))]);
  const fin = escrituraParcial("<!-- toolkit:public");
  let out;
  try { out = agregar(cwd, home, cat); } finally { fin(); }
  assert.equal(out.results[0].status, "failed", JSON.stringify(out.results[0]));
  for (const [r, t] of antes) assert.equal(leer(join(cwd, r)), t, `${r} no quedó como estaba`);
  assert.match(leer(join(cwd, "memory/pending.md")), /- (Instalar|Reintentar) la skill `tdd`: /, "sigue apuntada como pendiente");
  assert.ok(!existsSync(join(cwd, ".agents/skills/tdd")), "la copia activada se retiró");
  assert.ok(!existsSync(join(cwd, ".agents/.tk-tx")), "sin reservas ni diarios cuando todo se restauró");
  assert.deepEqual(restosTmp(cwd).concat(restosTmp(join(cwd, "memory"))), []);
});

test("S4: si una restauración falla se dice qué fichero quedó incoherente, no se silencia y se conserva el diario", () => {
  const { cat, cwd, home } = proyectoPendiente();
  const f = /** @type {any} */ (fs);
  const origRename = f.renameSync;
  let renombrados = 0;
  const fin = escrituraParcial("<!-- toolkit:public");
  // el 1.º rename sobre el lock es el de la propia confirmación; el 2.º es la restauración, y falla
  f.renameSync = (/** @type {any} */ a, /** @type {any} */ b) => {
    if (String(b).endsWith("toolkit.lock.json") && ++renombrados === 2) throw Object.assign(new Error("EROFS: solo lectura simulado"), { code: "EROFS" });
    return origRename(a, b);
  };
  syncBuiltinESMExports();
  let out;
  try { out = agregar(cwd, home, cat); } finally { f.renameSync = origRename; fin(); }
  const r = out.results[0];
  assert.equal(r.status, "failed");
  assert.match(r.reason, /toolkit\.lock\.json/, r.reason);
  assert.match(r.reason, /incoherente/);
  assert.ok(!/memory\/pending\.md|AGENTS\.md/.test(r.reason.split("incoherente")[1] ?? ""), `solo debe nombrar lo que no se restauró: ${r.reason}`);
  const t = findIncompleteTransactions(cwd);
  assert.equal(t.length, 1, "el diario se conserva");
  assert.match(String(t[0].journal?.phase), /inventario incoherente: toolkit\.lock\.json/);
  assert.ok(existsSync(join(cwd, ".agents/skills/tdd")), "la skill no se toca: queda como evidencia");
  const d = doctor(cwd, { catalog: cat, ...MAINT, home, globalSkills: detectGlobalSkills(home) });
  assert.ok(d.errors.some((e) => /Activación interrumpida de tdd/.test(e) && /inventario incoherente/.test(e)), d.errors.join("\n"));
});

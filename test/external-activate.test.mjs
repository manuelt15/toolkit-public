// TP-1218-2A-A: activación transaccional. Todo con ficheros temporales reales; los fallos de
// escritura se provocan inyectando las operaciones de fichero (`fsops`), nunca con permisos.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync, writeFileSync, readFileSync, existsSync, lstatSync, readlinkSync, readdirSync, symlinkSync, statSync,
  renameSync, rmSync, realpathSync,
} from "node:fs";
import { join } from "node:path";
import { activateExternal, inspectDestination, findIncompleteTransactions } from "../src/external-activate.mjs";
import { hashExternalDirV1 } from "../src/external-integrity.mjs";
import { tmp, entradaAprobada, escribirArbol, skillFiles } from "./external-fixtures.mjs";

const AGENTES = ["claude-code", "codex", "hermes-agent"];
const NOW = () => new Date("2026-12-18T12:00:00.000Z");

/** Un proyecto, un HOME y una skill ya "preparada" (verificada) en una carpeta aparte. */
function montar(o = {}) {
  const entry = entradaAprobada({ scope: "proyecto", ...o.entry });
  const staged = escribirArbol(tmp("toolkit-ext-staged-"), o.stagedFiles ?? (o.entry?.files ?? skillFiles(entry.id)));
  return { entry, staged, cwd: tmp("toolkit-ext-cwd-"), home: tmp("toolkit-ext-home-") };
}
const act = (m, o = {}) => activateExternal({ entry: m.entry, stagedDir: m.staged, cwd: m.cwd, home: m.home, agents: AGENTES, now: NOW, ...o });
const leer = (dir) => hashExternalDirV1(dir);
const enlace = (p) => { try { return lstatSync(p).isSymbolicLink() ? readlinkSync(p) : null; } catch { return undefined; } };
const arbolTx = (base) => { try { return readdirSync(join(base, ".agents/.tk-tx")); } catch { return []; } };
// Instantánea de todo un árbol (ruta -> contenido o destino del enlace), para ver que NO cambia nada
function foto(dir, rel = "") {
  const out = {};
  for (const n of readdirSync(join(dir, rel)).sort()) {
    const r = rel ? `${rel}/${n}` : n, st = lstatSync(join(dir, r));
    if (st.isSymbolicLink()) out[r] = `->${readlinkSync(join(dir, r))}`;
    else if (st.isDirectory()) { out[r] = "dir"; Object.assign(out, foto(dir, r)); } else out[r] = readFileSync(join(dir, r), "utf8");
  }
  return out;
}

// ── instalación nueva ────────────────────────────────────────────────────────

test("proyecto: copia verificada en .agents/skills/<id>, con enlaces de Claude y Hermes, y sin tocar el origen", () => {
  const m = montar();
  mkdirSync(join(m.cwd, ".claude"), { recursive: true });
  const antes = foto(m.staged);
  const r = act(m);
  assert.equal(r.status, "verified", r.reason);
  assert.equal(r.id, "tdd");
  assert.equal(r.scope, "proyecto");
  assert.equal(r.revision, m.entry.revision);
  assert.equal(r.hash, m.entry.integridad);
  assert.equal(r.installedAt, "2026-12-18T12:00:00.000Z");
  assert.equal(r.dest, ".agents/skills/tdd");
  assert.equal(leer(join(m.cwd, ".agents/skills/tdd")), m.entry.integridad);
  assert.equal(statSync(join(m.cwd, ".agents/skills/tdd/scripts/ayuda.sh")).mode & 0o111, 0o111, "conserva el bit de ejecutable");
  assert.equal(statSync(join(m.cwd, ".agents/skills/tdd/SKILL.md")).mode & 0o111, 0);
  assert.equal(enlace(join(m.cwd, ".claude/skills")), "../.agents/skills");
  assert.equal(enlace(join(m.cwd, ".hermes/skills/tdd")), "../../.agents/skills/tdd");
  assert.deepEqual(r.links.sort(), [".claude/skills", ".hermes/skills/tdd"]);
  assert.deepEqual(foto(m.staged), antes, "el origen preparado no se mueve ni se toca");
  r.commit();
  assert.deepEqual(arbolTx(m.cwd), [], "tras confirmar no queda reserva ni diario");
  assert.ok(!existsSync(join(m.cwd, ".agents/.tk-tx")), "y la carpeta de transacciones vacía se retira");
  assert.ok(!existsSync(join(m.cwd, "skills-lock.json")), "no se copia el lock del instalador");
  assert.ok(!existsSync(join(m.home, ".agents")), "el HOME no se toca en un proyecto");
  assert.ok(!JSON.stringify(Object.fromEntries(Object.entries(r).filter(([, v]) => typeof v !== "function"))).includes(m.cwd), "el resultado no lleva rutas absolutas");
});

test("proyecto: solo se enlaza para los agentes autorizados", () => {
  const m = montar();
  const r = act(m, { agents: ["codex"] });
  assert.equal(r.status, "verified");
  assert.equal(enlace(join(m.cwd, ".claude/skills")), undefined);
  assert.equal(enlace(join(m.cwd, ".hermes/skills/tdd")), undefined);
  assert.deepEqual(r.links, []);
  r.commit();
});

test("proyecto: un .claude/skills existente que no es el enlace esperado no se pisa y se avisa; un enlace correcto se avisa de que Claude lo verá", () => {
  const m = montar();
  mkdirSync(join(m.cwd, ".claude/skills"), { recursive: true });
  writeFileSync(join(m.cwd, ".claude/skills/otra.md"), "ajena");
  const r = act(m);
  assert.equal(r.status, "verified");
  assert.deepEqual(readdirSync(join(m.cwd, ".claude/skills")), ["otra.md"]);
  assert.match(r.notes.join("\n"), /\.claude\/skills.*no se toca/);
  r.commit();
  const n = montar();
  mkdirSync(join(n.cwd, ".claude"), { recursive: true });
  symlinkSync("../.agents/skills", join(n.cwd, ".claude/skills"));
  const rn = act(n);
  assert.match(rn.notes.join("\n"), /Claude.*también.*ver/s);
  assert.deepEqual(rn.links, [".hermes/skills/tdd"]);
  rn.commit();
});

test("global: copia canónica en ~/.agents/skills/<id> y enlaces relativos solo en ~/.claude y ~/.hermes autorizados", () => {
  const m = montar({ entry: { scope: "global", id: "humanizer", repo: "blader/humanizer", ruta: "SKILL.md" } });
  const r = act(m);
  assert.equal(r.status, "verified", r.reason);
  assert.equal(r.scope, "global");
  assert.equal(leer(join(m.home, ".agents/skills/humanizer")), m.entry.integridad);
  assert.equal(enlace(join(m.home, ".claude/skills/humanizer")), "../../.agents/skills/humanizer");
  assert.equal(enlace(join(m.home, ".hermes/skills/humanizer")), "../../.agents/skills/humanizer");
  assert.equal(realpathSync(join(m.home, ".claude/skills/humanizer")), realpathSync(join(m.home, ".agents/skills/humanizer")));
  assert.ok(!existsSync(join(m.home, ".codex")), "no se escribe en ~/.codex/skills");
  assert.ok(!existsSync(join(m.home, ".agents/.skill-lock.json")), "no se toca el lock de la otra herramienta");
  assert.deepEqual(readdirSync(m.cwd), [], "un global no escribe en el proyecto");
  r.commit();
  const solo = montar({ entry: { scope: "global", id: "grill-me", repo: "mattpocock/skills" } });
  const rs = act(solo, { agents: ["codex", "hermes-agent"] });
  assert.equal(enlace(join(solo.home, ".claude/skills/grill-me")), undefined);
  assert.equal(enlace(join(solo.home, ".hermes/skills/grill-me")), "../../.agents/skills/grill-me");
  rs.commit();
});

test("global: si ~/.claude/skills ya es un enlace a ~/.agents/skills no se crea ningún enlace más", () => {
  const m = montar({ entry: { scope: "global", id: "grill-me" } });
  mkdirSync(join(m.home, ".agents/skills"), { recursive: true });
  mkdirSync(join(m.home, ".claude"), { recursive: true });
  symlinkSync("../.agents/skills", join(m.home, ".claude/skills"));
  const r = act(m);
  assert.equal(r.status, "verified", r.reason);
  assert.ok(!r.links.some((l) => l.startsWith(".claude")), r.links.join());
  assert.equal(readdirSync(join(m.home, ".claude/skills")).join(), "grill-me");
  r.commit();
});

// ── reutilización y conflictos: nunca se sobrescribe ─────────────────────────

test("contenido idéntico al aprobado: se reutiliza sin escribir nada (proyecto y global)", () => {
  for (const scope of ["proyecto", "global"]) {
    const m = montar({ entry: { scope, id: "grill-me" } });
    const base = scope === "global" ? m.home : m.cwd;
    escribirArbol(join(base, ".agents/skills/grill-me"), skillFiles("grill-me"));
    const antes = foto(base);
    const r = act(m);
    assert.equal(r.status, "reused", `${scope}: ${r.reason}`);
    assert.equal(r.revision, null, "no se atribuye una procedencia Git que no está demostrada");
    assert.equal(r.hash, m.entry.integridad);
    assert.deepEqual(foto(base), antes, `${scope}: no se escribe nada`);
    assert.ok(!existsSync(join(base, ".agents/.tk-tx")));
  }
});

test("global con contenido distinto: conflicto, también con reinstall; la copia queda como estaba", () => {
  const m = montar({ entry: { scope: "global", id: "grill-me" } });
  escribirArbol(join(m.home, ".agents/skills/grill-me"), [["SKILL.md", "otra versión\n"]]);
  const antes = foto(m.home);
  for (const reinstall of [false, true]) {
    const r = act(m, { reinstall });
    assert.equal(r.status, "conflict", r.reason);
    assert.match(r.reason, /global/);
    assert.deepEqual(foto(m.home), antes);
  }
});

test("global incompleta (sin SKILL.md) o ambigua (enlace): conflicto, sin tocar", () => {
  const a = montar({ entry: { scope: "global", id: "grill-me" } });
  mkdirSync(join(a.home, ".agents/skills/grill-me"), { recursive: true });
  writeFileSync(join(a.home, ".agents/skills/grill-me/notas.txt"), "x");
  const fa = foto(a.home);
  assert.equal(act(a).status, "conflict");
  assert.deepEqual(foto(a.home), fa);
  const b = montar({ entry: { scope: "global", id: "grill-me" } });
  escribirArbol(join(b.home, "otro/grill-me"), skillFiles("grill-me"));
  mkdirSync(join(b.home, ".agents/skills"), { recursive: true });
  symlinkSync("../../otro/grill-me", join(b.home, ".agents/skills/grill-me"));
  const fb = foto(b.home);
  const rb = act(b);
  assert.equal(rb.status, "conflict");
  assert.match(rb.reason, /enlace/);
  assert.deepEqual(foto(b.home), fb);
});

test("local distinta sin reinstall: conflicto que explica --reinstall y deja todo igual", () => {
  const m = montar();
  escribirArbol(join(m.cwd, ".agents/skills/tdd"), [["SKILL.md", "editada a mano\n"]]);
  const antes = foto(m.cwd);
  const r = act(m);
  assert.equal(r.status, "conflict");
  assert.match(r.reason, /--reinstall/);
  assert.deepEqual(foto(m.cwd), antes);
});

test("ancestros que son enlaces (.agents o .agents/skills) o enlaces rotos: conflicto y no se escribe fuera", () => {
  const fuera = tmp("toolkit-ext-fuera-");
  const a = montar();
  symlinkSync(fuera, join(a.cwd, ".agents"));
  const ra = act(a);
  assert.equal(ra.status, "conflict", ra.reason);
  assert.deepEqual(readdirSync(fuera), []);
  const b = montar();
  mkdirSync(join(b.cwd, ".agents"));
  symlinkSync(fuera, join(b.cwd, ".agents/skills"));
  assert.equal(act(b).status, "conflict");
  assert.deepEqual(readdirSync(fuera), []);
  const c = montar();
  mkdirSync(join(c.cwd, ".agents/skills"), { recursive: true });
  symlinkSync(join(fuera, "no-existe"), join(c.cwd, ".agents/skills/tdd"));
  assert.equal(act(c).status, "conflict");
  assert.deepEqual(readdirSync(fuera), []);
  const d = montar();
  mkdirSync(join(d.cwd, ".agents"));
  writeFileSync(join(d.cwd, ".agents/skills"), "soy un fichero");
  assert.equal(act(d).status, "conflict");
});

test("inspectDestination: absent, same, different y unsafe", () => {
  const m = montar();
  assert.equal(inspectDestination({ entry: m.entry, cwd: m.cwd, home: m.home }).state, "absent");
  escribirArbol(join(m.cwd, ".agents/skills/tdd"), skillFiles("tdd"));
  assert.equal(inspectDestination({ entry: m.entry, cwd: m.cwd, home: m.home }).state, "same");
  writeFileSync(join(m.cwd, ".agents/skills/tdd/SKILL.md"), "cambiado");
  assert.equal(inspectDestination({ entry: m.entry, cwd: m.cwd, home: m.home }).state, "different");
  rmSync(join(m.cwd, ".agents/skills/tdd"), { recursive: true });
  symlinkSync("/tmp", join(m.cwd, ".agents/skills/tdd"));
  assert.equal(inspectDestination({ entry: m.entry, cwd: m.cwd, home: m.home }).state, "unsafe");
});

// ── reinstalación autorizada: conserva la copia anterior ─────────────────────

test("reinstalación local autorizada: la copia anterior se conserva fuera de las rutas de los agentes y no se borra al confirmar", () => {
  const m = montar();
  escribirArbol(join(m.cwd, ".agents/skills/tdd"), [["SKILL.md", "versión del usuario\n"], ["mio.txt", "mío"]]);
  const r = act(m, { reinstall: true });
  assert.equal(r.status, "verified", r.reason);
  assert.equal(leer(join(m.cwd, ".agents/skills/tdd")), m.entry.integridad);
  assert.match(r.previous, /^\.agents\/\.tk-backup\/tdd-/);
  assert.ok(!r.previous.startsWith(".agents/skills"), "la copia previa no está donde leen los agentes");
  assert.equal(readFileSync(join(m.cwd, r.previous, "mio.txt"), "utf8"), "mío");
  r.commit();
  assert.equal(readFileSync(join(m.cwd, r.previous, "SKILL.md"), "utf8"), "versión del usuario\n", "confirmar no limpia las copias del usuario");
  assert.deepEqual(arbolTx(m.cwd), []);
});

test("rollback de una reinstalación: vuelve exactamente la copia anterior y no queda ni la nueva ni la reserva", () => {
  const m = montar();
  escribirArbol(join(m.cwd, ".agents/skills/tdd"), [["SKILL.md", "versión del usuario\n"], ["mio.txt", "mío"]]);
  mkdirSync(join(m.cwd, ".claude"));
  const antes = foto(m.cwd);
  const r = act(m, { reinstall: true });
  assert.equal(r.status, "verified");
  const res = r.rollback();
  assert.equal(res.restored, true, JSON.stringify(res));
  assert.deepEqual(foto(m.cwd), antes, "el árbol queda idéntico al de antes, enlaces creados incluidos");
  assert.deepEqual(r.rollback(), { restored: false, reason: "ya cerrada" }, "idempotente");
});

test("rollback de una instalación nueva: desaparece la copia, los enlaces y las carpetas que creó la transacción", () => {
  const m = montar();
  const antes = foto(m.cwd);
  const r = act(m);
  assert.equal(r.status, "verified");
  assert.equal(r.rollback().restored, true);
  assert.deepEqual(foto(m.cwd), antes);
  const g = montar({ entry: { scope: "global", id: "grill-me" } });
  const ag = foto(g.home);
  const rg = act(g);
  assert.equal(rg.rollback().restored, true);
  assert.deepEqual(foto(g.home), ag);
});

test("rollback no borra un enlace que el usuario cambió entretanto", () => {
  const m = montar();
  const r = act(m);
  const link = join(m.cwd, ".hermes/skills/tdd");
  rmSync(link);
  symlinkSync("/algun/otro/sitio", link);
  const res = r.rollback();
  assert.equal(enlace(link), "/algun/otro/sitio");
  assert.ok(res.restored);
});

test("confirmar es idempotente y después ya no se puede revertir", () => {
  const m = montar();
  const r = act(m);
  r.commit();
  r.commit();
  assert.equal(r.rollback().restored, false);
  assert.equal(leer(join(m.cwd, ".agents/skills/tdd")), m.entry.integridad);
});

// ── contenido alterado después de la primera comprobación ────────────────────

test("si el contenido preparado cambia tras la verificación, no se activa nada y no queda reserva", () => {
  const m = montar();
  writeFileSync(join(m.staged, "SKILL.md"), "alterado después de verificarlo\n");
  const antes = foto(m.cwd);
  const r = act(m);
  assert.equal(r.status, "failed");
  assert.equal(r.code, "hash-mismatch");
  assert.match(r.reason, /huella/);
  assert.deepEqual(foto(m.cwd), antes);
});

test("si el contenido preparado gana un enlace tras la verificación, se rechaza por estructura", () => {
  const m = montar();
  symlinkSync("/etc/passwd", join(m.staged, "enlace"));
  const antes = foto(m.cwd);
  const r = act(m);
  assert.equal(r.status, "failed");
  assert.equal(r.code, "structure");
  assert.deepEqual(foto(m.cwd), antes);
});

test("la copia hecha se vuelve a verificar ANTES de activarla: si algo la corrompe al copiar, ni se llega a hacer visible", () => {
  const m = montar();
  const antes = foto(m.cwd);
  const renombrados = [];
  const fsops = {
    writeFileSync: (p, data, o) => { writeFileSync(p, p.endsWith("guia.md") ? Buffer.from("corrupto") : data, o); },
    renameSync: (a, b) => { renombrados.push(b); renameSync(a, b); },
  };
  const r = act(m, { fsops });
  assert.equal(r.status, "failed");
  assert.equal(r.code, "hash-mismatch");
  assert.deepEqual(renombrados, [], "el contenido sin verificar nunca llega al destino que leen los agentes, ni un instante");
  assert.deepEqual(foto(m.cwd), antes);
});

// ── errores al escribir: se deshace solo lo de esta transacción ──────────────

test("error al activar (rename) en una instalación nueva: nada queda y se informa", () => {
  const m = montar();
  const antes = foto(m.cwd);
  const fsops = { renameSync: (a, b) => { if (b.endsWith(".agents/skills/tdd")) throw Object.assign(new Error("EIO simulado"), { code: "EIO" }); renameSync(a, b); } };
  const r = act(m, { fsops });
  assert.equal(r.status, "failed");
  assert.equal(r.code, "activation");
  assert.match(r.reason, /EIO simulado/);
  assert.deepEqual(foto(m.cwd), antes);
});

test("error al activar en una reinstalación: se restaura la copia anterior", () => {
  const m = montar();
  escribirArbol(join(m.cwd, ".agents/skills/tdd"), [["SKILL.md", "del usuario\n"]]);
  mkdirSync(join(m.cwd, ".claude"));
  const antes = foto(m.cwd);
  const fsops = { renameSync: (a, b) => { if (a.endsWith("/tdd.lock/new")) throw Object.assign(new Error("ENOSPC simulado"), { code: "ENOSPC" }); renameSync(a, b); } };
  const r = act(m, { fsops, reinstall: true });
  assert.equal(r.status, "failed");
  assert.deepEqual(foto(m.cwd), antes);
});

test("error al crear un enlace: se deshacen la copia y los enlaces ya hechos", () => {
  const m = montar();
  const antes = foto(m.cwd);
  const fsops = { symlinkSync: (t, p) => { if (p.includes(".hermes")) throw Object.assign(new Error("EPERM simulado"), { code: "EPERM" }); symlinkSync(t, p); } };
  const r = act(m, { fsops });
  assert.equal(r.status, "failed");
  assert.match(r.reason, /EPERM simulado/);
  assert.deepEqual(foto(m.cwd), antes, "tampoco queda el enlace de Claude que sí se había creado");
});

test("si el rollback no puede completarse, la reserva y el diario quedan como evidencia y doctor los encuentra", () => {
  const m = montar();
  escribirArbol(join(m.cwd, ".agents/skills/tdd"), [["SKILL.md", "del usuario\n"]]);
  const r = act(m, { reinstall: true });
  assert.equal(r.status, "verified");
  const roto = { renameSync: () => { throw Object.assign(new Error("EBUSY simulado"), { code: "EBUSY" }); } };
  const res = r.rollback(roto);
  assert.equal(res.restored, false);
  assert.match(res.reason, /EBUSY simulado/);
  const pend = findIncompleteTransactions(m.cwd);
  assert.equal(pend.length, 1);
  assert.equal(pend[0].id, "tdd");
  assert.match(pend[0].journal.phase, /rollback-failed/);
  assert.ok(existsSync(join(m.cwd, pend[0].backup)), "la copia anterior sigue localizable");
});

// ── reserva por destino e interrupciones ─────────────────────────────────────

test("dos activaciones sobre el mismo destino: la segunda se niega mientras la primera no confirma", () => {
  const m = montar();
  const a = act(m);
  assert.equal(a.status, "verified");
  const b = act(m);
  assert.equal(b.status, "conflict");
  assert.match(b.reason, /en curso|incompleta/);
  assert.equal(leer(join(m.cwd, ".agents/skills/tdd")), m.entry.integridad, "la copia de la primera sigue ahí");
  a.commit();
  assert.equal(act(m).status, "reused", "ya confirmada, la segunda ve el contenido aprobado y lo reutiliza");
});

test("una interrupción (proceso muerto sin confirmar ni revertir) se ve como transacción incompleta y no se certifica", () => {
  const m = montar();
  act(m); // el resultado se pierde: es el proceso que muere
  const pend = findIncompleteTransactions(m.cwd);
  assert.equal(pend.length, 1);
  assert.equal(pend[0].id, "tdd");
  assert.ok(pend[0].journal, "hay diario para recuperar");
  const otra = act(m);
  assert.equal(otra.status, "conflict");
  assert.match(otra.reason, /incompleta|en curso/);
  assert.deepEqual(findIncompleteTransactions(m.home), []);
});

test("una reserva ajena de otra skill no bloquea ésta", () => {
  const m = montar();
  mkdirSync(join(m.cwd, ".agents/.tk-tx/otra.lock"), { recursive: true });
  const r = act(m);
  assert.equal(r.status, "verified", r.reason);
  r.commit();
  assert.deepEqual(arbolTx(m.cwd), ["otra.lock"]);
});

// ── el lock del instalador y el de la máquina no se tocan ────────────────────

test("no se escribe ningún lock: ni skills-lock.json ni ~/.agents/.skill-lock.json", () => {
  const m = montar({ entry: { scope: "global", id: "grill-me" } });
  const r = act(m);
  r.commit();
  assert.ok(!existsSync(join(m.home, ".agents/.skill-lock.json")));
  assert.ok(!existsSync(join(m.home, "skills-lock.json")));
  assert.ok(!existsSync(join(m.cwd, "skills-lock.json")));
});

// TP-1218-E2 S5: tk start y el lock (contención, errores sin datos, handovers sin enlaces, forma de skills).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startBrief, close } from "../src/session.mjs";
import { tmp, proyecto, CADENA, CORTA } from "./e2-ayudas.mjs";

test("S5 start: un toolkit.lock.json enlazado a un fichero de fuera no se lee ni se muestra", () => {
  const cwd = proyecto();
  const fuera = tmp();
  const externo = join(fuera, "lock.json");
  writeFileSync(externo, JSON.stringify({ toolkit: "9", arquitectura: CADENA, modulos: [CADENA], skills: [] }));
  rmSync(join(cwd, "toolkit.lock.json"));
  symlinkSync(externo, join(cwd, "toolkit.lock.json"));
  const b = startBrief(cwd);
  assert.ok(b, "con un lock enlazado el hook tiene que decir algo, no callar");
  assert.ok(!b.includes(CADENA), `el contenido del lock de fuera salió en el brief:\n${b}`);
  assert.match(b, /Aviso/);
});

test("S5 start: un lock enlazado a un destino que no existe tampoco pasa por «no es un proyecto»", () => {
  const cwd = proyecto();
  rmSync(join(cwd, "toolkit.lock.json"));
  symlinkSync(join(tmp(), "no-existe.json"), join(cwd, "toolkit.lock.json"));
  const b = startBrief(cwd);
  assert.ok(b, "un enlace roto no es la ausencia de lock");
  assert.match(b, /Aviso/);
});

test("S5 start: un lock con JSON roto no vuelca fragmentos de su contenido en el aviso", () => {
  const cwd = proyecto();
  writeFileSync(join(cwd, "toolkit.lock.json"), `${CORTA} {no es json`);
  const b = startBrief(cwd);
  assert.ok(b);
  assert.match(b, /toolkit\.lock\.json no es JSON válido/);
  assert.ok(!b.includes(CORTA), `el aviso repite datos del fichero:\n${b}`);
});

test("S5 close: un lock con JSON roto lanza un error sin datos de entrada", () => {
  const cwd = proyecto();
  writeFileSync(join(cwd, "toolkit.lock.json"), `${CORTA} {no es json`);
  let msg = "";
  try { close(cwd, { today: "2026-12-18", slug: "x", log: () => {} }); } catch (e) { msg = e.message; }
  assert.match(msg, /toolkit\.lock\.json no es JSON válido/);
  assert.ok(!msg.includes(CORTA), msg);
});

test("S5 close: un lock enlazado fuera del proyecto se rechaza antes de leerlo", () => {
  const cwd = proyecto();
  const fuera = tmp();
  const externo = join(fuera, "lock.json");
  writeFileSync(externo, JSON.stringify({ toolkit: "9", arquitectura: "web", modulos: [], skills: [] }));
  rmSync(join(cwd, "toolkit.lock.json"));
  symlinkSync(externo, join(cwd, "toolkit.lock.json"));
  assert.throws(() => close(cwd, { today: "2026-12-18", slug: "x", log: () => {} }), /sale del proyecto/);
});

test("S5 start: handovers que son enlaces (rotos o a fuera) no hacen caer el brief ni cuentan como último", () => {
  const cwd = proyecto();
  const dir = join(cwd, "memory/handovers-archive");
  writeFileSync(join(dir, "HANDOVER-2026-12-01-real.md"), "# real\n");
  symlinkSync(join(tmp(), "no-existe.md"), join(dir, "HANDOVER-2026-12-01-roto.md"));
  const fuera = join(tmp(), "ajeno.md");
  writeFileSync(fuera, `# ${CADENA}\n`);
  symlinkSync(fuera, join(dir, "HANDOVER-2026-12-01-zzz-enlace.md"));
  const b = startBrief(cwd);
  assert.ok(b);
  assert.match(b, /Último handover: memory\/handovers-archive\/HANDOVER-2026-12-01-real\.md/);
  assert.ok(!b.includes(CADENA));
});

test("S5 start: cada entrada de skills del lock tiene que ser un objeto con id de texto", () => {
  for (const skills of [[null], ["x"], [{ id: 5 }], [{ id: "a", estado: 3 }], [[]]]) {
    const cwd = proyecto({ toolkit: "0.3.0", arquitectura: "web", modulos: [], skills });
    let b;
    assert.doesNotThrow(() => { b = startBrief(cwd); }, `skills=${JSON.stringify(skills)}`);
    assert.match(b, /Aviso: .*skills/, `skills=${JSON.stringify(skills)}\n${b}`);
    assert.throws(() => close(cwd, { today: "2026-12-18", slug: "x", log: () => {} }), /skills/);
  }
});

test("S5 start: modulos tiene que ser una lista de textos", () => {
  const cwd = proyecto({ toolkit: "0.3.0", arquitectura: "web", modulos: [1, null], skills: [] });
  const b = startBrief(cwd);
  assert.match(b, /Aviso: .*modulos/);
});

test("Q4 start: AGENTS.md enlazado a un fichero de fuera no se lee", () => {
  const cwd = proyecto();
  const externo = join(tmp(), "agents.md");
  writeFileSync(externo, `## Este proyecto\n${CADENA}\n`);
  rmSync(join(cwd, "AGENTS.md"));
  symlinkSync(externo, join(cwd, "AGENTS.md"));
  const b = startBrief(cwd);
  assert.ok(!b.includes(CADENA));
  assert.match(b, /Lectura omitida de AGENTS\.md/);
});

test("Q4 close: un git que falla no da «nada que cerrar» ni escribe", async () => {
  const { gitEn, arbol } = await import("./e2-ayudas.mjs");
  const cwd = proyecto();
  gitEn(cwd, "init", "-q");
  gitEn(cwd, "commit", "-q", "--allow-empty", "-m", "inicio");
  const antes = arbol(join(cwd, "memory"));
  const bin = join(tmp(), "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 128\n", { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}:${PATH}`;
  try {
    assert.throws(() => close(cwd, { today: "2026-12-18", slug: "x", log: () => {} }), /no se pudo comprobar con git/i);
  } finally { process.env.PATH = PATH; }
  assert.deepEqual(arbol(join(cwd, "memory")), antes);
});

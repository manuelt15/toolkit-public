// TP-1218-E2 Q4: contención de resolveInside, perfil y validación de --design.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { resolveInside } from "../src/project.mjs";
import { loadProfile } from "../src/profile.mjs";
import { checkDesignFile } from "../src/design.mjs";
import { tmp, CADENA } from "./e2-ayudas.mjs";

test("Q4 resolveInside: un enlace roto que atraviesa la ruta se rechaza", () => {
  const cwd = tmp();
  symlinkSync(join(tmp(), "no-existe"), join(cwd, "roto"));
  assert.throws(() => resolveInside(cwd, "roto/dentro.md"), /enlace roto/);
});

test("Q4 profile: agents_md con ../, absoluto o un enlace que sale de la carpeta del perfil se rechaza", () => {
  const casos = {
    "con ../": (dir) => { writeFileSync(join(dir, "../fuera.md"), CADENA); return "../fuera.md"; },
    absoluto: () => { const f = join(tmp(), "abs.md"); writeFileSync(f, CADENA); return f; },
    enlace: (dir) => { const f = join(tmp(), "ext.md"); writeFileSync(f, CADENA); symlinkSync(f, join(dir, "AGENTS.md")); return "AGENTS.md"; },
  };
  for (const [nombre, prepara] of Object.entries(casos)) {
    const base = tmp();
    const dir = join(base, "perfil");
    mkdirSync(dir);
    const md = prepara(dir);
    writeFileSync(join(dir, "profile.json"), JSON.stringify({ nombre: "p", agents_md: md }));
    assert.throws(() => loadProfile({ home: base, flag: join(dir, "profile.json"), env: {} }), /fuera de la carpeta del perfil/, nombre);
  }
});

test("Q4 profile: un agents_md normal junto al perfil se lee", () => {
  const dir = tmp();
  writeFileSync(join(dir, "AGENTS.md"), "  bloque  \n");
  writeFileSync(join(dir, "profile.json"), JSON.stringify({ nombre: "p", agents_md: "AGENTS.md" }));
  assert.equal(loadProfile({ home: dir, flag: join(dir, "profile.json"), env: {} }).block, "bloque");
});

test("Q4 design: checkDesignFile rechaza enlaces, carpetas y extensiones que no tocan", () => {
  const d = tmp();
  const md = join(d, "DESIGN.md");
  writeFileSync(md, "# d");
  symlinkSync(md, join(d, "enlace.md"));
  mkdirSync(join(d, "carpeta.md"));
  writeFileSync(join(d, "tokens.exe"), "x");
  writeFileSync(join(d, "DESIGN.txt"), "x");
  assert.throws(() => checkDesignFile(join(d, "enlace.md"), d, "file"), /enlace simbólico/);
  assert.throws(() => checkDesignFile(join(d, "carpeta.md"), d, "file"), /no es un fichero/);
  assert.throws(() => checkDesignFile(join(d, "DESIGN.txt"), d, "file"), /no termina en \.md/);
  assert.throws(() => checkDesignFile(join(d, "tokens.exe"), d, "tokens"), /extensión válida/);
  assert.throws(() => checkDesignFile(join(d, "no-existe.md"), d, "file"), /no se puede leer/);
  assert.equal(checkDesignFile(md, d, "file").abs, md);
});

// TP-1218-E2 S13 y Q4: hashDir valida la raíz y no sigue enlaces de dentro.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { hashDir } from "../src/project.mjs";
import { tmp } from "./e2-ayudas.mjs";

test("S13 hashDir: una raíz que es un enlace se rechaza", () => {
  const real = tmp();
  writeFileSync(join(real, "a.txt"), "a");
  const enlace = join(tmp(), "skill");
  symlinkSync(real, enlace);
  assert.throws(() => hashDir(enlace), /enlace/);
});

test("S13 hashDir: una raíz que no es un directorio se rechaza, y una que no existe también", () => {
  const f = join(tmp(), "fichero.txt");
  writeFileSync(f, "x");
  assert.throws(() => hashDir(f), /no es una carpeta/);
  assert.throws(() => hashDir(join(tmp(), "no-existe")));
});

test("Q4 hashDir: un enlace de dentro cuenta por su destino escrito, no por el contenido de fuera", () => {
  const dir = tmp();
  writeFileSync(join(dir, "a.txt"), "a");
  const fuera = join(tmp(), "externo.txt");
  writeFileSync(fuera, "UNO");
  symlinkSync(fuera, join(dir, "enlace"));
  const h1 = hashDir(dir);
  writeFileSync(fuera, "DOS");
  assert.equal(hashDir(dir), h1, "el contenido de fuera entró en la huella");
});

test("Q4 hashDir: un enlace a un ancestro no hace un ciclo y uno roto no rompe", () => {
  const dir = tmp();
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "a.txt"), "a");
  symlinkSync(dir, join(dir, "sub", "ciclo"));
  symlinkSync(join(tmp(), "no-existe"), join(dir, "roto"));
  assert.match(hashDir(dir), /^sha256-[0-9a-f]{16}$/);
});

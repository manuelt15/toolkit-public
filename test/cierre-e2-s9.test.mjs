// TP-1218-E2 S9 y Q4: scripts/audit.sh comprueba cada etapa por separado.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmp, ROOT, gitleaksFalso, audit, repoLimpio } from "./e2-ayudas.mjs";

test("S9 audit: una denylist que no se puede leer bloquea, no da «limpio»", { skip: process.getuid?.() === 0 }, () => {
  const dir = tmp();
  const denylist = join(dir, "denylist.txt");
  writeFileSync(denylist, "algo\n");
  chmodSync(denylist, 0o000);
  try {
    const r = audit(denylist, gitleaksFalso(dir), ["--staged"], repoLimpio(dir));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /denylist/);
    assert.doesNotMatch(r.stdout, /audit: limpio/);
  } finally { chmodSync(denylist, 0o644); }
});

test("S9 audit: una denylist sin ningún patrón bloquea, no pasa a ciegas", () => {
  const dir = tmp();
  const denylist = join(dir, "denylist.txt");
  writeFileSync(denylist, "# solo comentarios\n\n");
  const r = audit(denylist, gitleaksFalso(dir), ["--staged"], repoLimpio(dir));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /sin patrones/);
  assert.doesNotMatch(r.stdout, /audit: limpio/);
});

test("S9 audit --staged: si git diff falla no se da «limpio»", () => {
  const dir = tmp();
  const denylist = join(dir, "denylist.txt");
  writeFileSync(denylist, "DATO-PRIVADO\n");
  const bin = gitleaksFalso(dir);
  writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
  const r = audit(denylist, bin, ["--staged"], repoLimpio(dir));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /git diff/);
  assert.doesNotMatch(r.stdout, /audit: limpio/);
});

function packFalso(dir, { tar }) {
  const bin = gitleaksFalso(dir);
  writeFileSync(join(bin, "npm"), "#!/bin/sh\nwhile [ $# -gt 0 ]; do [ \"$1\" = \"--pack-destination\" ] && d=\"$2\"; shift; done\n: > \"$d/x.tgz\"\n", { mode: 0o755 });
  writeFileSync(join(bin, "tar"), tar, { mode: 0o755 });
  return bin;
}

test("S9 audit --pack: si tar falla al extraer no se audita un paquete vacío", () => {
  const dir = tmp();
  const denylist = join(dir, "denylist.txt");
  writeFileSync(denylist, "DATO-PRIVADO\n");
  const r = audit(denylist, packFalso(dir, { tar: "#!/bin/sh\nexit 1\n" }), ["--pack"], repoLimpio(dir));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /tar falló/);
  assert.doesNotMatch(r.stdout, /audit: limpio/);
});

test("S9 audit --pack: si tar no falla pero no sale la carpeta package tampoco se da «limpio»", () => {
  const dir = tmp();
  const denylist = join(dir, "denylist.txt");
  writeFileSync(denylist, "DATO-PRIVADO\n");
  const r = audit(denylist, packFalso(dir, { tar: "#!/bin/sh\nexit 0\n" }), ["--pack"], repoLimpio(dir));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /falta la carpeta package/);
  assert.doesNotMatch(r.stdout, /audit: limpio/);
});

test("Q4 audit en carpeta: el aviso no repite el contenido detectado", () => {
  const dir = tmp();
  const denylist = join(dir, "denylist.txt");
  writeFileSync(denylist, "DATO-PRIVADO\n");
  const carpeta = join(dir, "carpeta");
  mkdirSync(carpeta);
  writeFileSync(join(carpeta, "n.md"), "uno\nDATO-PRIVADO-QUE-NO-DEBE-SALIR\n");
  const r = audit(denylist, gitleaksFalso(dir), [carpeta], ROOT);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /n\.md:2/);
  assert.doesNotMatch(r.stdout + r.stderr, /QUE-NO-DEBE-SALIR/);
});

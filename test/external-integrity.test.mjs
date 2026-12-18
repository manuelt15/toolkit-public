// TP-1218-2A-A: huella completa de las skills externas (sha256-v1) y validación de metadatos.
// Todo con ficheros temporales reales; el vector conocido viene de una implementación
// independiente en Python (ver el informe), no de este mismo módulo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, symlinkSync, linkSync, chmodSync, utimesSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  hashExternalDirV1, inventoryExternalDirV1, checkRelativePaths, ExternalIntegrityError,
  LIMITS, isFullSha, isValidFingerprint, isGithubRepo, isSafeSkillPath, isCanonicalId, validateExternalEntry,
} from "../src/external-integrity.mjs";

import { crearTmp } from "./tmp-registro.mjs";
const tmp = () => crearTmp("toolkit-ext-int-");
function arbol(files) {
  const dir = tmp();
  for (const [rel, contenido, modo] of files) {
    const p = join(dir, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, contenido);
    chmodSync(p, modo ?? 0o644);
  }
  return dir;
}
const rechaza = (fn, code, re) => assert.throws(fn, (e) => e instanceof ExternalIntegrityError && e.code === code && (!re || re.test(e.message)), `esperaba ${code}`);

// ── vectores conocidos (Python: hashlib + struct, escrito aparte) ────────────

test("huella: vector conocido de un solo SKILL.md", () => {
  const dir = arbol([["SKILL.md", "hola\n"]]);
  assert.equal(hashExternalDirV1(dir), "sha256-v1-a91ab30a5cd24333a3a798f0e746510a2ac6bd9126028b9e9d93a8d3efb8015c");
});

test("huella: vector conocido con binarios con NUL, un ejecutable, un fichero vacío y subcarpetas", () => {
  const dir = arbol([
    ["SKILL.md", "---\nname: x\n---\n"],
    ["scripts/run.sh", "#!/bin/sh\necho hi\n", 0o755],
    ["data/bin.dat", Buffer.from([0, 1, 0, 255, 0])],
    ["a.txt", ""],
  ]);
  assert.equal(hashExternalDirV1(dir), "sha256-v1-fb79b51d4c193977601c320dc531b18bc32e6f4ebcc6142663a400d5762b516e");
});

test("huella: el orden de creación de los ficheros no cambia el resultado", () => {
  const a = arbol([["SKILL.md", "x"], ["b.txt", "1"], ["a/z.txt", "2"], ["a.txt", "3"]]);
  const b = arbol([["a.txt", "3"], ["a/z.txt", "2"], ["b.txt", "1"], ["SKILL.md", "x"]]);
  assert.equal(hashExternalDirV1(a), hashExternalDirV1(b));
});

test("huella: la longitud enmarca ruta y contenido (no se pueden mover bytes de uno a otro)", () => {
  const a = arbol([["SKILL.md", "x"], ["ab", "c"]]);
  const b = arbol([["SKILL.md", "x"], ["a", "bc"]]);
  assert.notEqual(hashExternalDirV1(a), hashExternalDirV1(b));
  const c = arbol([["SKILL.md", "x"], ["f", "a\0b"]]);
  const d = arbol([["SKILL.md", "x"], ["f", "a"], ["b", ""]]);
  assert.notEqual(hashExternalDirV1(c), hashExternalDirV1(d));
});

test("huella: un solo byte distinto, el bit de ejecutable y un fichero oculto la cambian", () => {
  const base = hashExternalDirV1(arbol([["SKILL.md", "x"], ["r.sh", "echo"]]));
  assert.notEqual(base, hashExternalDirV1(arbol([["SKILL.md", "x"], ["r.sh", "ecHo"]])));
  assert.notEqual(base, hashExternalDirV1(arbol([["SKILL.md", "x"], ["r.sh", "echo", 0o755]])));
  assert.notEqual(base, hashExternalDirV1(arbol([["SKILL.md", "x"], ["r.sh", "echo"], [".DS_Store", ""]])));
  assert.notEqual(base, hashExternalDirV1(arbol([["SKILL.md", "x"], ["r.sh", "echo"], [".git/HEAD", "ref"]])));
});

test("huella: fechas, permisos de lectura y carpetas vacías no cuentan", () => {
  const a = arbol([["SKILL.md", "x"], ["r.txt", "y"]]);
  const b = arbol([["SKILL.md", "x"], ["r.txt", "y", 0o600]]);
  mkdirSync(join(b, "vacia/otra"), { recursive: true });
  utimesSync(join(b, "SKILL.md"), 1, 1);
  assert.equal(hashExternalDirV1(a), hashExternalDirV1(b));
});

test("huella: no convierte finales de línea", () => {
  assert.notEqual(hashExternalDirV1(arbol([["SKILL.md", "a\nb\n"]])), hashExternalDirV1(arbol([["SKILL.md", "a\r\nb\r\n"]])));
});

test("inventario: lista ruta, tamaño y ejecutable, ordenados por bytes UTF-8", () => {
  const dir = arbol([["SKILL.md", "abc"], ["b/x.sh", "12", 0o755], ["B.txt", "z"], ["a.txt", ""]]);
  const inv = inventoryExternalDirV1(dir);
  assert.deepEqual(inv.files, [
    { path: "B.txt", size: 1, exec: false },
    { path: "SKILL.md", size: 3, exec: false },
    { path: "a.txt", size: 0, exec: false },
    { path: "b/x.sh", size: 2, exec: true },
  ]);
  assert.equal(inv.hash, hashExternalDirV1(dir));
  assert.equal(inv.bytes, 6);
});

// ── estructura rechazada ─────────────────────────────────────────────────────

test("estructura: sin SKILL.md regular en la raíz se rechaza", () => {
  rechaza(() => hashExternalDirV1(arbol([["otro.md", "x"]])), "structure", /SKILL\.md/);
  const dir = tmp();
  mkdirSync(join(dir, "SKILL.md"));
  rechaza(() => hashExternalDirV1(dir), "structure", /SKILL\.md/);
  const sub = arbol([["x/SKILL.md", "x"]]);
  rechaza(() => hashExternalDirV1(sub), "structure", /SKILL\.md/);
});

test("estructura: un enlace simbólico (a fichero, a carpeta o roto) se rechaza, también SKILL.md", () => {
  const f = arbol([["SKILL.md", "x"], ["real.txt", "y"]]);
  symlinkSync("real.txt", join(f, "enlace.txt"));
  rechaza(() => hashExternalDirV1(f), "structure", /enlace/);
  const d = arbol([["SKILL.md", "x"]]);
  symlinkSync(tmpdir(), join(d, "fuera"));
  rechaza(() => hashExternalDirV1(d), "structure", /enlace/);
  const r = arbol([["SKILL.md", "x"]]);
  symlinkSync("/no/existe", join(r, "roto"));
  rechaza(() => hashExternalDirV1(r), "structure", /enlace/);
  const s = tmp();
  writeFileSync(join(s, "otro"), "x");
  symlinkSync("otro", join(s, "SKILL.md"));
  rechaza(() => hashExternalDirV1(s), "structure");
});

test("estructura: un enlace físico (dos nombres para el mismo fichero) se rechaza", () => {
  const dir = arbol([["SKILL.md", "x"], ["a.txt", "y"]]);
  linkSync(join(dir, "a.txt"), join(dir, "b.txt"));
  rechaza(() => hashExternalDirV1(dir), "structure", /enlace físico/);
});

test("estructura: un FIFO se rechaza", () => {
  const dir = arbol([["SKILL.md", "x"]]);
  const r = spawnSync("mkfifo", [join(dir, "tuberia")]);
  assert.equal(r.status, 0, "mkfifo necesario para el test");
  rechaza(() => hashExternalDirV1(dir), "structure", /fichero especial|especial/);
});

test("estructura: nombres con caracteres de control o barra inversa se rechazan", () => {
  rechaza(() => hashExternalDirV1(arbol([["SKILL.md", "x"], ["a\nb.txt", "y"]])), "structure", /control|no válid/);
  rechaza(() => hashExternalDirV1(arbol([["SKILL.md", "x"], ["a\\b.txt", "y"]])), "structure", /barra inversa|no válid/);
});

test("estructura: colisiones por mayúsculas o por normalización Unicode (sobre las rutas)", () => {
  assert.doesNotThrow(() => checkRelativePaths(["SKILL.md", "a/b.txt", "a.txt"]));
  rechaza(() => checkRelativePaths(["SKILL.md", "A.md", "a.md"]), "structure", /colisi/);
  rechaza(() => checkRelativePaths(["SKILL.md", "dir/F.txt", "DIR/f.txt"]), "structure", /colisi/);
  rechaza(() => checkRelativePaths(["SKILL.md", "caf\u00e9.txt", "cafe\u0301.txt"]), "structure", /colisi/);
  rechaza(() => checkRelativePaths(["SKILL.md", "a", "A/x"]), "structure", /colisi/);
});

test("estructura: rutas absolutas, con .. o vacías no son válidas", () => {
  for (const mala of ["/etc/passwd", "../x", "a/../b", "a//b", "a/", "", "a/./b"]) {
    rechaza(() => checkRelativePaths(["SKILL.md", mala]), "structure", undefined);
  }
});

test("límites: profundidad, número de ficheros y tamaño (configurables solo para poder probarlos)", () => {
  assert.deepEqual(LIMITS, { maxDepth: 32, maxFiles: 2000, maxBytes: 50 * 1024 * 1024 });
  const muchos = arbol([["SKILL.md", "x"], ["1", "1"], ["2", "2"], ["3", "3"]]);
  assert.doesNotThrow(() => hashExternalDirV1(muchos, { maxFiles: 4 }));
  rechaza(() => hashExternalDirV1(muchos, { maxFiles: 3 }), "structure", /ficheros/);
  const grande = arbol([["SKILL.md", "x"], ["big", Buffer.alloc(11)]]);
  assert.doesNotThrow(() => hashExternalDirV1(grande, { maxBytes: 12 }));
  rechaza(() => hashExternalDirV1(grande, { maxBytes: 11 }), "structure", /tamaño|bytes/);
  const hondo = arbol([["SKILL.md", "x"], ["a/b/c/d.txt", "y"]]);
  assert.doesNotThrow(() => hashExternalDirV1(hondo, { maxDepth: 4 }));
  rechaza(() => hashExternalDirV1(hondo, { maxDepth: 3 }), "structure", /profundidad/);
});

test("límites: 33 niveles de carpetas se rechazan con el límite por defecto y 32 pasan", () => {
  const nivel = (n) => arbol([["SKILL.md", "x"], [`${Array.from({ length: n - 1 }, (_, i) => `d${i}`).join("/")}/f.txt`, "y"]]);
  assert.doesNotThrow(() => hashExternalDirV1(nivel(32)));
  rechaza(() => hashExternalDirV1(nivel(33)), "structure", /profundidad/);
});

test("la raíz tiene que ser una carpeta real, no un enlace", () => {
  const real = arbol([["SKILL.md", "x"]]);
  const enlace = join(tmp(), "e");
  symlinkSync(real, enlace);
  rechaza(() => hashExternalDirV1(enlace), "structure", /enlace|carpeta/);
});

// ── validadores de metadatos ─────────────────────────────────────────────────

test("isFullSha: solo 40 hex minúsculas, sin marcadores ni SHA nulo", () => {
  assert.equal(isFullSha("5a6667828c196eb777dd1dc55189464b6f08a333"), true);
  for (const mal of [
    "5a66678", "5A6667828C196EB777DD1DC55189464B6F08A333", "main", "v1.2.3", "refs/heads/main",
    "0".repeat(40), "a".repeat(40), "deadbeef".repeat(5), "0123456789abcdef0123456789abcdef01234567",
    "https://github.com/a/b", "5a6667828c196eb777dd1dc55189464b6f08a33", "5a6667828c196eb777dd1dc55189464b6f08a3333", null, undefined, 12,
  ]) assert.equal(isFullSha(mal), false, String(mal));
});

test("isValidFingerprint: sha256-v1 + 64 hex minúsculas, sin marcadores", () => {
  assert.equal(isValidFingerprint("sha256-v1-a91ab30a5cd24333a3a798f0e746510a2ac6bd9126028b9e9d93a8d3efb8015c"), true);
  for (const mal of [
    "sha256-a91ab30a5cd24333", "sha256-v1-" + "0".repeat(64), "sha256-v1-" + "a".repeat(64), "sha256-v2-" + "ab12".repeat(16),
    "sha256-v1-" + "AB12".repeat(16), "sha256-v1-" + "ab12".repeat(15), "sha512-v1-" + "ab12".repeat(16), "sha256-v1-<hex>", null,
  ]) assert.equal(isValidFingerprint(mal), false, String(mal));
});

test("isGithubRepo, isSafeSkillPath e isCanonicalId", () => {
  for (const ok of ["obra/superpowers", "Leonxlnx/taste-skill", "vercel-labs/agent-skills", "a/b.c_d"]) assert.equal(isGithubRepo(ok), true, ok);
  for (const mal of ["docs.stripe.com", "https://github.com/a/b", "a/b/c", "a", "-a/b", "a/", "/b", "a/..", "./b", "git@github.com:a/b", "a b/c", ""]) assert.equal(isGithubRepo(mal), false, mal);
  for (const ok of ["SKILL.md", "skills/x/SKILL.md", "a/b/c/SKILL.md"]) assert.equal(isSafeSkillPath(ok), true, ok);
  for (const mal of ["skills/x/skill.md", "skills/x/README.md", "/SKILL.md", "../SKILL.md", "a/../SKILL.md", "a\\SKILL.md", "a//SKILL.md", "a/SKILL.md\n", "", "SKILL.md/x"]) assert.equal(isSafeSkillPath(mal), false, JSON.stringify(mal));
  for (const ok of ["tdd", "mongodb-schema-design", "ai-sdk", "a1"]) assert.equal(isCanonicalId(ok), true, ok);
  for (const mal of ["TDD", "a_b", "-a", "a-", "a--b", "constructor", "__proto__", "prototype", "a b", "", "a/b", "..", "toString"]) assert.equal(isCanonicalId(mal), false, mal);
});

const SHA = "5a6667828c196eb777dd1dc55189464b6f08a333";
const FP = "sha256-v1-a91ab30a5cd24333a3a798f0e746510a2ac6bd9126028b9e9d93a8d3efb8015c";
const auto = (o = {}) => ({ id: "tdd", origen: "externa", modo: "automatica", repo: "mattpocock/skills", ruta: "skills/tdd/SKILL.md", scope: "proyecto", nivel: "opcional", ...o });
const completa = (o = {}) => auto({ revision: SHA, integridad: FP, ...o });

test("validateExternalEntry: automática completa no da errores ni avisos; sin pins es aviso (error en estricto)", () => {
  const ok = validateExternalEntry(completa());
  assert.deepEqual([ok.errors, ok.warnings, ok.complete], [[], [], true]);
  const sin = validateExternalEntry(auto());
  assert.deepEqual([sin.errors, sin.complete], [[], false]);
  assert.match(sin.warnings.join("\n"), /tdd.*sin fijar/);
  const estricto = validateExternalEntry(auto(), { strict: true });
  assert.match(estricto.errors.join("\n"), /tdd.*sin fijar/);
});

test("validateExternalEntry: rechaza todo lo de 4.3", () => {
  const casos = {
    "sin modo": completa({ modo: undefined }),
    "modo desconocido": completa({ modo: "semi" }),
    "id con mayúsculas": completa({ id: "Tdd" }),
    "id reservado": completa({ id: "constructor" }),
    "repo no github": completa({ repo: "docs.stripe.com" }),
    "repo url": completa({ repo: "https://github.com/a/b" }),
    "sha corto": completa({ revision: "5a66678" }),
    "rama": completa({ revision: "main" }),
    "etiqueta": completa({ revision: "v1.0.0" }),
    "sha nulo": completa({ revision: "0".repeat(40) }),
    "marcador": completa({ revision: "0123456789abcdef0123456789abcdef01234567" }),
    "huella corta": completa({ integridad: "sha256-v1-abcd" }),
    "algoritmo": completa({ integridad: "md5-v1-" + "ab12".repeat(16) }),
    "huella marcador": completa({ integridad: "sha256-v1-" + "0".repeat(64) }),
    "ruta insegura": completa({ ruta: "../x/SKILL.md" }),
    "ruta sin SKILL.md": completa({ ruta: "skills/tdd/README.md" }),
    "solo revision": auto({ revision: SHA }),
    "solo integridad": auto({ integridad: FP }),
    "sin ruta": completa({ ruta: undefined }),
  };
  for (const [nombre, e] of Object.entries(casos)) {
    const r = validateExternalEntry(e);
    assert.ok(r.errors.length > 0, `${nombre} debía dar error`);
    assert.equal(r.complete, false, nombre);
  }
});

test("validateExternalEntry: manual exige motivo y no puede llevar datos ejecutables", () => {
  const manual = { id: "stripe", origen: "externa", modo: "manual", repo: "docs.stripe.com", motivo_manual: "Fuente web sin commit Git", scope: "proyecto", nivel: "recomendada" };
  assert.deepEqual(validateExternalEntry(manual).errors, []);
  assert.match(validateExternalEntry({ ...manual, motivo_manual: undefined }).errors.join(), /motivo_manual/);
  assert.match(validateExternalEntry({ ...manual, motivo_manual: "  " }).errors.join(), /motivo_manual/);
  for (const extra of [{ revision: SHA }, { integridad: FP }, { ruta: "skills/x/SKILL.md" }]) {
    assert.match(validateExternalEntry({ ...manual, ...extra }).errors.join(), /manual.*ejecutable|manual.*no puede/, JSON.stringify(extra));
  }
  assert.equal(validateExternalEntry(manual).complete, false, "una manual nunca está completa para ejecutarse");
});

test("validateExternalEntry: una propia no lleva metadatos de instalación externa", () => {
  const propia = { id: "cierre", origen: "propia", scope: "proyecto", nivel: "incluida" };
  assert.deepEqual(validateExternalEntry(propia).errors, []);
  for (const extra of [{ modo: "automatica" }, { revision: SHA }, { integridad: FP }, { ruta: "SKILL.md" }, { motivo_manual: "x" }]) {
    assert.ok(validateExternalEntry({ ...propia, ...extra }).errors.length, JSON.stringify(extra));
  }
});

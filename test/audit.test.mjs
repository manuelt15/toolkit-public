// Regresión de scripts/audit.sh: un patrón de la denylist que no compila no puede acabar
// en "audit: limpio". Ningún test depende de que gitleaks esté instalado.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = () => mkdtempSync(join(tmpdir(), "toolkit-audit-"));

// El audit exige que gitleaks exista antes de validar la denylist: se le pone un
// sustituto en el PATH para que el test funcione en CI, donde no está instalado.
function gitleaksFalso(dir) {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gitleaks"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return bin;
}

function audit(denylist, bin) {
  return spawnSync("bash", [join(ROOT, "scripts/audit.sh"), "--staged"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, TOOLKIT_DENYLIST: denylist, PATH: `${bin}:${process.env.PATH}` },
  });
}

test("audit: un patrón que no compila bloquea con un mensaje claro, no con limpio", () => {
  const dir = tmp();
  const denylist = join(dir, "denylist.txt");
  writeFileSync(denylist, "[\n");
  try {
    const r = audit(denylist, gitleaksFalso(dir));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /no compila/);
    assert.doesNotMatch(r.stdout, /audit: limpio/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("audit: una denylist válida no avisa de patrones rotos", () => {
  const dir = tmp();
  const denylist = join(dir, "denylist.txt");
  writeFileSync(denylist, "patron-que-no-aparece-123\n");
  try {
    const r = audit(denylist, gitleaksFalso(dir));
    assert.doesNotMatch(r.stderr, /no compila/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// Hallazgo 005: en local el audit repetía la línea detectada. Solo puede salir fichero:línea.
const MARCA = "DATO-PRIVADO-QUE-NO-DEBE-SALIR-987";
function sinCI(denylist, bin, args, cwd) {
  const env = { ...process.env, TOOLKIT_DENYLIST: denylist, PATH: `${bin}:${process.env.PATH}`, GITHUB_ACTIONS: "" };
  return spawnSync("bash", [join(ROOT, "scripts/audit.sh"), ...args], { cwd, encoding: "utf8", env });
}

test("audit local en carpeta: bloquea y solo imprime fichero:línea, nunca el contenido", () => {
  const dir = tmp();
  const denylist = join(dir, "denylist.txt");
  writeFileSync(denylist, "DATO-PRIVADO\n");
  const proyecto = join(dir, "proyecto");
  mkdirSync(proyecto);
  writeFileSync(join(proyecto, "notas.md"), `uno\n${MARCA}\n`);
  try {
    const r = sinCI(denylist, gitleaksFalso(dir), [proyecto], ROOT);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /notas\.md:2/);
    assert.doesNotMatch(r.stdout + r.stderr, /DATO-PRIVADO-QUE/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("audit local con --staged: bloquea sin imprimir el contenido añadido", () => {
  const dir = tmp();
  const denylist = join(dir, "denylist.txt");
  writeFileSync(denylist, "DATO-PRIVADO\n");
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", ...a], { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, "notas.md"), `uno\n${MARCA}\n`);
  git("add", "notas.md");
  try {
    const r = sinCI(denylist, gitleaksFalso(dir), ["--staged"], repo);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /DATO-PRIVADO-QUE/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// 18-003: el filtro del diff descartaba las líneas añadidas cuyo contenido empieza por `+`.
function repoStaged(nombre, contenido) {
  const dir = tmp();
  const denylist = join(dir, "denylist.txt");
  writeFileSync(denylist, "DATO-PRIVADO\n");
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", ...a], { cwd: repo });
  git("init", "-q");
  writeFileSync(join(repo, nombre), contenido);
  git("add", nombre);
  return { dir, denylist, repo };
}

test("audit --staged: una línea añadida cuyo contenido empieza por + y es privada bloquea, sin imprimirla", () => {
  const { dir, denylist, repo } = repoStaged("notas.md", `uno\n+${MARCA}\n`);
  try {
    const r = sinCI(denylist, gitleaksFalso(dir), ["--staged"], repo);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /línea del diff staged/);
    assert.doesNotMatch(r.stdout + r.stderr, /DATO-PRIVADO-QUE/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("audit --staged: la cabecera +++ b/<fichero> no cuenta como línea añadida", () => {
  // El nombre del fichero casa con la lista privada, el contenido no: no hay nada que bloquear
  const { dir, denylist, repo } = repoStaged("DATO-PRIVADO-fichero.md", "contenido limpio\n");
  try {
    const r = sinCI(denylist, gitleaksFalso(dir), ["--staged"], repo);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /audit: limpio/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

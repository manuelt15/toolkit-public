// TP-1218-E4 Q5: los caminos positivos del CLI (bin/tk.mjs) que antes solo se probaban por la API:
// `tk skills remove <id> --install proyecto` borra la copia aprobada (y sin permiso no), y
// `tk skills add <id> --reinstall --install proyecto --dry-run` sale 0 con la línea de reinstalación.
// El CLI se ejecuta desde una copia del paquete cuyo catálogo lleva los pins de fixture; no hay red ni instalador.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmp } from "./external-fixtures.mjs";
import { ROOT, fx, montar, agregar, runnerPara, lockDe } from "./e4-ayudas.mjs";

/** Copia del paquete (bin, src, catálogo y package.json) con el catálogo de la prueba: el CLI ve esos pins. */
function raizConCatalogo(cat) {
  const raiz = tmp("toolkit-e4-raiz-");
  for (const d of ["bin", "src"]) cpSync(join(ROOT, d), join(raiz, d), { recursive: true });
  mkdirSync(join(raiz, "catalogo"));
  cpSync(join(ROOT, "package.json"), join(raiz, "package.json"));
  writeFileSync(join(raiz, "catalogo/catalog.json"), JSON.stringify(cat));
  return raiz;
}
const cli = (raiz, args, cwd, home) => spawnSync(process.execPath, [join(raiz, "bin/tk.mjs"), ...args], { cwd, encoding: "utf8", env: { ...process.env, TOOLKIT_HOME: home } });

function conTddInstalada() {
  const cat = fx(["tdd"]);
  const cwd = tmp("toolkit-e4-cwd-"), home = tmp("toolkit-e4-home-");
  montar(cwd, cat, { home });
  agregar(cwd, home, cat, "tdd", { consent: "proyecto", runner: runnerPara(cat) });
  assert.ok(existsSync(join(cwd, ".agents/skills/tdd/SKILL.md")), "precondición: instalada por tk");
  assert.equal(lockDe(cwd).skills.find((s) => s.id === "tdd").gestor, "tk");
  return { cat, cwd, home, raiz: raizConCatalogo(cat) };
}

test("Q5: tk skills remove tdd --install proyecto borra la copia aprobada que instaló tk y su enlace, y sale 0", () => {
  const { cwd, home, raiz } = conTddInstalada();
  const r = cli(raiz, ["skills", "remove", "tdd", "--install", "proyecto"], cwd, home);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(!existsSync(join(cwd, ".agents/skills/tdd")), "la copia aprobada no se borró");
  assert.ok(!existsSync(join(cwd, ".hermes/skills/tdd")), "ni su enlace de Hermes");
  assert.equal(lockDe(cwd).skills.find((s) => s.id === "tdd"), undefined);
});

test("Q5: tk skills remove tdd sin permiso (sin --install, o con ninguno) conserva la copia y lo explica", () => {
  const { cwd, home, raiz } = conTddInstalada();
  for (const args of [["skills", "remove", "tdd"], ["skills", "remove", "tdd", "--install", "ninguno"]]) {
    const r = cli(raiz, args, cwd, home);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /No se borra sin tu permiso: tk skills remove tdd --install proyecto/);
    assert.ok(existsSync(join(cwd, ".agents/skills/tdd/SKILL.md")), `se borró sin permiso con: ${args.join(" ")}`);
    assert.equal(lockDe(cwd).skills.find((s) => s.id === "tdd")?.estado, "instalada");
  }
});

test("Q5: tk skills add tdd --reinstall --install proyecto --dry-run sale 0, enseña la línea de reinstalación y no toca nada", () => {
  const { cwd, home, raiz } = conTddInstalada();
  const antes = lockDe(cwd);
  const r = cli(raiz, ["skills", "add", "tdd", "--reinstall", "--install", "proyecto", "--dry-run"], cwd, home);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Instalaciones de terceros: autorizadas con --install proyecto/);
  assert.match(r.stdout, /↻ --reinstall: si la copia de tdd difiere de la aprobada, se reemplaza y la anterior se conserva en \.agents\/\.tk-backup\//);
  assert.match(r.stdout, /dry-run/);
  assert.deepEqual(lockDe(cwd), antes);
  assert.ok(!existsSync(join(cwd, ".agents/.tk-tx")) && !existsSync(join(cwd, ".agents/.tk-backup")));
});

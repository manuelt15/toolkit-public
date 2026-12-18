// TP-1218-E4 S11: el plan (formatPlan/visibleAgents), la activación y applyOps usan UNA sola inspección de enlaces, que
// distingue visible / se creará / bloqueado y reconoce un enlace equivalente aunque esté escrito de otra forma.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, rmSync, readlinkSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { applyOps } from "../src/project.mjs";
import { escribirArbol, skillFiles, tmp } from "./external-fixtures.mjs";
import { proyecto, agregar, runnerPara } from "./e4-ayudas.mjs";

const lineas = (cat, cwd, home, id, consent) => {
  const out = [];
  agregar(cwd, home, cat, id, { consent, runner: runnerPara(cat), log: (l) => out.push(l) });
  return out.join("\n");
};
const losVeran = (t) => t.split("\n").find((l) => /Los verán:/.test(l)) ?? "";

for (const [nombre, texto] of [["barra final", "../.agents/skills/"], ["con ./ delante", "./../.agents/skills"], ["ruta absoluta", null]]) {
  test(`S11: un .claude/skills que es el enlace compartido escrito con ${nombre}: plan y activación lo ven igual (visible, sin crear nada)`, () => {
    const { cat, cwd, home } = proyecto();
    rmSync(join(cwd, ".claude/skills"));
    symlinkSync(texto ?? join(cwd, ".agents/skills"), join(cwd, ".claude/skills"));
    const t = lineas(cat, cwd, home, "tdd", "proyecto");
    assert.match(losVeran(t), /Claude Code \(\.claude\/skills, enlace compartido con \.agents\/skills\)/, "el plan no lo reconoce");
    assert.match(t, /Claude Code también podrá ver esta skill/, "la activación no lo reconoce");
    assert.doesNotMatch(t, /Claude no verá|no es el enlace esperado/);
    assert.equal(readlinkSync(join(cwd, ".claude/skills")), texto ?? join(cwd, ".agents/skills"), "no se reescribió el enlace del usuario");
  });
}

test("S11: un .hermes/skills/<id> que ya existe y no es el enlace esperado está bloqueado: el plan no promete Hermes y la activación lo dice", () => {
  const { cat, cwd, home } = proyecto();
  mkdirSync(join(cwd, ".hermes/skills/tdd"), { recursive: true }); // una carpeta del usuario con ese nombre
  const t = lineas(cat, cwd, home, "tdd", "proyecto");
  assert.doesNotMatch(losVeran(t), /Hermes/, losVeran(t));
  assert.match(t, /\.hermes\/skills\/tdd ya existe y no es el enlace esperado/);
  assert.equal(lstatSync(join(cwd, ".hermes/skills/tdd")).isDirectory(), true, "no se pisó");
});

test("S11: un .hermes/skills/<id> que ya es el enlace esperado (también escrito con barra final) figura como visible y no se vuelve a crear", () => {
  const { cat, cwd, home } = proyecto();
  mkdirSync(join(cwd, ".hermes/skills"), { recursive: true });
  symlinkSync("../../.agents/skills/tdd/", join(cwd, ".hermes/skills/tdd"));
  const t = lineas(cat, cwd, home, "tdd", "proyecto");
  assert.match(losVeran(t), /Hermes \(\.hermes\/skills\/tdd\)/);
  assert.doesNotMatch(t, /no es el enlace esperado/);
  assert.equal(readlinkSync(join(cwd, ".hermes/skills/tdd")), "../../.agents/skills/tdd/");
});

test("S11: global: ~/.claude/skills enlazado a ~/.agents/skills con otra grafía se reconoce en el plan igual que en la activación", () => {
  const { cat, cwd, home } = proyecto(["grill-me"]);
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".agents/skills"), { recursive: true });
  symlinkSync("../.agents/skills/", join(home, ".claude/skills"));
  const t = lineas(cat, cwd, home, "grill-me", "todos");
  assert.match(losVeran(t), /Claude Code \(~\/\.claude\/skills, enlace compartido con ~\/\.agents\/skills\)/, losVeran(t));
  assert.match(t, /\.claude\/skills ya apunta a \.agents\/skills/);
});

test("S11: applyOps reconoce el enlace equivalente (otra grafía) y no lo marca como «no es el esperado»", () => {
  const cwd = tmp();
  escribirArbol(join(cwd, ".agents/skills/x"), skillFiles("x"));
  mkdirSync(join(cwd, ".claude"));
  symlinkSync("../.agents/skills/", join(cwd, ".claude/skills"));
  const informe = applyOps(cwd, [{ type: "symlink", path: ".claude/skills", target: "../.agents/skills" }], { stamp: "t" }).join("\n");
  assert.match(informe, /= \.claude\/skills/);
  assert.doesNotMatch(informe, /no es el enlace esperado/);
});

test("S11: applyOps sigue marcando como ajeno un enlace que apunta a otro sitio", () => {
  const cwd = tmp();
  mkdirSync(join(cwd, ".claude"));
  mkdirSync(join(cwd, "otra-cosa"));
  symlinkSync("../otra-cosa", join(cwd, ".claude/skills"));
  const informe = applyOps(cwd, [{ type: "symlink", path: ".claude/skills", target: "../.agents/skills" }], { stamp: "t" }).join("\n");
  assert.match(informe, /! \.claude\/skills.*no es el enlace esperado/);
});

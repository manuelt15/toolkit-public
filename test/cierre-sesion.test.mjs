// Hallazgos de sesión (tk start / tk close): nada fuera del proyecto, sin falsos verdes,
// escrituras atómicas y lock con forma mínima. Todo con ficheros temporales reales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBrief } from "../src/session.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "toolkit-sesion-"));
const CADENA = "CADENA-TESTIGO-PRIVADA-8f3a";

/** @param {{ pending?: string, lessons?: string }} [opts] */
function proyecto({ pending, lessons } = {}) {
  const cwd = tmp();
  writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify({ toolkit: "0.2.0", arquitectura: "web", modulos: [], skills: [] }));
  writeFileSync(join(cwd, "AGENTS.md"), "# AGENTS\n\n## Este proyecto\nWeb de prueba\n");
  mkdirSync(join(cwd, "memory/handovers-archive"), { recursive: true });
  writeFileSync(join(cwd, "memory/pending.md"), pending ?? "# Pendientes\n\n## ⏳ Abierto\n\n- Revisar cosas\n");
  writeFileSync(join(cwd, "memory/lessons.md"), lessons ?? "# Lecciones\n\n> intro\n\n## Lección uno\n## Lección dos\n");
  return cwd;
}

// ── toolkit-public-2026-12-18-001: tk start no lee fuera por enlaces ─────────

test("start: no lee memory/pending.md si es un enlace a un fichero de fuera y avisa", () => {
  const cwd = proyecto();
  const fuera = tmp();
  const externo = join(fuera, "pending.md");
  writeFileSync(externo, `# Pendientes\n\n## ⏳ Abierto\n\n- ${CADENA}\n`);
  rmSync(join(cwd, "memory/pending.md"));
  symlinkSync(externo, join(cwd, "memory/pending.md"));
  const b = startBrief(cwd);
  assert.ok(b);
  assert.ok(!b.includes(CADENA), "el contenido de fuera no puede salir en el brief");
  assert.match(b, /Lectura omitida de memory\/pending\.md/);
});

test("start: no lee memory/lessons.md si es un enlace a un fichero de fuera y avisa", () => {
  const cwd = proyecto();
  const fuera = tmp();
  const externo = join(fuera, "lessons.md");
  writeFileSync(externo, `# Lecciones\n\n> intro\n\n## Lección filtrada\n## ${CADENA}\n`);
  rmSync(join(cwd, "memory/lessons.md"));
  symlinkSync(externo, join(cwd, "memory/lessons.md"));
  const b = startBrief(cwd);
  assert.ok(b);
  assert.ok(!b.includes(CADENA), "el contenido de fuera no puede salir en el brief");
  assert.match(b, /Lectura omitida de memory\/lessons\.md/);
});

test("start: si memory/ entero es un enlace a una carpeta de fuera no lee ni pending, ni lecciones, ni handovers", () => {
  const cwd = proyecto();
  const fuera = tmp();
  writeFileSync(join(fuera, "pending.md"), `# Pendientes\n\n## ⏳ Abierto\n\n- ${CADENA}\n`);
  writeFileSync(join(fuera, "lessons.md"), `# Lecciones\n\n> intro\n\n## Lección uno\n## ${CADENA}\n`);
  mkdirSync(join(fuera, "handovers-archive"), { recursive: true });
  writeFileSync(join(fuera, "handovers-archive", `HANDOVER-2026-12-01-${CADENA}.md`), `# ${CADENA}\n`);
  rmSync(join(cwd, "memory"), { recursive: true });
  symlinkSync(fuera, join(cwd, "memory"));
  const b = startBrief(cwd);
  assert.ok(b);
  assert.ok(!b.includes(CADENA), "el contenido de fuera no puede salir en el brief");
  assert.match(b, /Lectura omitida de memory\/pending\.md/);
  assert.match(b, /Lectura omitida de memory\/lessons\.md/);
  assert.match(b, /Lectura omitida de memory\/handovers-archive/);
});

test("start: con ficheros normales el brief sale igual que hoy y sin avisos", () => {
  const cwd = proyecto();
  const b = startBrief(cwd);
  assert.match(b, /Proyecto: Web de prueba/);
  assert.match(b, /Pendiente \(1 de 1\):\n {2}1\. Revisar cosas/);
  assert.match(b, /Última lección: Lección dos/);
  assert.doesNotMatch(b, /Lectura omitida/);
});

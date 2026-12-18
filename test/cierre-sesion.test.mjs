// Hallazgos de sesión (tk start / tk close): nada fuera del proyecto, sin falsos verdes,
// escrituras atómicas y lock con forma mínima. Todo con ficheros temporales reales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { execFileSync } from "node:child_process";
import { startBrief, close, checklist, prunePending } from "../src/session.mjs";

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

// ── toolkit-public-2026-12-02-006: un fallo de git no da falso verde ─────────

test("checklist: si git falla, el control de .env no sale verde y dice que no pudo comprobarlo", () => {
  const cwd = proyecto(); // sin .git: git falla en cualquier comando
  const lock = { toolkit: "0.2.0", arquitectura: "web", modulos: [], skills: [] };
  const out = checklist(cwd, lock);
  const env = out.find((c) => /\.env/.test(c.text));
  assert.ok(env, out.map((c) => c.text).join("\n"));
  assert.equal(env.ok, false);
  assert.doesNotMatch(env.text, /Ningún \.env en git/);
  assert.match(env.text, /no se pudo comprobar con git/i);
});

test("close: si git falla no responde «Nada que cerrar» y avisa de que no pudo comprobar", () => {
  const cwd = proyecto(); // sin .git: git falla en cualquier comando
  const lines = [];
  assert.throws(
    () => close(cwd, { today: "2026-12-18", slug: "sin-git", log: (l) => lines.push(l) }),
    /no se pudo comprobar con git/i,
  );
  assert.ok(!lines.some((l) => /Nada que cerrar/.test(l)), lines.join("\n"));
  assert.deepEqual(readdirSync(join(cwd, "memory/handovers-archive")), []);
});

// ── toolkit-public-2026-12-02-007: escrituras atómicas en el cierre ─────────

test("prunePending escribe con temporal y, si no puede escribir, pending.md y su archivo quedan intactos", () => {
  const cwd = tmp();
  const mem = join(cwd, "memory");
  mkdirSync(mem);
  const pending = "# Pendientes\n\n## ⏳ Abierto\n- a\n\n## ✅ Hecho X\ndetalle\n";
  const archivo = "# Pendientes archivados\n\n## ✅ Viejo\n";
  writeFileSync(join(mem, "pending.md"), pending);
  writeFileSync(join(mem, "pending-archive.md"), archivo);
  chmodSync(mem, 0o555); // sin permiso de escritura: el temporal no se puede crear
  try {
    assert.throws(() => prunePending(mem, "2026-12-18", { cwd }));
    assert.equal(readFileSync(join(mem, "pending.md"), "utf8"), pending);
    assert.equal(readFileSync(join(mem, "pending-archive.md"), "utf8"), archivo);
  } finally {
    chmodSync(mem, 0o755);
  }
});

test("close escribe el handover y MEMORY.md con temporal: si falla, MEMORY.md queda intacto", () => {
  const cwd = proyecto();
  const mem = join(cwd, "memory");
  const memoria = "# Memoria\n\nlinea vieja\n";
  writeFileSync(join(mem, "MEMORY.md"), memoria);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", ...args], { cwd, stdio: "ignore" });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "inicio");
  chmodSync(mem, 0o555); // el temporal de MEMORY.md no se puede crear
  try {
    assert.throws(() => close(cwd, { today: "2026-12-18", slug: "atomico", log: () => {} }));
    assert.equal(readFileSync(join(mem, "MEMORY.md"), "utf8"), memoria);
    assert.deepEqual(readdirSync(mem).filter((f) => f.includes(".tmp-")), []);
  } finally {
    chmodSync(mem, 0o755);
  }
});

// ── toolkit-public-2026-12-02-008: lock con forma mínima antes de escribir ──

/** Foto del árbol de una carpeta: ruta relativa -> contenido (o "<dir>"). */
function arbol(dir) {
  /** @type {Record<string, string>} */
  const out = {};
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      out[relative(dir, p)] = e.isDirectory() ? "<dir>" : readFileSync(p, "utf8");
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}

test("close aborta con un lock sin forma mínima y el árbol de memory/ queda idéntico", () => {
  for (const lock of [{}, { arquitectura: "web", modulos: "no-es-lista", skills: [] }]) {
    const cwd = proyecto();
    writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify(lock));
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", ...args], { cwd, stdio: "ignore" });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "inicio");
    const antes = arbol(join(cwd, "memory"));
    assert.throws(
      () => close(cwd, { today: "2026-12-18", slug: "lock-malo", log: () => {} }),
      /toolkit\.lock\.json/,
    );
    assert.deepEqual(arbol(join(cwd, "memory")), antes);
  }
});

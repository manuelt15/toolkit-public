// Tanda TP-1218-B: tk doctor, hashDir, perfil y audit.sh. Cada test llama a la función real
// con ficheros temporales reales; ninguno lee el fuente para comparar texto.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync, readFileSync, symlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { doctor } from "../src/maintain.mjs";
import { hashDir } from "../src/project.mjs";
import { loadProfile } from "../src/profile.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo", "catalog.json"), "utf8"));
const tmp = () => mkdtempSync(join(tmpdir(), "toolkit-cierre-doctor-"));
const MAINT = { catalog, root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk" };

// Proyecto mínimo con lock escrito a mano. `copias`: ids cuya carpeta se copia a .agents/skills.
function proyecto(skills, copias = []) {
  const cwd = tmp();
  mkdirSync(join(cwd, "memory"));
  writeFileSync(join(cwd, "memory/MEMORY.md"), "# m\n");
  writeFileSync(join(cwd, "memory/pending.md"), "# p\n");
  writeFileSync(join(cwd, "AGENTS.md"), "<!-- toolkit:public v0 -->\nx\n<!-- /toolkit:public -->\n");
  for (const id of copias) cpSync(join(ROOT, "assets/skills", id), join(cwd, ".agents/skills", id), { recursive: true });
  writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify({ arquitectura: "x", modulos: [], opciones: {}, agentes: [], skills }, null, 2));
  return cwd;
}

// ── 11-004: sin huella en el lock no hay "intacta" ───────────────────────────

test("11-004: una skill propia sin hash en el lock sale como no verificable, no como intacta", () => {
  const cwd = proyecto([{ id: "cierre", scope: "proyecto", origen: "propia" }], ["cierre"]);
  try {
    const r = doctor(cwd, MAINT);
    assert.ok(r.warnings.some((w) => /cierre.*no verificable/.test(w)), r.warnings.join("\n"));
    assert.ok(!r.ok.some((l) => /cierre/.test(l)), r.ok.join("\n"));
  } finally { rmSync(cwd, { recursive: true }); }
});

test("11-004: con la huella correcta sigue saliendo intacta y sin aviso de huella", () => {
  const cwd = proyecto([{ id: "cierre", scope: "proyecto", origen: "propia" }], ["cierre"]);
  try {
    const lock = JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
    lock.skills[0].hash = hashDir(join(ROOT, "assets/skills/cierre"));
    writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify(lock));
    const r = doctor(cwd, MAINT);
    assert.ok(r.ok.some((l) => /cierre intacta/.test(l)), r.ok.join("\n"));
    assert.ok(!r.warnings.some((w) => /cierre.*(no verificable|cambió)/.test(w)), r.warnings.join("\n"));
  } finally { rmSync(cwd, { recursive: true }); }
});

test("11-004: con la huella equivocada avisa de que cambió, no de que es no verificable", () => {
  const cwd = proyecto([{ id: "cierre", scope: "proyecto", origen: "propia", hash: "sha256-0000000000000000" }], ["cierre"]);
  try {
    const r = doctor(cwd, MAINT);
    assert.ok(r.warnings.some((w) => /cierre cambió/.test(w)), r.warnings.join("\n"));
    assert.ok(!r.ok.some((l) => /cierre/.test(l)), r.ok.join("\n"));
  } finally { rmSync(cwd, { recursive: true }); }
});

// ── 18-005: el ámbito sale del catálogo, no del lock ─────────────────────────

test("18-005: un lock que declara global una skill de proyecto se comprueba como de proyecto y avisa", () => {
  // cierre es de proyecto en el catálogo; el lock la declara global y la carpeta no existe
  const cwd = proyecto([{ id: "cierre", scope: "global", origen: "propia" }]);
  try {
    const r = doctor(cwd, { ...MAINT, home: tmp(), globalSkills: {} });
    assert.ok(r.errors.some((e) => /Falta la skill cierre/.test(e)), r.errors.join("\n"));
    assert.ok(r.warnings.some((w) => /cierre.*lock.*global.*catálogo.*proyecto/.test(w)), r.warnings.join("\n"));
  } finally { rmSync(cwd, { recursive: true }); }
});

test("18-005: una skill de proyecto que de verdad está en global sigue siendo válida, sin aviso", () => {
  const cwd = proyecto([{ id: "cierre", scope: "global", origen: "propia", estado: "global" }]);
  try {
    const r = doctor(cwd, { ...MAINT, home: tmp(), globalSkills: { cierre: { dirs: ["~/.claude/skills"] } } });
    assert.ok(!r.errors.some((e) => /cierre/.test(e)), r.errors.join("\n"));
    assert.ok(!r.warnings.some((w) => /cierre.*catálogo/.test(w)), r.warnings.join("\n"));
  } finally { rmSync(cwd, { recursive: true }); }
});

test("18-005: un lock que declara de proyecto una skill global del catálogo se comprueba como global y avisa", () => {
  // nuevo-proyecto es global en el catálogo; sin carpeta en .agents/skills no puede ser un error de proyecto
  const cwd = proyecto([{ id: "nuevo-proyecto", scope: "proyecto", origen: "propia" }]);
  try {
    const r = doctor(cwd, { ...MAINT, home: tmp(), globalSkills: {} });
    assert.ok(!r.errors.some((e) => /Falta la skill nuevo-proyecto en \.agents/.test(e)), r.errors.join("\n"));
    assert.ok(r.warnings.some((w) => /nuevo-proyecto.*lock.*proyecto.*catálogo.*global/.test(w)), r.warnings.join("\n"));
  } finally { rmSync(cwd, { recursive: true }); }
});

test("18-005: --fix no reescribe en el lock el ámbito que declaraba", () => {
  const cwd = proyecto([{ id: "nuevo-proyecto", scope: "proyecto", origen: "propia" }]);
  try {
    doctor(cwd, { ...MAINT, home: tmp(), globalSkills: {}, fix: true });
    const lock = JSON.parse(readFileSync(join(cwd, "toolkit.lock.json"), "utf8"));
    assert.equal(lock.skills[0].scope, "proyecto");
    assert.match(lock.skills[0].hash ?? "", /^sha256-/, "el --fix sí rellena el hash");
  } finally { rmSync(cwd, { recursive: true }); }
});

// ── 18-006: hashDir no sigue enlaces y termina con ciclos ────────────────────

// Árbol sin enlaces: a.txt, sub/b.txt, sub/c/d.txt
function arbol() {
  const dir = tmp();
  mkdirSync(join(dir, "sub/c"), { recursive: true });
  writeFileSync(join(dir, "a.txt"), "uno\n");
  writeFileSync(join(dir, "sub/b.txt"), "dos\n");
  writeFileSync(join(dir, "sub/c/d.txt"), "tres\n");
  return dir;
}

test("18-006: el formato del hash no cambia para un árbol sin enlaces (huella fijada con la versión base)", () => {
  const dir = arbol();
  try {
    assert.equal(hashDir(dir), "sha256-a14feded0a4b6a29");
  } finally { rmSync(dir, { recursive: true }); }
});

test("18-006: un enlace dentro de la skill que apunta fuera no mete el contenido de fuera en el hash", () => {
  const dir = arbol(), fuera = tmp();
  try {
    writeFileSync(join(fuera, "secreto.txt"), "version 1\n");
    symlinkSync(fuera, join(dir, "ext"));                         // enlace a carpeta de fuera
    symlinkSync(join(fuera, "secreto.txt"), join(dir, "f.txt"));  // enlace a fichero de fuera
    const antes = hashDir(dir);
    writeFileSync(join(fuera, "secreto.txt"), "version 2, otra cosa\n");
    assert.equal(hashDir(dir), antes);
  } finally { rmSync(dir, { recursive: true }); rmSync(fuera, { recursive: true }); }
});

test("18-006: un enlace roto no rompe el hash", () => {
  const dir = arbol();
  try {
    symlinkSync(join(dir, "no-existe"), join(dir, "roto"));
    assert.match(hashDir(dir), /^sha256-/);
  } finally { rmSync(dir, { recursive: true }); }
});

test("18-006: el destino de un enlace sí cuenta: cambiarlo cambia el hash", () => {
  const dir = arbol();
  try {
    symlinkSync("a.txt", join(dir, "l"));
    const antes = hashDir(dir);
    rmSync(join(dir, "l"));
    symlinkSync("sub/b.txt", join(dir, "l"));
    assert.notEqual(hashDir(dir), antes);
  } finally { rmSync(dir, { recursive: true }); }
});

test("18-006: un enlace a un ancestro (ciclo) termina en vez de colgarse", () => {
  const dir = arbol();
  try {
    symlinkSync("..", join(dir, "sub/arriba"));
    symlinkSync(".", join(dir, "yo"));
    const code = `import { hashDir } from ${JSON.stringify(join(ROOT, "src/project.mjs"))};\nconsole.log(hashDir(${JSON.stringify(dir)}));`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 5000 });
    assert.equal(r.error, undefined, String(r.error));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^sha256-/);
  } finally { rmSync(dir, { recursive: true }); }
});

// ── 18-007: agents_md no sale de la carpeta del perfil ───────────────────────

// Carpeta de perfil con `agents_md` dado; `fuera.md` queda al lado, fuera de la carpeta del perfil.
/**
 * @param {string} agentsMd
 * @param {(dir: string, base: string) => void} [prepara]
 */
function perfil(agentsMd, prepara = () => {}) {
  const base = tmp(), dir = join(base, "perfil");
  mkdirSync(dir);
  writeFileSync(join(base, "fuera.md"), "SECRETO-AJENO\n");
  writeFileSync(join(dir, "AGENTS.md"), "mis reglas\n");
  prepara(dir, base);
  writeFileSync(join(dir, "profile.json"), JSON.stringify({ nombre: "yo", agents_md: agentsMd }));
  return { base, flag: join(dir, "profile.json") };
}
const cargar = (flag) => loadProfile({ home: tmp(), flag, env: {} });

test("18-007: un agents_md con ../ que sale de la carpeta del perfil se rechaza", () => {
  const { base, flag } = perfil("../fuera.md");
  try {
    assert.throws(() => cargar(flag), /fuera de la carpeta del perfil/);
  } finally { rmSync(base, { recursive: true }); }
});

test("18-007: un agents_md con ruta absoluta se rechaza", () => {
  const { base, flag } = perfil("placeholder");
  try {
    writeFileSync(flag, JSON.stringify({ nombre: "yo", agents_md: join(base, "fuera.md") }));
    assert.throws(() => cargar(flag), /fuera de la carpeta del perfil/);
  } finally { rmSync(base, { recursive: true }); }
});

test("18-007: un agents_md que es un enlace a un fichero de fuera se rechaza", () => {
  const { base, flag } = perfil("enlace.md", (dir, b) => symlinkSync(join(b, "fuera.md"), join(dir, "enlace.md")));
  try {
    assert.throws(() => cargar(flag), /fuera de la carpeta del perfil/);
  } finally { rmSync(base, { recursive: true }); }
});

test("18-007: un perfil normal sigue cargando, también con subcarpeta o enlace interno", () => {
  /** @type {Array<[string, (dir: string) => void]>} */
  const casos = [
    ["AGENTS.md", () => {}],
    ["reglas/AGENTS.md", (dir) => { mkdirSync(join(dir, "reglas")); writeFileSync(join(dir, "reglas/AGENTS.md"), "mis reglas\n"); }],
    ["enlace.md", (dir) => symlinkSync("AGENTS.md", join(dir, "enlace.md"))],
  ];
  for (const [ruta, prepara] of casos) {
    const { base, flag } = perfil(ruta, prepara);
    try {
      assert.equal(cargar(flag).block, "mis reglas", ruta);
    } finally { rmSync(base, { recursive: true }); }
  }
});

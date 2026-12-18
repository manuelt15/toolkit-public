// Arnés de mutaciones: cada mutante rompe una garantía del toolkit y la suite tiene que ponerse
// en rojo. Se aplica uno a uno sobre el árbol, se corre `node --test` y se restaura el fichero.
// Uso: `npm run mutaciones` (o `node test/mutaciones.mjs`). Sale 1 si alguno sobrevive y 2 si el
// arnés no puede fiarse del resultado (árbol sucio, línea base roja o mutante que rompe la carga).
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn, execFileSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Los tests del propio arnés quedan fuera: si corren con un mutante aplicado, su comprobación
// de fragmentos mata a todos los mutantes por la razón equivocada.
const TESTS = readdirSync(join(ROOT, "test")).filter((f) => f.endsWith(".test.mjs") && f !== "mutaciones-arnes.test.mjs").sort().map((f) => join("test", f));

// file: fichero mutado · old/new: sustitución exacta (la primera que aparezca)
export const MUTANTES = [
  { id: "shq-sin-comillas", file: "src/project.mjs", desc: "rutas con espacios o comillas rompen el hook",
    old: "const shq = (s) => (/^[\\w@%+=:,./-]+$/.test(s) ? s :", new: "const shq = (s) => (true ? s :" },
  { id: "fix-reescribe-todos", file: "src/maintain.mjs", desc: "--fix reescribe tambien hooks que no son de tk",
    old: "if (typeof h.command === \"string\" && isTkHook(h.command)) h.command = spliceTkHook(h.command, hook) ?? h.command;",
    new: "if (typeof h.command === \"string\") h.command = hook;" },
  { id: "fix-tira-ajustes", file: "src/maintain.mjs", desc: "--fix descarta el resto de ajustes del usuario",
    old: "return JSON.stringify(json, null, 2) + \"\\n\";",
    new: "return JSON.stringify({ hooks: json.hooks }, null, 2) + \"\\n\";" },
  { id: "multi-hook-ok", file: "src/maintain.mjs", desc: "con dos hooks de tk no se valida ninguno",
    old: "if (hook && found?.length === 1 && found[0].command === hook)", new: "if (hook && found?.length >= 1 && found[0].command === hook)" },
  { id: "istkhook-laxo", file: "src/maintain.mjs", desc: "cualquier comando con tk y start cuenta como hook de tk",
    old: "const isTkHook = (c) => /(^|[\\s'\"/])tk(\\.mjs)?['\"]?\\s+start(\\s|$)/.test(c);",
    new: "const isTkHook = (c) => /tk.*start/.test(c);" },
  { id: "commit-sin-validar", file: "src/detect.mjs", desc: "acepta cualquier commit del lock como revision",
    old: "if (/^[0-9a-f]{40}$/.test(String(info.commit ?? \"\"))) found[id].commit = info.commit;",
    new: "if (info.commit) found[id].commit = info.commit;" },
  { id: "commit-corto", file: "src/detect.mjs", desc: "acepta commits de 7 caracteres como revision completa",
    old: "if (/^[0-9a-f]{40}$/.test(String(info.commit ?? \"\"))) found[id].commit = info.commit;",
    new: "if (/^[0-9a-f]{7,40}$/.test(String(info.commit ?? \"\"))) found[id].commit = info.commit;" },
  { id: "globaldir-sin-skillmd", file: "src/detect.mjs", desc: "cuenta una carpeta sin SKILL.md como copia global",
    old: "if (existsSync(join(dir, \"SKILL.md\"))) return dir;", new: "if (existsSync(dir)) return dir;" },
  { id: "revision-precedencia", file: "src/new.mjs", desc: "conserva la revision vieja aunque la maquina diga otra",
    old: "s.revision = globalSkills[s.id]?.commit ?? s.revision ?? null;",
    new: "s.revision = s.revision ?? globalSkills[s.id]?.commit ?? null;" },
  { id: "propia-global-sin-hash", file: "src/new.mjs", desc: "las skills propias globales se quedan sin hash",
    old: "if (c.origen === \"propia\") { s.hash = hashDir(join(root, \"assets/skills\", s.id)); continue; }",
    new: "if (c.origen === \"propia\") { continue; }" },
  { id: "doctor-global-dir", file: "src/maintain.mjs", desc: "doctor rellena con lo que hay en disco el hash de una externa global",
    old: "if (!propia) { res.warnings.push(`Skill ${s.id}: la copia global no tiene huella en el lock; no verificable (doctor no la rellena con lo que hay en disco)`); continue; }",
    new: "if (!propia && fix) { s.hash = hashDir(join(home, \".agents/skills\", s.id)); lockChanged = true; continue; }" },
  { id: "doctor-instalada-sin-hash", file: "src/maintain.mjs", desc: "una global instalada sin hash se avisa como lock antiguo",
    old: "if (s.estado === \"instalada\" || s.hash) continue;",
    new: "if (s.hash) continue;" },
  { id: "doctor-scope-global", file: "src/maintain.mjs", desc: "el bucle global se traga tambien skills de proyecto",
    old: "for (const s of lockSkills.filter((x) => trusted(catalog, x?.id) && x.scope === \"global\")) {\n    const propia = catalog.skills[s.id].origen === \"propia\";",
    new: "for (const s of lockSkills.filter((x) => trusted(catalog, x?.id))) {\n    const propia = catalog.skills[s.id].origen === \"propia\";" },
  { id: "externas-se-ejecutan", file: "src/external.mjs", desc: "tk vuelve a ejecutar instaladores de terceros (con el runner real anulado para no salir a la red)",
    old: "void step;\n  return false;\n}\n\n/** Único camino por el que tk ejecuta la instalación de una externa: solo pasos aprobados. */\nexport const runApproved = (steps, opts) => runSteps(steps.filter((s) => s.kind === \"run\" && installApproved(s)), opts);\n\nfunction defaultRunner(argv, cwd) {\n  const r = spawnSync(argv[0], argv.slice(1), { cwd, stdio: \"inherit\" });\n  return r.status === 0;\n}",
    new: "void step;\n  return true;\n}\n\n/** Único camino por el que tk ejecuta la instalación de una externa: solo pasos aprobados. */\nexport const runApproved = (steps, opts) => runSteps(steps.filter((s) => s.kind === \"run\" && installApproved(s)), opts);\n\nfunction defaultRunner(argv, cwd) {\n  return spawnSync !== null;\n}" },
  { id: "remove-global-desinstala", file: "src/maintain.mjs", desc: "skills remove vuelve a tratar una global como desinstalable",
    old: "} else if (s.scope === \"global\" || prev.scope === \"global\") {",
    new: "} else if (false) {" },
  { id: "externa-sin-hash-ok", file: "src/maintain.mjs", desc: "una externa instalada sin huella deja de avisarse como no verificable",
    old: "x.estado === \"instalada\" && !(typeof x.hash === \"string\" && x.hash))) {",
    new: "x.estado === \"instalada\" && false)) {" },
  { id: "tkbin-constante", file: "bin/tk.mjs", desc: "el CLI genera el hook con tk a secas (PATH)",
    old: "const TK_BIN = resolve(process.argv[1] ?? \"tk\");", new: "const TK_BIN = \"tk\";" },
  { id: "buildops-sin-guarda", file: "src/project.mjs", desc: "buildOps acepta no tener tkBin y escribe un hook roto",
    old: "  if (!tkBin) throw new Error(\"buildOps necesita tkBin: el hook de Claude se escribe con la ruta absoluta de tk\");\n", new: "" },
  { id: "readme-at-latest", file: "README.md", desc: "el README puede volver a mandar shadcn@latest",
    old: "# toolkit\n", new: "# toolkit\n\nnpx shadcn@latest init --base radix\n" },
  { id: "shadcn-sin-pin", file: "src/project.mjs", desc: "el AGENTS.md deja de fijar la version de shadcn",
    old: "    L.push(\"- shadcn sobre Radix: instala `shadcn@^4.23.0` como devDependency y ejecuta\");\n    L.push(\"  `npx shadcn init --base radix`. Nada de `@latest`: npx resolvería otra versión.\");",
    new: "    L.push(\"- shadcn sobre Radix: `npx shadcn init --base radix`.\");" },
  { id: "shadcn-version-otra", file: "src/project.mjs", desc: "fija una version de shadcn que nunca se probo",
    old: "shadcn@^4.23.0", new: "shadcn@9.9.9" },
  { id: "modulo-sin-instalacion", file: "modulos/diseno/MODULO.md", desc: "el modulo deja de instalar shadcn como devDependency",
    old: "npm install -D shadcn@^4.23.0\nnpx shadcn init --base radix", new: "npx shadcn init --base radix" },
];

// ── Lectura del resultado de node --test ─────────────────────────────────────
// Exportado para poder comprobar el criterio sin lanzar el arnés entero.

export function contar(salida) {
  const num = (re) => {
    const m = salida.match(re);
    return m ? Number(m[1]) : null;
  };
  return { pass: num(/^[ℹ#]\s*pass\s+(\d+)/m), fail: num(/^[ℹ#]\s*fail\s+(\d+)/m) };
}

export function testsRojos(salida) {
  return [...new Set(salida.split("\n").filter((l) => l.startsWith("✖ ")).map((l) => l.slice(2).replace(/ \(\d+(\.\d+)?ms\)$/, "")))];
}

// Un ✖ que solo nombra un fichero de pruebas, o la cabecera del resumen, no es una aserción:
// el módulo no cargó y la suite no demostró nada.
const SOLO_FICHERO = /\.(test|spec)\.[cm]?jsx?$/;
const CABECERA = /^failing tests:?$/;

export const esAserccion = (nombre) => !SOLO_FICHERO.test(nombre) && !CABECERA.test(nombre);

// Un mutante solo está muerto si la suite falló con al menos una aserción y un test con nombre.
// Un módulo que no carga, un proceso sin código o un fallo sin nombre son fallos del arnés.
const ROTO = /\bSyntaxError\b|ERR_MODULE_NOT_FOUND|Cannot find module/;

export function clasificar({ status, stdout, stderr }) {
  const salida = `${stdout ?? ""}${stderr ?? ""}`;
  if (status === null) return { estado: "ARNES", motivo: "el proceso terminó sin código (señal o crash)" };
  if (ROTO.test(salida)) return { estado: "ARNES", motivo: "el mutante rompe la carga de un módulo (SyntaxError o módulo no encontrado)" };
  const { pass, fail } = contar(salida);
  if (pass === null || fail === null) return { estado: "ARNES", motivo: "no se pudo leer el resumen de node --test" };
  if (fail === 0) return { estado: "SURVIVES", pass, fail, rojos: [] };
  const rojos = testsRojos(salida);
  if (!rojos.length) return { estado: "ARNES", motivo: "hay fallos pero ningún test con nombre" };
  const aserciones = rojos.filter(esAserccion);
  if (!aserciones.length) return { estado: "ARNES", motivo: `la suite no cargó (${rojos.join(", ")})` };
  return { estado: "KILLED", pass, fail, rojos: aserciones };
}

// ── Ejecución ───────────────────────────────────────────────────────────────

let enCurso = null;
const restaurar = () => { if (enCurso) writeFileSync(enCurso.path, enCurso.text); enCurso = null; };

// `spawn` asíncrono (no spawnSync): el event loop sigue vivo y el handler de señal restaura
// el fichero antes de salir, incluso si la señal llega mientras corre la suite.
function runSuite() {
  return new Promise((listo) => {
    const hijo = spawn(process.execPath, ["--test", ...TESTS], { cwd: ROOT });
    let stdout = "", stderr = "";
    hijo.stdout.setEncoding("utf8").on("data", (d) => { stdout += d; });
    hijo.stderr.setEncoding("utf8").on("data", (d) => { stderr += d; });
    hijo.on("error", (e) => listo({ status: null, stdout, stderr: `${stderr}${e.message}` }));
    hijo.on("close", (status) => listo({ status, stdout, stderr }));
  });
}

async function main() {
  process.on("SIGINT", () => { restaurar(); process.exit(130); });
  process.on("SIGTERM", () => { restaurar(); process.exit(143); });

  const git = spawn("git", ["status", "--porcelain"], { cwd: ROOT });
  let sucio = "";
  git.stdout.setEncoding("utf8").on("data", (d) => { sucio += d; });
  const gitStatus = await new Promise((listo) => git.on("close", listo));
  if (gitStatus !== 0) { console.error("No se pudo comprobar git: el arnés necesita un repo limpio."); process.exit(2); }
  if (sucio.trim()) {
    console.error("Árbol sucio: el arnés escribe mutantes sobre el repo y no puede distinguir tus cambios de los suyos.");
    console.error(sucio.trim());
    process.exit(2);
  }

  const t0 = Date.now();
  const base = await runSuite();
  const resumenBase = contar(`${base.stdout}${base.stderr}`);
  if (base.status !== 0 || resumenBase.fail !== 0 || !resumenBase.pass) {
    console.error(`Línea base en rojo (pass=${resumenBase.pass} fail=${resumenBase.fail}): no se puede juzgar ningún mutante.`);
    const rojos = testsRojos(`${base.stdout}${base.stderr}`);
    if (rojos.length) console.error(rojos.join("\n"));
    process.exit(2);
  }
  console.log(`Línea base verde: ${resumenBase.pass} tests en ${Date.now() - t0}ms\n`);

  const filas = [];
  for (const m of MUTANTES) {
    const path = join(ROOT, m.file);
    const original = readFileSync(path, "utf8");
    if (!original.includes(m.old)) {
      filas.push([m.id, "NO_MATCH", m.file, "el código ya no contiene el fragmento del mutante"]);
      continue;
    }
    enCurso = { path, text: original };
    writeFileSync(path, original.replace(m.old, m.new));
    const t1 = Date.now();
    const r = await runSuite();
    restaurar(); // también al volver de la suite: si llegó una señal, el handler no espera
    const res = clasificar(r);
    if (res.estado === "ARNES") {
      console.error(`\n✗ arnés  ${m.id}: ${res.motivo}`);
      console.error(`  ${m.file} restaurado; revisa el mutante o la suite.`);
      process.exit(2);
    }
    const detalle = res.estado === "KILLED" ? res.rojos[0] : `pass=${res.pass} fail=${res.fail}`;
    filas.push([m.id, res.estado, m.file, detalle]);
    console.log(`${res.estado === "KILLED" ? "✓ muerto" : "✗ SOBREVIVE"}  ${m.id}  ${Date.now() - t1}ms`);
  }

  const ancho = Math.max(...filas.map((f) => f[0].length));
  console.log(`\n${"mutante".padEnd(ancho)}  estado     primer test en rojo`);
  console.log("-".repeat(ancho + 40));
  for (const [id, estado, , test] of filas) console.log(`${id.padEnd(ancho)}  ${estado.padEnd(10)} ${test}`);
  const malos = filas.filter((f) => f[1] !== "KILLED");
  console.log(`\n${filas.length - malos.length}/${filas.length} mutantes muertos`);
  const sucinto = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim();
  if (sucinto) {
    console.log(`\nEl árbol no quedó limpio tras la pasada:\n${sucinto}`);
    process.exitCode = 2;
  }
  if (malos.length) {
    console.log(`Pendientes: ${malos.map((f) => `${f[0]} (${f[1]})`).join(", ")}`);
    process.exitCode = 1;
  }
}

const esPrincipal = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (esPrincipal) main().catch((e) => { restaurar(); console.error(e.message); process.exit(2); });

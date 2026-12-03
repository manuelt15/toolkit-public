// Arnés de mutaciones: cada mutante rompe una garantía del toolkit y la suite tiene que ponerse
// en rojo. Se aplica uno a uno sobre el árbol, se corre `node --test` y se restaura el fichero.
// Uso: `npm run mutaciones` (o `node test/mutaciones.mjs`). Sale 1 si alguno sobrevive.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TESTS = readdirSync(join(ROOT, "test")).filter((f) => f.endsWith(".test.mjs")).sort().map((f) => join("test", f));

// file: fichero mutado · old/new: sustitución exacta (la primera que aparezca)
const MUTANTES = [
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
    old: "const isTkHook = (c) => /(^|[\\s'\"\\/])tk(\\.mjs)?['\"]?\\s+start(\\s|$)/.test(c);",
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
  { id: "doctor-global-dir", file: "src/maintain.mjs", desc: "doctor hashea la copia de la maquina para una skill propia",
    old: "const dir = propia ? join(root, \"assets/skills\", s.id) : globalSkillDir(home, s.id);",
    new: "const dir = globalSkillDir(home, s.id);" },
  { id: "doctor-instalada-sin-hash", file: "src/maintain.mjs", desc: "una global instalada sin hash se avisa como lock antiguo",
    old: "if (s.estado === \"instalada\" || s.hash || s.revision) continue;",
    new: "if (s.hash || s.revision) continue;" },
  { id: "doctor-scope-global", file: "src/maintain.mjs", desc: "el bucle global se traga tambien skills de proyecto",
    old: "for (const s of lockSkills.filter((x) => trusted(catalog, x?.id) && x.scope === \"global\")) {",
    new: "for (const s of lockSkills.filter((x) => trusted(catalog, x?.id))) {" },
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

let enCurso = null;
const restaurar = () => { if (enCurso) writeFileSync(enCurso.path, enCurso.text); enCurso = null; };
process.on("SIGINT", () => { restaurar(); process.exit(130); });
process.on("SIGTERM", () => { restaurar(); process.exit(143); });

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
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ["--test", ...TESTS], { cwd: ROOT, encoding: "utf8" });
  const salida = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  restaurar();
  const rojos = [...new Set(salida.split("\n").filter((l) => l.startsWith("✖ ")).map((l) => l.slice(2).replace(/ \(\d+(\.\d+)?ms\)$/, "")))];
  filas.push([m.id, r.status === 0 ? "SURVIVES" : "KILLED", m.file, rojos[0] ?? (r.status === 0 ? "" : "la suite falló sin nombrar test")]);
  console.log(`${r.status === 0 ? "✗ SOBREVIVE" : "✓ muerto"}  ${m.id}  ${Date.now() - t0}ms`);
}

const ancho = Math.max(...filas.map((f) => f[0].length));
console.log(`\n${"mutante".padEnd(ancho)}  estado     primer test en rojo`);
console.log("-".repeat(ancho + 40));
for (const [id, estado, , test] of filas) console.log(`${id.padEnd(ancho)}  ${estado.padEnd(10)} ${test}`);
const malos = filas.filter((f) => f[1] !== "KILLED");
console.log(`\n${filas.length - malos.length}/${filas.length} mutantes muertos`);
if (malos.length) {
  console.log(`Pendientes: ${malos.map((f) => `${f[0]} (${f[1]})`).join(", ")}`);
  process.exitCode = 1;
}

// Arnés de mutaciones: cada mutante rompe una garantía del toolkit y la suite tiene que ponerse
// en rojo. Se aplica uno a uno sobre el árbol, se corre `node --test` y se restaura el fichero.
// Uso: `npm run mutaciones` (o `node test/mutaciones.mjs`). Sale 1 si alguno sobrevive y 2 si el
// arnés no puede fiarse del resultado (árbol sucio, línea base roja o mutante que rompe la carga).
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { crearRaiz, borrarRaiz, entornoTemporal } from "../scripts/con-temporal.mjs";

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
  { id: "externas-se-ejecutan", file: "src/external.mjs", desc: "installApproved aprueba cualquier paso aunque no case con el catálogo",
    old: "return step.repo === e.repo && step.revision === e.revision && step.ruta === e.ruta && step.integridad === e.integridad && step.scope === e.scope;",
    new: "return true;" },
  { id: "huella-distinta-ok", file: "src/external-stage.mjs", desc: "se acepta una skill cuya huella no es la aprobada",
    old: "if (prepared.hash !== entry.integridad) {", new: "if (false) {" },
  { id: "commit-distinto-ok", file: "src/external-stage.mjs", desc: "se acepta un resultado cuyo commit no es el aprobado",
    old: "if (l.commit !== entry.revision) throw new StageError(\"commit-mismatch\"", new: "if (false) throw new StageError(\"commit-mismatch\"" },
  { id: "origen-distinto-ok", file: "src/external-stage.mjs", desc: "se acepta un resultado de un repo que no es el aprobado",
    old: "|| normSource(l.source) !== entry.repo.toLowerCase())", new: "|| false)" },
  { id: "env-heredado", file: "src/external-stage.mjs", desc: "el instalador hereda process.env (tokens, NODE_OPTIONS, configuración)",
    old: "  return {\n    HOME: join(root, \"home\"),", new: "  return {\n    ...process.env,\n    HOME: join(root, \"home\")," },
  { id: "instalador-global", file: "src/external-stage.mjs", desc: "el instalador se lanza con -g (escribiría en el HOME real)",
    old: "\"--skill\", id, \"--agent\", \"codex\", \"--copy\"", new: "\"--skill\", id, \"--agent\", \"codex\", \"-g\", \"--copy\"" },
  { id: "activa-sin-verificar-copia", file: "src/external-activate.mjs", desc: "se activa la copia sin comprobar antes su huella",
    old: "if (copied !== entry.integridad) throw new ExternalIntegrityError(", new: "if (false) throw new ExternalIntegrityError(" },
  { id: "global-se-sobrescribe", file: "src/external-activate.mjs", desc: "--reinstall reemplaza una copia global distinta",
    old: "if (entry.scope === \"global\") return { outcome: \"conflict\", state: insp.state, code: \"global-conflict\"", new: "if (false) return { outcome: \"conflict\", state: insp.state, code: \"global-conflict\"" },
  { id: "rollback-deja-copia", file: "src/external-activate.mjs", desc: "el rollback deja la copia nueva en su sitio",
    old: "if (destCreated && lst(dest)?.isDirectory()) G.rmSync(dest, { recursive: true, force: true });", new: "if (false) G.rmSync(dest, { recursive: true, force: true });" },
  { id: "consent-proyecto-incluye-global", file: "src/external.mjs", desc: "--install proyecto también autoriza las globales",
    old: "if (consent === \"proyecto\") return entry?.scope === \"proyecto\";", new: "if (consent === \"proyecto\") return true;" },
  { id: "sin-consentimiento-ejecuta", file: "src/external.mjs", desc: "se ejecuta sin consentimiento",
    old: "if (!consentAllows(consent, entry)) {", new: "if (false) {" },
  { id: "dryrun-ejecuta", file: "src/external.mjs", desc: "--dry-run descarga y escribe",
    old: "if (dryRun) { done(\"skipped\"", new: "if (false) { done(\"skipped\"" },
  { id: "persist-sin-rollback", file: "src/external.mjs", desc: "si persistir el lock falla, la skill activada se queda",
    old: "const back = act.rollback();", new: "const back = { restored: true, reason: \"\" };" },
  { id: "huella-sin-bit-ejecutable", file: "src/external-integrity.mjs", desc: "la huella ignora el bit de ejecutable",
    old: ".update(Buffer.from([f.exec ? 1 : 0]))", new: ".update(Buffer.from([0]))" },
  { id: "huella-orden-locale", file: "src/external-integrity.mjs", desc: "la huella ordena por configuración regional y no por bytes UTF-8",
    old: "found.sort((a, b) => Buffer.compare(Buffer.from(a.path, \"utf8\"), Buffer.from(b.path, \"utf8\")));", new: "found.sort((a, b) => a.path.localeCompare(b.path));" },
  { id: "enlace-simbolico-ok", file: "src/external-integrity.mjs", desc: "un enlace simbólico dentro de la skill no se señala como tal",
    old: "if (st.isSymbolicLink()) throw bad(`enlace simbólico no admitido:", new: "if (false) throw bad(`enlace simbólico no admitido:" },
  { id: "catalogo-estricto-laxo", file: "scripts/build-catalog.mjs", desc: "--estricto deja pasar las automáticas sin pins",
    old: "const v = validateExternalEntry(s, { strict });", new: "const v = validateExternalEntry(s, { strict: false });" },
  { id: "pin-sin-aprobacion", file: "scripts/pin-external.mjs", desc: "--apply escribe una fijación sin aprobación humana",
    old: "if (!a || typeof a !== \"object\") e.push(", new: "if (false) e.push(" },
  { id: "pin-reforzada-por-padre", file: "scripts/pin-external.mjs", desc: "una revisión reforzada la puede aprobar el padre",
    old: "if (nivel === \"reforzada\" && a && !APRUEBA_REFORZADA.includes(a.por)) e.push(", new: "if (false) e.push(" },
  { id: "pin-clasificacion-rebajable", file: "scripts/pin-external.mjs", desc: "se puede rebajar a mano la clasificación de una propuesta con ejecutables",
    old: "if (minimos.length && p?.clasificacion?.nivel !== \"reforzada\") e.push(", new: "if (false) e.push(" },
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
  // TP-1218-2A-B: la interfaz de la instalación segura
  { id: "new-sin-consent-instala", file: "src/new.mjs", desc: "tk new instala sin que nadie haya dado permiso (el valor por defecto deja de ser ninguno)",
    old: "dryRun, consent = \"ninguno\", reinstall = false, runner = undefined, now = undefined, planShown = false", new: "dryRun, consent = \"todos\", reinstall = false, runner = undefined, now = undefined, planShown = false" },
  { id: "add-sin-consent-instala", file: "src/maintain.mjs", desc: "tk skills add instala sin que nadie haya dado permiso",
    old: "home = undefined, consent = \"ninguno\", reinstall = false, dryRun = false", new: "home = undefined, consent = \"todos\", reinstall = false, dryRun = false" },
  { id: "yes-es-permiso", file: "bin/tk.mjs", desc: "--yes cuenta como --install todos",
    old: "const install = parseInstall(values.install);", new: "const install = parseInstall(values.install ?? (values.yes ? \"todos\" : undefined));" },
  { id: "new-sin-lista-previa", file: "src/new.mjs", desc: "tk new ejecuta sin haber enseñado antes la lista de lo que va a ejecutar",
    old: "  if (!planShown) {\n    const plan = formatPlan(steps, { consent, visibility: { cwd, home, newProject: true } });", new: "  if (false) {\n    const plan = formatPlan(steps, { consent, visibility: { cwd, home, newProject: true } });" },
  { id: "add-sin-lista-previa", file: "src/maintain.mjs", desc: "tk skills add ejecuta sin haber enseñado antes la lista",
    old: "    if (plan.length) log(plan.join(\"\\n\"));\n    if (reinstall)", new: "    if (false) log(plan.join(\"\\n\"));\n    if (reinstall)" },
  { id: "remove-global-lanza-proceso", file: "src/maintain.mjs", desc: "skills remove de una global lanza un proceso (como el npx skills remove -g de antes)",
    old: "    // Una skill de máquina la usan otros proyectos: tk nunca la desinstala, ni con consentimiento.\n",
    new: "    // Una skill de máquina la usan otros proyectos: tk nunca la desinstala, ni con consentimiento.\n    process.getBuiltinModule(\"node:child_process\").spawnSync(process.execPath, [\"--version\"]);\n" },
  { id: "remove-local-modificada-borra", file: "src/maintain.mjs", desc: "skills remove borra una copia local que el usuario ha modificado",
    old: "  if (actual !== prev.hash) {", new: "  if (false) {" },
  { id: "remove-local-sin-permiso-borra", file: "src/maintain.mjs", desc: "skills remove borra la copia local de tk sin que haya permiso",
    old: "  if (!consentAllows(consent, { scope: \"proyecto\", nivel: cat.nivel })) {", new: "  if (false) {" },
  { id: "doctor-externa-sin-huella-verde", file: "src/maintain.mjs", desc: "doctor da verde a una externa instalada sin huella completa",
    old: "  if (!full) return; // sin huella completa ya se avisó arriba: no hay nada que verificar ni se da por buena", new: "  if (!full) { res.ok.push(`${s.id} verificada`); return; }" },
  { id: "doctor-huella-abreviada-ok", file: "src/maintain.mjs", desc: "doctor no avisa de una externa con huella abreviada",
    old: "typeof x.hash === \"string\" && x.hash && !isValidFingerprint(x.hash))) {", new: "typeof x.hash === \"string\" && x.hash && false)) {" },
  { id: "doctor-contradiccion-ok", file: "src/maintain.mjs", desc: "doctor da verde a una revisión aprobada con una huella que contradice al catálogo",
    old: "  if (s.revision === pin.revision && s.hash !== pin.integridad) {", new: "  if (false) {" },
  // ── TP-1218-E1: los hallazgos de seguridad y calidad del grupo E1 (instalación de externas, doctor, remove, wizard)
  { id: "e1-s1-residuo-ajeno-usado", file: "src/external-activate.mjs", desc: "un residuo ajeno en .agents/.tk-tx ya no se rechaza",
    old: "if (lst(join(base, TX, ajeno))) return {", new: "if (false) return {" },
  { id: "e1-s1-cadena-sin-mirar", file: "src/external-activate.mjs", desc: "la ruta de transacciones no se comprueba contra enlaces",
    old: "const problem = chainProblem(base, TX);", new: "const problem = null;" },
  { id: "e1-s2-hermes-sin-prueba", file: "src/maintain.mjs", desc: "doctor --fix enlaza Hermes a cualquier copia local anotada en el lock",
    old: "isApprovedLocalCopy(cwd, x, catalog.skills[x.id])", new: "true" },
  { id: "e1-s3-ssh-del-sistema", file: "src/external-stage.mjs", desc: "el instalador puede reintentar por SSH con el del usuario",
    old: "GIT_SSH_COMMAND: \"false\",", new: "GIT_SSH_COMMAND: \"ssh\"," },
  { id: "e1-s3-path-del-sistema", file: "src/external-stage.mjs", desc: "el instalador ve gh y ssh del sistema en su PATH",
    old: "PATH: join(root, \"bin\"),", new: "PATH: \"/usr/bin:/bin:/opt/homebrew/bin\"," },
  { id: "e1-s4-sin-restaurar", file: "src/external-cli.mjs", desc: "si falla el inventario no se restauran lock, pending.md y AGENTS.md",
    old: "restoreFiles(cwd, snap);", new: "void snap;" },
  { id: "e1-s6-local-sin-revisar", file: "src/maintain.mjs", desc: "doctor no mira la copia local cuando el lock acepta la global",
    old: "for (const s of globalAceptada) checkLocalBesideGlobal(", new: "for (const s of []) checkLocalBesideGlobal(" },
  { id: "e1-s7-remove-sin-prueba", file: "src/maintain.mjs", desc: "remove borra una carpeta local que no es el contenido aprobado",
    old: "if (!pin || actual !== pin.integridad) {", new: "if (false) {" },
  { id: "e1-s10-invisibles", file: "src/external-stage.mjs", desc: "sanitizeOutput solo quita controles C0/C1, no bidi ni anchura cero",
    old: "const RE_INVISIBLE = /[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Co}\\p{Cs}]/gu;", new: "const RE_INVISIBLE = /[\\p{Cc}]/gu;" },
  { id: "e1-s11-quien-la-ve", file: "src/external-cli.mjs", desc: "el plan no dice qué agentes verán cada copia",
    old: "${visibleAgents(s, visibility).map((v)", new: "${[].map((v)" },
  { id: "e1-r1-hook-sin-aislar", file: "src/maintain.mjs", desc: "un hook duplicado que no se puede aislar se elimina entero",
    old: "if (resto === null) { sinAislar++; return true; }", new: "if (resto === null) { quitados++; return false; }" },
  { id: "e1-q1-consent-inicial", file: "src/wizard.mjs", desc: "la pregunta de permiso arranca en «todos» en lugar de «ninguno»",
    old: "options, initialValue }));", new: "options, initialValue: \"todos\" }));" },
  { id: "e1-q2-remove-obligatorios", file: "src/maintain.mjs", desc: "remove trata toda externa como obligatoria al comprobar el permiso",
    old: "if (!consentAllows(consent, { scope: \"proyecto\", nivel: cat.nivel })) {", new: "if (!consentAllows(consent, { scope: \"proyecto\", nivel: \"obligatoria\" })) {" },
  // ── TP-1218-E2: cierre de auditoría (sesión, proyecto, audit.sh, perfil, diseño)
  { id: "e2-resolveinside-roto", file: "src/project.mjs", desc: "un enlace roto en la ruta deja de rechazarse y la escritura lo crearía",
    old: "if (st?.isSymbolicLink()) throw new Error(`${rel} atraviesa", new: "if (false) throw new Error(`${rel} atraviesa" },
  { id: "e2-start-lock-por-enlace", file: "src/session.mjs", desc: "tk start lee un toolkit.lock.json enlazado fuera del proyecto",
    old: "resolveInside(cwd, \"toolkit.lock.json\"); // antes de leer: un lock enlazado fuera se rechaza", new: "void 0; // sin contención" },
  { id: "e2-start-lee-por-enlace", file: "src/session.mjs", desc: "tk start lee AGENTS y memoria aunque sean enlaces a fuera",
    old: "    resolveInside(cwd, rel);\n  } catch (e) {\n    if (avisos) {", new: "    void rel;\n  } catch (e) {\n    if (avisos) {" },
  { id: "e2-start-handover-enlace", file: "src/session.mjs", desc: "un enlace de handovers-archive cuenta como handover y se fecha por su destino",
    old: "if (st.isFile()) propios.push", new: "if (true) propios.push" },
  { id: "e2-lock-error-con-datos", file: "src/session.mjs", desc: "el error de parseo del lock repite un trozo del fichero",
    old: "throw new Error(\"toolkit.lock.json no es JSON válido (o no se puede leer). Corrígelo o vuelve a generarlo.\", { cause: e });",
    new: "throw new Error(`toolkit.lock.json no es JSON válido: ${e.message}`, { cause: e });" },
  { id: "e2-lock-skills-sin-forma", file: "src/session.mjs", desc: "una entrada de skills del lock sin id de texto llega al checklist",
    old: "|| typeof s.id !== \"string\" ||", new: "|| false ||" },
  { id: "e2-lock-modulos-sin-forma", file: "src/session.mjs", desc: "modulos del lock con elementos que no son texto se aceptan",
    old: "if (!lock.modulos.every((m) => typeof m === \"string\")) {", new: "if (false) {" },
  { id: "e2-close-git-falso-verde", file: "src/session.mjs", desc: "close da «nada que cerrar» cuando git falla",
    old: "if (ch.gitError) {", new: "if (false) {" },
  { id: "e2-temporal-previsible", file: "src/project.mjs", desc: "el temporal del lock y del cierre vuelve a tener un nombre predecible",
    old: "rand = () => randomBytes(6).toString(\"hex\")", new: "rand = () => \"0\"" },
  { id: "e2-temporal-no-exclusivo", file: "src/project.mjs", desc: "el temporal se abre sin wx y sigue enlaces plantados",
    old: "openSync(tmp, \"wx\")", new: "openSync(tmp, \"w\")" },
  { id: "e2-temporal-borra-ajeno", file: "src/project.mjs", desc: "si el temporal ya existía lo borra aunque no sea suyo",
    old: "if (creado) { try { unlinkSync(tmp); }", new: "if (true) { try { unlinkSync(tmp); }" },
  { id: "e2-hashdir-enlace-seguido", file: "src/project.mjs", desc: "hashDir sigue los enlaces de dentro (contenido de fuera, ciclos)",
    old: "if (st.isSymbolicLink()) h.update(relative(dir, p))", new: "if (false) h.update(relative(dir, p))" },
  { id: "e2-hashdir-raiz-enlace", file: "src/project.mjs", desc: "hashDir abre una raíz que es un enlace",
    old: "if (raiz.isSymbolicLink()) throw new Error(", new: "if (false) throw new Error(" },
  { id: "e2-hashdir-raiz-fichero", file: "src/project.mjs", desc: "hashDir acepta una raíz que no es una carpeta",
    old: "if (!raiz.isDirectory()) throw new Error(", new: "if (false) throw new Error(" },
  { id: "e2-applyops-sin-rollback", file: "src/project.mjs", desc: "applyOps no revierte lo aplicado cuando una operación posterior falla",
    old: "    const fallos = rollbackOps(undo);", new: "    const fallos = [];" },
  { id: "e2-applyops-sin-backup", file: "src/project.mjs", desc: "el rollback de applyOps no devuelve la copia .bak a su sitio",
    old: "if (est.bak) renameSync(est.bak, abs);", new: "if (false) renameSync(est.bak, abs);" },
  { id: "e2-applyops-carpetas", file: "src/project.mjs", desc: "el rollback de applyOps deja las carpetas que creó",
    old: "for (const d of [...nuevas].reverse()) undo.push(", new: "for (const d of []) undo.push(" },
  { id: "e2-audit-fuga-carpeta", file: "scripts/audit.sh", desc: "audit en carpeta imprime el contenido detectado",
    old: "    echo \"$hits\" | cut -d: -f1-2 >&2", new: "    echo \"$hits\" >&2" },
  { id: "e2-audit-fuga-staged", file: "scripts/audit.sh", desc: "audit --staged imprime el contenido añadido",
    old: "echo \"$hits\" | cut -d: -f1 | sed", new: "echo \"$hits\" | sed" },
  { id: "e2-audit-denylist-vacia", file: "scripts/audit.sh", desc: "audit pasa con una denylist sin patrones",
    old: "if [ -z \"$PATTERNS\" ]; then", new: "if false; then" },
  { id: "e2-audit-tar-ignorado", file: "scripts/audit.sh", desc: "audit --pack sigue aunque tar falle al extraer",
    old: "tar -xzf \"${tgz[0]}\" -C \"$tmp/x\" || { echo \"audit: no se pudo extraer el paquete (tar falló)\" >&2; exit 1; }", new: "tar -xzf \"${tgz[0]}\" -C \"$tmp/x\" || true" },
  { id: "e2-audit-sin-package", file: "scripts/audit.sh", desc: "audit --pack da limpio sin carpeta package extraída",
    old: "[ -d \"$tmp/x/package\" ] || {", new: "true || {" },
  { id: "e2-audit-git-diff-ignorado", file: "scripts/audit.sh", desc: "audit --staged da limpio aunque git diff falle",
    old: "if [ $? -ne 0 ]; then echo \"audit: git diff --cached falló", new: "if false; then echo \"audit: git diff --cached falló" },
  { id: "e2-profile-enlace-sale", file: "src/profile.mjs", desc: "un agents_md enlazado fuera de la carpeta del perfil se lee",
    old: "if (mdReal && !isInside(dirname(real), mdReal)) throw fuera();", new: "if (false) throw fuera();" },
  { id: "e2-profile-absoluta", file: "src/profile.mjs", desc: "un agents_md con ruta absoluta se acepta",
    old: "|| isAbsolute(p.agents_md))) throw fuera();", new: "|| false)) throw fuera();" },
  { id: "e2-design-enlace", file: "src/design.mjs", desc: "--design acepta un enlace simbólico",
    old: "if (st.isSymbolicLink()) throw new Error(`${abs} es un enlace simbólico", new: "if (false) throw new Error(`${abs} es un enlace simbólico" },
  { id: "e2-design-ext-md", file: "src/design.mjs", desc: "--design acepta un DESIGN.md que no termina en .md",
    old: "if (kind === \"file\" && ext !== \".md\")", new: "if (false)" },
  { id: "e2-design-ext-tokens", file: "src/design.mjs", desc: "--design acepta unos tokens con cualquier extensión",
    old: "if (kind === \"tokens\" && !TOKEN_EXTS.includes(ext)) {", new: "if (false) {" },
  // ── TP-1218-E3: doctor y tk new no revientan ante una raíz que es un enlace
  { id: "e3-doctor-proyecto-enlace", file: "src/maintain.mjs", desc: "doctor no distingue una skill propia enlazada y la da por editada a mano",
    old: "if (visto.motivo) res.warnings.push(`${s.id}: ${visto.motivo} en .agents/skills;", new: "if (false) res.warnings.push(`${s.id}: ${visto.motivo} en .agents/skills;" },
  { id: "e3-doctor-global-enlace", file: "src/maintain.mjs", desc: "doctor da por distinta una copia global enlazada en vez de no verificable",
    old: "if (visto.motivo) { sinVerificar.push(", new: "if (false) { sinVerificar.push(" },
  { id: "e3-new-global-enlace", file: "src/new.mjs", desc: "tk new no avisa de que no anota la huella de una copia global enlazada",
    old: "if (visto.motivo) log(", new: "if (false) log(" },
  // ── TP-1218-E4: cierre de la segunda pasada (transporte, inventario, doctor, enlaces, CLI)
  { id: "e4-s3-sin-export", file: "src/external-stage.mjs", desc: "el envoltorio de git fija la política pero no la exporta: git no la ve",
    old: "\"export GIT_ALLOW_PROTOCOL GIT_PROTOCOL_FROM_USER\",", new: "\"export GIT_PROTOCOL_FROM_USER\"," },
  { id: "e4-s3-hereda-del-llamador", file: "src/external-stage.mjs", desc: "el envoltorio respeta el GIT_ALLOW_PROTOCOL que pise el instalador",
    old: "\"GIT_ALLOW_PROTOCOL=https\",", new: "\"GIT_ALLOW_PROTOCOL=${GIT_ALLOW_PROTOCOL:-https}\"," },
  { id: "e4-s4-agents-no-atomico", file: "src/maintain.mjs", desc: "AGENTS.md se reescribe en el sitio y una escritura parcial lo deja a medias",
    old: "writeAtomicExclusive(p, current.replace(re, fresh));", new: "writeFileSync(p, current.replace(re, fresh));" },
  { id: "e4-s4-pending-no-atomico", file: "src/project.mjs", desc: "pending.md se reescribe en el sitio y una escritura parcial lo deja a medias",
    old: "writeAtomicExclusive(p, after);", new: "writeFileSync(p, after);" },
  { id: "e4-s4-restauracion-silenciada", file: "src/external-cli.mjs", desc: "si no se puede restaurar un fichero del inventario no se dice cuál",
    old: "} catch { fallos.push(rel); }", new: "} catch { /* silenciado */ }" },
  { id: "e4-s4-sin-conservar-diario", file: "src/external.mjs", desc: "con el inventario incoherente se revierte la skill y se borra el diario en vez de conservarlo",
    old: "act.retain(e.incoherent);", new: "act.rollback();" },
  { id: "e4-s6-global-por-catalogo", file: "src/maintain.mjs", desc: "doctor no mira la copia local de una skill global por catálogo",
    old: "if (s.scope === \"global\") globalAceptada.push(s);", new: "if (s.scope !== cat) globalAceptada.push(s);" },
  { id: "e4-s6-ancestros-ignorados", file: "src/maintain.mjs", desc: "doctor no mira si .agents o .agents/skills son enlaces antes de hashear una copia",
    old: "for (const part of [\".agents\", \"skills\"]) {", new: "for (const part of []) {" },
  { id: "e4-s6-externa-tras-enlace", file: "src/maintain.mjs", desc: "una externa tras un ancestro enlazado se da por verificada",
    old: "  if (ancestro) {\n    res.errors.push(", new: "  if (false) {\n    res.errors.push(" },
  { id: "e4-s6-propia-tras-enlace", file: "src/maintain.mjs", desc: "una propia tras un ancestro enlazado se da por intacta",
    old: "else if (ancestrosProblema(cwd)) res.warnings.push(", new: "else if (false) res.warnings.push(" },
  { id: "e4-s6-local-tras-enlace", file: "src/maintain.mjs", desc: "la copia local junto a una global se hashea aunque haya un ancestro enlazado",
    old: "if (ancestro) return aviso(", new: "if (false) return aviso(" },
  { id: "e4-s8-borra-lo-que-cambio", file: "src/project.mjs", desc: "el rollback borra un enlace aunque ya no sea el que creó applyOps",
    old: "if (!st.isSymbolicLink() || st.ino !== creado.ino || st.dev !== creado.dev || readlinkSync(abs) !== op.target) {", new: "if (false) {" },
  { id: "e4-s8-registra-antes", file: "src/project.mjs", desc: "el borrado del enlace se registra antes de crearlo y borra lo ajeno si symlinkSync falla",
    old: "      symlinkSync(op.target, abs);\n      // El borrado se registra DESPUÉS", new: "      undo.push({ what: op.path, run: () => rmSync(abs, { force: true }) });\n      symlinkSync(op.target, abs);\n      // El borrado se registra DESPUÉS" },
  { id: "e4-s10-reserva-sin-validar", file: "src/external-activate.mjs", desc: "una reserva con nombre no canónico se lee y se muestra tal cual",
    old: "if (!isCanonicalId(id)) {", new: "if (false) {" },
  { id: "e4-s10-doctor-sin-sanear", file: "src/maintain.mjs", desc: "doctor imprime las líneas sin sanear",
    old: "return sanearDiagnostico(doctorSinSanear(cwd, opts));", new: "return doctorSinSanear(cwd, opts);" },
  { id: "e4-s11-grafia-equivalente", file: "src/links.mjs", desc: "un enlace escrito de otra forma ya no se reconoce como el esperado",
    old: "if (resolve(dir, texto) === resolve(dir, target)) return true;\n    return realpathSync(abs) === realpathSync(resolve(dir, target));", new: "return false;" },
  { id: "e4-s11-plan-promete-hermes", file: "src/external-cli.mjs", desc: "el plan promete Hermes aunque el destino esté bloqueado",
    old: "if (v.hermes.state === \"visible\" || v.hermes.state === \"create\") out.push(", new: "if (v.hermes.wanted) out.push(" },
  { id: "e4-s11-activa-sobre-bloqueado", file: "src/external-activate.mjs", desc: "la activación intenta crear el enlace aunque el destino esté bloqueado",
    old: "if (v.state === \"blocked\") { notes.push(v.note); continue; }", new: "if (false) { notes.push(v.note); continue; }" },
  { id: "e4-s11-applyops-grafia", file: "src/project.mjs", desc: "applyOps compara el texto del enlace en vez de su destino",
    old: "const same = sameLink(abs, op.target);", new: "const same = lstatSync(abs).isSymbolicLink() && readlinkSync(abs) === op.target;" },
  { id: "e4-q5-reinstall-del-cli", file: "bin/tk.mjs", desc: "el CLI no pasa --reinstall a tk skills add",
    old: "reinstall: values.reinstall,", new: "reinstall: false," },
  { id: "e4-q5-remove-sin-permiso-del-cli", file: "bin/tk.mjs", desc: "tk skills remove ignora --install y nunca borra",
    old: "removeSkill(cwd, id, { catalog, version: VERSION, consent: install.consent })", new: "removeSkill(cwd, id, { catalog, version: VERSION, consent: \"ninguno\" })" },
  { id: "e4-q5-remove-con-permiso-total", file: "bin/tk.mjs", desc: "tk skills remove borra siempre, también sin --install",
    old: "removeSkill(cwd, id, { catalog, version: VERSION, consent: install.consent })", new: "removeSkill(cwd, id, { catalog, version: VERSION, consent: \"todos\" })" },
  // ── TP-1218-E5: cierre de la tercera pasada (escritura atómica, rollback, inventario, doctor, enlaces)
  { id: "e5-1-restauracion-sin-modo", file: "src/external-cli.mjs", desc: "la restauración escribe el texto sin recuperar los bytes ni el modo original",
    old: "      writeAtomicExclusive(p, bytes);\n      chmodSync(p, mode);", new: "      writeAtomicExclusive(p, bytes.toString(\"utf8\"));" },
  { id: "e5-2-carpeta-sustituida-borrada", file: "src/project.mjs", desc: "el rollback borra una carpeta de applyOps aunque otro la sustituyera",
    old: "if (!st.isDirectory() || st.isSymbolicLink() || st.ino !== creada.ino || st.dev !== creada.dev) throw new Error(\"ya no es la carpeta que se creó: no se borra\");",
    new: "if (false) throw new Error(\"ya no es la carpeta que se creó: no se borra\");" },
  { id: "e5-3-snapshot-silencia-error", file: "src/external-cli.mjs", desc: "un fallo de lectura al copiar el inventario se trata como fichero ausente",
    old: "try { return { rel, bytes: readFileSync(p), mode: st.mode & 0o777 }; } catch (e) {\n      throw new Error(`no se puede tomar una copia fiable de ${rel} (${/** @type {any} */ (e).code ?? /** @type {any} */ (e).message})`, { cause: e });\n    }",
    new: "try { return { rel, bytes: readFileSync(p), mode: st.mode & 0o777 }; } catch { return { rel, bytes: null, mode: 0 }; }" },
  { id: "e5-4-global-normalizada-fuera", file: "src/maintain.mjs", desc: "una skill global por catálogo corregida de ámbito no se mete en globalAceptada",
    old: "      s.scope = cat;\n    }\n    // El ámbito ya está normalizado",
    new: "      s.scope = cat;\n      continue;\n    }\n    // El ámbito ya está normalizado" },
  { id: "e5-5-enlace-sin-registrar", file: "src/project.mjs", desc: "un enlace creado sin identidad confirmada no deja entrada y el rollback anuncia reversión completa",
    old: "        undo.push({ what: op.path, run: () => { throw new Error(\"no se pudo confirmar la identidad del enlace creado: no se borra\"); } });\n",
    new: "" },
  { id: "e5-6-linea-sin-escapar", file: "src/external-stage.mjs", desc: "sanitizeLine vuelve a dejar pasar saltos de línea y tabuladores",
    old: "return sanitizeOutput(String(text ?? \"\").replaceAll(\"\\n\", \"\\\\n\").replaceAll(\"\\t\", \"\\\\t\"), max);",
    new: "return sanitizeOutput(text, max);" },
  { id: "e5-7-claude-por-skill", file: "src/links.mjs", desc: "el plan no mira el enlace por skill cuando .claude/skills es una carpeta real",
    old: "if (proyecto && claudeRes.state === \"blocked\" && base) {",
    new: "if (false && base) {" },
  { id: "e5-7-destino-real", file: "src/links.mjs", desc: "sameLink acepta la grafía igual antes de mirar el destino real",
    old: "      if (realpathSync(abs) !== realpathSync(resolve(dir, target))) return false;\n",
    new: "" },
  { id: "e5-8-ancestro-sin-ruta-completa", file: "src/links.mjs", desc: "un ancestro enlazado cuenta como visible por el texto del enlace y no por la ruta final",
    old: "      let igual = final !== null && final === esperado;",
    new: "      let igual = false;\n      try { igual = resolve(dirname(cur), readlinkSync(cur)) === resolve(base, CANON); } catch { /* roto */ }" },
  { id: "e5-3-ausencia-como-error", file: "src/external-cli.mjs", desc: "un fichero ausente del inventario aborta como si no se pudiera leer",
    old: 'if (/** @type {any} */ (e).code === "ENOENT" || /** @type {any} */ (e).code === "ENOTDIR") return { rel, bytes: null, mode: 0 };', new: 'if (false) return { rel, bytes: null, mode: 0 };' },
  // ── TP-1218-E6: fichas de la revisión final (S11)
  { id: "e6-s11-inspeccion-solo-si-claude-destino", file: "src/links.mjs", desc: "el enlace por skill existente solo se mira si tk va a crear enlaces de Claude (con plugin se omite a Claude del plan)",
    old: "if (proyecto && claudeRes.state === \"blocked\" && base) {",
    new: "if (proyecto && claudeWanted && claudeRes.state === \"blocked\" && base) {" },
  { id: "e6-s11-alias-no-es-compartido", file: "src/external-cli.mjs", desc: "un .claude que es alias (via parent) vuelve a anunciarse como enlace compartido aunque no lo sea",
    old: "via: v.claude.shared ? `${comparte}${nota}`",
    new: "via: v.claude.shared || v.claude.via === \"parent\" ? `${comparte}${nota}`" },
  { id: "e6-s11-shared-todo-proyecto", file: "src/links.mjs", desc: "shared vuelve a ser true en todo proyecto aunque .claude sea un alias a otra carpeta",
    old: "const shared = !porSkill && (carpeta.state === \"visible\" || (proyecto && claudeRes.state === \"create\"));",
    new: "const shared = proyecto;" },
  { id: "e6-s11-shared-global-nunca", file: "src/links.mjs", desc: "shared no reconoce nunca un ~/.claude/skills global que sí es el enlace a ~/.agents/skills",
    old: "(carpeta.state === \"visible\" || (proyecto",
    new: "(false || (proyecto" },
  // ── TP-1218-E9: identidad de la carpeta del rollback fiable en Linux (reutilización de inodo)
  { id: "e9-nacimiento-ignorado", file: "src/project.mjs", desc: "el rollback da por suya una carpeta con el mismo inodo aunque haya nacido en otro instante",
    old: "    if (st.birthtimeNs !== creada.birthtimeNs) throw new Error(\"ya no es la carpeta que se creó (otra fecha de nacimiento, mismo inodo): no se borra\");\n",
    new: "" },
  { id: "e9-carpeta-no-se-sostiene", file: "src/project.mjs", desc: "applyOps no mantiene abierta la carpeta que creó y su inodo puede reutilizarse",
    old: "    fd = openSync(d, \"r\");\n", new: "    fd = openSync(\".\", \"r\");\n" },
  { id: "e9-carpeta-no-se-suelta", file: "src/project.mjs", desc: "applyOps deja abierto el descriptor de la carpeta que creó al terminar",
    old: "    for (const u of undo) u.close?.();\n", new: "    void undo;\n" },
  // TP-1218-TMPTK: el temporal de cada ejecución es propio y se borra.
  { id: "tmptk-envoltorio-no-borra", file: "scripts/con-temporal.mjs", desc: "el envoltorio deja la raíz de la ejecución en el temporal",
    old: "      try { borrarRaiz(raiz); } catch (e) { return falla(e); }\n",
    new: "      void raiz;\n" },
  { id: "tmptk-envoltorio-solo-tmpdir", file: "scripts/con-temporal.mjs", desc: "el entorno solo fija TMPDIR y deja TMP/TEMP del sistema",
    old: "{ ...env, TMPDIR: raiz, TMP: raiz, TEMP: raiz }", new: "{ ...env, TMPDIR: raiz }" },
  { id: "tmptk-envoltorio-no-reenvia-senal", file: "scripts/con-temporal.mjs", desc: "la señal no llega al hijo y solo el SIGKILL de rescate lo para",
    old: "        hijo?.kill(s);\n", new: "        void s;\n" },
  { id: "tmptk-borrar-cualquier-ruta", file: "scripts/con-temporal.mjs", desc: "borrarRaiz borra cualquier ruta, no solo raíces tk-run-*",
    old: "if (!raiz || !basename(raiz).startsWith(prefijo)) throw", new: "if (false) throw" },
  { id: "tmptk-sin-devolver-permisos", file: "scripts/con-temporal.mjs", desc: "una carpeta cerrada por un test impide borrar la raíz",
    old: "    devolverPermisos(raiz);\n", new: "" },
  { id: "tmptk-arnes-sin-raiz-propia", file: "test/mutaciones.mjs", desc: "cada ejecución de la suite del arnés usa el temporal del sistema",
    old: "    const hijo = spawn(process.execPath, [\"--test\", ...tests], { cwd: ROOT, env: entornoTemporal(raiz, env) });",
    new: "    const hijo = spawn(process.execPath, [\"--test\", ...tests], { cwd: ROOT, env });" },
  { id: "tmptk-arnes-no-borra-raiz", file: "test/mutaciones.mjs", desc: "el arnés deja la raíz de cada mutante sin borrar",
    old: "hijoActual = null; rutaRaiz = null;\n      try { borrarRaiz(raiz); }", new: "hijoActual = null; rutaRaiz = null;\n      try { void raiz; }" },
  // ── TP-1218-E8: el rollback trata ENOTDIR como ausencia (Node 22.20 en Linux lo lanza desde rmSync force)
  { id: "e8-rollback-enotdir-fallo", file: "src/project.mjs", desc: "el rollback vuelve a tratar ENOTDIR como un fallo de restauración",
    old: 'if (code !== "ENOENT" && code !== "ENOTDIR") throw e;', new: 'if (code !== "ENOENT") throw e;' },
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
// Cada ejecución de la suite tiene su raíz de temporal (TMPDIR/TMP/TEMP) y la borra al acabar:
// un mutante deja cientos de carpetas `toolkit-*`/`tk-*` y son más de 100 mutantes.
let hijoActual = null, rutaRaiz = null, terminando = false;
export function runSuite({ tests = TESTS, base = tmpdir(), env = process.env } = {}) {
  return new Promise((listo) => {
    const raiz = crearRaiz(base);
    rutaRaiz = raiz;
    const hijo = spawn(process.execPath, ["--test", ...tests], { cwd: ROOT, env: entornoTemporal(raiz, env) });
    hijoActual = hijo;
    let stdout = "", stderr = "";
    const acabar = (r) => {
      hijoActual = null; rutaRaiz = null;
      try { borrarRaiz(raiz); } catch (e) { r = { status: null, stdout, stderr: `${r.stderr}\nno se pudo borrar el temporal ${raiz}: ${e.message}` }; }
      if (!terminando) listo(r);
    };
    hijo.stdout.setEncoding("utf8").on("data", (d) => { stdout += d; });
    hijo.stderr.setEncoding("utf8").on("data", (d) => { stderr += d; });
    hijo.on("error", (e) => acabar({ status: null, stdout, stderr: `${stderr}${e.message}` }));
    hijo.on("close", (status) => acabar({ status, stdout, stderr }));
  });
}

// Una señal restaura el fichero mutado, detiene la suite en curso, borra su raíz y sale.
function cortar(codigo) {
  terminando = true;
  restaurar();
  const salir = () => { if (rutaRaiz) { try { borrarRaiz(rutaRaiz); } catch { /* ya no está */ } } process.exit(codigo); };
  if (!hijoActual) return salir();
  hijoActual.once("close", salir);
  hijoActual.kill("SIGTERM");
  setTimeout(() => hijoActual?.kill("SIGKILL"), 5000).unref();
}

async function main() {
  process.on("SIGINT", () => cortar(130));
  process.on("SIGTERM", () => cortar(143));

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

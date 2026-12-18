// Apoyo común de los tests de la instalación segura de externas (TP-1218-2A-A).
// Nada de aquí lanza un proceso: el runner falso escribe fixtures dentro del temporal simulado,
// y la huella, el lock y el commit que se comprueban después son los reales.
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { hashExternalDirV1 } from "../src/external-integrity.mjs";

export const SHA = "5a6667828c196eb777dd1dc55189464b6f08a333";
export const SHA2 = "9f1c7b3e5d2a48c6b0e1f7a39d84c25e6b7a0c13";
export const tmp = (p = "toolkit-ext-") => mkdtempSync(join(tmpdir(), p));

export const skillFiles = (id = "tdd") => [
  ["SKILL.md", `---\nname: ${id}\ndescription: prueba\n---\n\nContenido de ${id}.\n`],
  ["references/guia.md", "Referencia estática.\n"],
  ["scripts/ayuda.sh", "#!/bin/sh\necho ayuda\n", 0o755],
];

export function escribirArbol(dir, files) {
  for (const [rel, contenido, modo] of files) {
    const p = join(dir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, contenido);
    chmodSync(p, modo ?? 0o644);
  }
  return dir;
}

/** Entrada del catálogo con pins reales: la huella sale de los ficheros del fixture. */
export function entradaAprobada(o = /** @type {any} */ ({})) {
  const { id = "tdd", repo = "mattpocock/skills", scope = "proyecto", nivel = "opcional", revision = SHA, ruta, files = skillFiles(id) } = o;
  const dir = escribirArbol(tmp("toolkit-ext-ref-"), files);
  return {
    id, origen: "externa", modo: "automatica", repo, ruta: ruta ?? `skills/${id}/SKILL.md`, scope, nivel,
    revision, integridad: hashExternalDirV1(dir), licencia: "MIT", verificado: "2026-12-18",
  };
}

export const catalogoCon = (...entradas) => ({ version: 1, modules: {}, architectures: {}, skills: Object.fromEntries(entradas.map((e) => [e.id, e])) });

/**
 * Runner falso. Recibe la especificación del proceso (argv, cwd, env…) y prepara, dentro de
 * spec.cwd, lo que haría `skills add`: skills-lock.json y .agents/skills/<id>. Cada defecto se
 * puede provocar con una opción. `runner.calls` guarda todo lo que recibió.
 */
export function fakeRunner(entry, o = {}) {
  const calls = [];
  const runner = (spec) => {
    calls.push(spec);
    if (o.antes) o.antes(spec);
    if (o.error) return { status: null, signal: null, error: o.error, timedOut: false, stdout: "", stderr: "" };
    if (o.timedOut) return { status: null, signal: "SIGKILL", error: { code: "ETIMEDOUT", message: "spawnSync ETIMEDOUT" }, timedOut: true, stdout: "", stderr: "" };
    if (o.status) return { status: o.status, signal: null, error: null, timedOut: false, stdout: "", stderr: o.stderr ?? "fallo\n" };
    const work = spec.cwd;
    const nombre = o.dirName ?? entry.id;
    const skillDir = join(work, ".agents/skills", nombre);
    if (!o.sinSkill) escribirArbol(skillDir, o.files ?? skillFiles(entry.id));
    if (o.extraSkill) escribirArbol(join(work, ".agents/skills", o.extraSkill), skillFiles(o.extraSkill));
    if (o.extraDir) mkdirSync(join(work, o.extraDir), { recursive: true });
    if (o.extraFile) writeFileSync(join(work, o.extraFile), "x");
    const lockEntry = {
      source: o.source ?? entry.repo.toLowerCase(),
      ref: o.ref === undefined ? entry.revision : o.ref,
      commit: o.commit === undefined ? entry.revision : o.commit,
      skillPath: o.skillPath ?? entry.ruta,
      sourceType: o.sourceType ?? "github",
      computedHash: "abc",
    };
    if (o.commit === null) delete lockEntry.commit;
    if (o.ref === null) delete lockEntry.ref;
    let lock = { version: o.lockVersion ?? 2, skills: { [o.lockKey ?? entry.id]: lockEntry, ...(o.lockExtra ?? {}) } };
    if (o.lock) lock = o.lock(lock);
    if (!o.sinLock) writeFileSync(join(work, "skills-lock.json"), o.lockTexto ?? JSON.stringify(lock, null, 2));
    if (o.despues) o.despues(spec, skillDir);
    return { status: 0, signal: null, error: null, timedOut: false, stdout: "ok\n", stderr: "" };
  };
  runner.calls = calls;
  return runner;
}

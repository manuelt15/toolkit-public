// Ayudas compartidas de los tests de TP-1218-E2 (no acaba en .test.mjs: node --test no lo ejecuta).
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, readlinkSync, lstatSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const tmp = () => mkdtempSync(join(tmpdir(), "toolkit-e2-"));
export const CADENA = "CADENA-TESTIGO-E2-71c9";
// Corta a propósito: el mensaje de JSON.parse cita solo los primeros caracteres del texto.
export const CORTA = "ZQXV9";

/** Foto del árbol sin seguir enlaces: ruta relativa -> contenido, "<dir>" o "link:<destino>". */
export function arbol(dir) {
  /** @type {Record<string, string>} */
  const out = {};
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) out[relative(dir, p)] = `link:${readlinkSync(p)}`;
      else if (st.isDirectory()) { out[relative(dir, p)] = "<dir>"; walk(p); }
      else out[relative(dir, p)] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}

/** Proyecto mínimo de tk con lock válido. */
export function proyecto(lock = { toolkit: "0.3.0", arquitectura: "web", modulos: [], skills: [] }) {
  const cwd = tmp();
  writeFileSync(join(cwd, "toolkit.lock.json"), JSON.stringify(lock));
  writeFileSync(join(cwd, "AGENTS.md"), "# AGENTS\n\n## Este proyecto\nWeb de prueba\n");
  mkdirSync(join(cwd, "memory/handovers-archive"), { recursive: true });
  writeFileSync(join(cwd, "memory/pending.md"), "# Pendientes\n\n## ⏳ Abierto\n\n- Revisar cosas\n");
  writeFileSync(join(cwd, "memory/lessons.md"), "# Lecciones\n\n> intro\n\n## Lección uno\n");
  return cwd;
}

export const gitEn = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", ...args], { cwd, stdio: "ignore" });

export function gitleaksFalso(dir) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gitleaks"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return bin;
}

export function audit(denylist, bin, args, cwd) {
  const env = { ...process.env, TOOLKIT_DENYLIST: denylist, PATH: `${bin}:${process.env.PATH}`, GITHUB_ACTIONS: "" };
  return spawnSync("bash", [join(ROOT, "scripts/audit.sh"), ...args], { cwd, encoding: "utf8", env });
}

export function repoLimpio(dir) {
  const repo = join(dir, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  return repo;
}

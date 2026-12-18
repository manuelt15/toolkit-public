// Detección silenciosa antes de preguntar nada. Solo lee: nunca escribe ni usa la red.
// `home` y `cwd` se inyectan para que los tests no toquen el HOME real.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const AGENTS = {
  "claude-code": ".claude",
  codex: ".codex",
  "hermes-agent": ".hermes",
};

// Carpetas donde viven las skills globales de cada agente
const SKILL_DIRS = [".claude/skills", ".agents/skills", ".codex/skills", ".hermes/skills"];

const IGNORABLE = new Set([".DS_Store", ".git"]);

function isDir(p) {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

export function detectFolder(cwd) {
  const entries = existsSync(cwd) ? readdirSync(cwd) : [];
  return {
    empty: entries.every((e) => IGNORABLE.has(e)),
    git: existsSync(join(cwd, ".git")),
    packageJson: existsSync(join(cwd, "package.json")),
    toolkitLock: existsSync(join(cwd, "toolkit.lock.json")),
  };
}

export function detectAgents(home) {
  return Object.entries(AGENTS)
    .filter(([, dir]) => isDir(join(home, dir)))
    .map(([id]) => id);
}

// id de skill -> { dirs: ["~/.claude/skills", ...], broken?: [...], source: "owner/repo" | null }
// Una carpeta sin SKILL.md se cuenta igual: existe y doctor tiene que avisar de ella, no taparla.
export function detectGlobalSkills(home) {
  const found = {};
  for (const rel of SKILL_DIRS) {
    const dir = join(home, rel);
    if (!isDir(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (name.startsWith(".")) continue;
      const copy = join(dir, name);
      if (!isDir(copy)) continue; // statSync sigue enlaces
      const entry = (found[name] ??= { dirs: [], source: null });
      entry.dirs.push(`~/${rel}`);
      if (!existsSync(join(copy, "SKILL.md"))) (entry.broken ??= []).push(`~/${rel}`);
    }
  }
  // El lock de `npx skills` dice de qué repo salió cada una (y el commit, en los locks v2)
  try {
    const lock = JSON.parse(readFileSync(join(home, ".agents", ".skill-lock.json"), "utf8"));
    for (const [id, info] of Object.entries(lock.skills ?? {})) {
      if (!found[id]) continue;
      found[id].source = info.source ?? null;
      if (/^[0-9a-f]{40}$/.test(String(info.commit ?? ""))) found[id].commit = info.commit;
    }
  } catch { /* sin lock: no pasa nada */ }
  return found;
}

// ¿Hay al menos una copia usable? Una carpeta sin SKILL.md se reporta, pero no cuenta como instalada.
export const hasUsableCopy = (g) => Boolean(g && (g.dirs ?? []).some((rel) => !(g.broken ?? []).includes(rel)));

// Carpeta de la copia global de una skill (la primera instalada), para poder hashearla.
// Solo lee: no la modifica ni la mueve.
export function globalSkillDir(home, id) {
  if (!home) return null;
  for (const rel of SKILL_DIRS) {
    const dir = join(home, rel, id);
    if (existsSync(join(dir, "SKILL.md"))) return dir;
  }
  return null;
}

export function detect({ home, cwd }) {
  return {
    node: process.versions.node,
    folder: detectFolder(cwd),
    agents: detectAgents(home),
    globalSkills: detectGlobalSkills(home),
  };
}

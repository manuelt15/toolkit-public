// TP-1218-2A-C: en proyectos con el módulo next-react, tk recuerda que Next 16.3+ ya trae sus pautas
// para agentes y que no hay skill que instalar. Se comprueba el comportamiento: el plan que enseña
// execute() y el AGENTS.md que escribe, no el texto del fuente.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { configFromFlags, execute } from "../src/new.mjs";
import { agentsMd } from "../src/project.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo", "catalog.json"), "utf8"));
const ROOTS = { root: ROOT, version: "0.0.0-test", tkBin: "/opt/tk/bin/tk" };
const det = { agents: ["claude-code", "codex", "hermes-agent"], globalSkills: {} };
const who = { chosen: { label: "global", name: "Test", email: "test@example.org" }, reason: "única identidad detectada" };
const config = (preset) => configFromFlags(catalog, { preset, modules: [], options: preset === "saas" ? { datos: "turso" } : {}, skills: [], alsoInProject: [], description: "Web de prueba", design: { kind: "reference" } }, det, who);
const plan = (cfg) => {
  const lines = [];
  execute(cfg, catalog, { cwd: mkdtempSync(join(tmpdir(), "tk-next-")), ...ROOTS, dryRun: true, log: (l) => lines.push(l) });
  return lines.join("\n");
};

test("el plan de un proyecto con next-react recuerda que Next 16.3+ trae sus pautas y que no hay skill que instalar", () => {
  const cfg = config("landing");
  assert.ok(cfg.modules.includes("next-react"));
  const out = plan(cfg);
  assert.match(out, /Next 16\.3/);
  assert.match(out, /next dev/);
  assert.match(out, /AGENTS\.md/);
  assert.match(out, /no hay (ninguna )?skill que instalar/i);
});

test("el AGENTS.md generado lleva el mismo recordatorio, sin raya larga", () => {
  const md = agentsMd(config("landing"), catalog, "0.0.0-test");
  assert.match(md, /Next 16\.3/);
  assert.match(md, /next dev/);
  assert.match(md, /no hay (ninguna )?skill que instalar/i);
  const bloque = md.split("\n").filter((l) => /Next/.test(l)).join("\n");
  assert.doesNotMatch(bloque, /—/);
});

test("sin el módulo next-react no hay recordatorio ni en el plan ni en el AGENTS.md", () => {
  const cfg = config("landing");
  cfg.modules = cfg.modules.filter((m) => m !== "next-react");
  cfg.skills = cfg.skills.filter((s) => s.id !== "vercel-react-best-practices");
  assert.doesNotMatch(plan(cfg), /Next 16\.3/);
  assert.doesNotMatch(agentsMd(cfg, catalog, "0.0.0-test"), /Next 16\.3/);
});

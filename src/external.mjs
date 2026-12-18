// Comandos de terceros para las skills externas. Se enseñan siempre, pero tk no los ejecuta:
// son instalación manual hasta que haya un commit y una huella aprobados (ver installApproved).
// Los plugins de Claude tampoco: quedan como paso manual, porque algunos piden antes añadir su marketplace.
import { spawnSync } from "node:child_process";

// Solo agentes conocidos: la lista puede venir de un lock que viaja con un repo ajeno
export const AGENT_IDS = ["claude-code", "codex", "hermes-agent"];
export const knownAgents = (agents) => (agents ?? []).filter((a) => AGENT_IDS.includes(a));
const agentFlags = (agents) => agents.flatMap((a) => ["-a", a]);

/**
 * @param skills  [{ id, scope, usarGlobal }]  lo elegido para el proyecto
 * @param agents  agentes detectados (claude-code, codex, hermes-agent)
 * @returns [{ id, kind: "run"|"manual", argv?, text, obligatoria }]
 */
export function externalSteps(catalog, skills, agentsIn) {
  const steps = [];
  const agents = knownAgents(agentsIn);
  for (const sel of skills) {
    if (!Object.hasOwn(catalog.skills, sel.id)) continue;
    const s = catalog.skills[sel.id];
    if (s.origen !== "externa" || sel.usarGlobal) continue;
    const obligatoria = s.nivel === "obligatoria";
    const runnable = typeof s.instalar === "string" && s.instalar.startsWith("npx skills add ");
    let targets = agents;
    if (s.plugin_claude && agents.includes("claude-code")) {
      steps.push({ id: s.id, kind: "manual", obligatoria, text: `En Claude Code: /plugin install ${s.plugin_claude} (si pide marketplace, ver docs/toolkit/modulos)` });
      targets = agents.filter((a) => a !== "claude-code");
    }
    if (!targets.length) continue;
    if (!s.instalar) continue; // solo existe como plugin de Claude (security-guidance)
    if (!runnable) {
      steps.push({ id: s.id, kind: "manual", obligatoria, text: s.instalar ? s.instalar.replace("{agentes}", agentFlags(targets).join(" ")) : `Ver ${s.repo}` });
      continue;
    }
    const argv = s.instalar.split(" ").flatMap((t) => (t === "{agentes}" ? agentFlags(targets) : [t]));
    argv.push("-y");
    steps.push({ id: s.id, kind: "run", obligatoria, global: s.scope === "global", aviso: s.aviso ?? null, argv, text: argv.join(" ") });
  }
  return steps;
}

/** Ejecuta los pasos run que ya traen la aprobación. `runner` se inyecta en los tests. */
export function runSteps(steps, { cwd, runner = defaultRunner }) {
  return steps.filter((s) => s.kind === "run").map((s) => {
    console.log(`  → ejecutando: ${s.argv.join(" ")}`); // siempre se ve el comando completo antes
    return { ...s, ok: runner(s.argv, cwd) };
  });
}

// Fase 1: ningún instalador de terceros está aprobado (la fase 2 enchufa aquí commit y huella).
export function installApproved(step) {
  void step;
  return false;
}

/** Único camino por el que tk ejecuta la instalación de una externa: solo pasos aprobados. */
export const runApproved = (steps, opts) => runSteps(steps.filter((s) => s.kind === "run" && installApproved(s)), opts);

function defaultRunner(argv, cwd) {
  // node --test define NODE_TEST_CONTEXT en los procesos de test: ahí nunca se lanza nada de verdad
  if (process.env.NODE_TEST_CONTEXT) throw new Error(`tk no ejecuta instaladores bajo los tests (${argv.join(" ")}): inyecta un runner`);
  const r = spawnSync(argv[0], argv.slice(1), { cwd, stdio: "inherit" });
  return r.status === 0;
}

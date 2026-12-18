// Enlaces de visibilidad de una skill externa (Claude Code y Hermes): UNA sola inspección que comparten el plan que se
// enseña antes del consentimiento (external-cli.mjs), la activación (external-activate.mjs) y el montaje de proyectos
// (project.mjs). Cada destino queda en uno de cuatro estados:
//   visible  ya está: el enlace esperado (aunque esté escrito de otra forma) o una carpeta que ya apunta a .agents/skills
//   create   no existe y tk lo creará
//   blocked  hay algo que no es el enlace esperado o un ancestro que no es una carpeta real: tk no lo toca
//   absent   no existe y tk no lo va a crear (el agente no es destino)
// No escribe nada. Solo importa de node: no puede haber ciclos con project.mjs.
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { join, dirname, relative, resolve } from "node:path";

export const CANON = ".agents/skills";

const lst = (p) => { try { return lstatSync(p); } catch { return null; } };

/** ¿`abs` es un enlace simbólico que apunta a `target`, aunque esté escrito de otra forma (barra final, ./, ruta absoluta)? */
export function sameLink(abs, target) {
  try {
    if (!lstatSync(abs).isSymbolicLink()) return false;
    const texto = readlinkSync(abs);
    const dir = dirname(abs);
    // Si los dos existen manda la ruta real: una grafía igual puede esconder otro destino por un ancestro enlazado.
    try {
      if (realpathSync(abs) !== realpathSync(resolve(dir, target))) return false;
    } catch { /* enlace roto o destino aún inexistente: se compara la grafía */ }
    if (texto === target) return true;
    if (resolve(dir, texto) === resolve(dir, target)) return true;
    return realpathSync(abs) === realpathSync(resolve(dir, target));
  } catch { return false; }
}

/** Enlaces que tk crea para una skill según los agentes autorizados. */
export function linkPlan(scope, id, agents) {
  const plan = [];
  if (scope === "proyecto") {
    if (agents.includes("claude-code")) plan.push({ rel: ".claude/skills", target: "../.agents/skills", shared: true });
    if (agents.includes("hermes-agent")) plan.push({ rel: `.hermes/skills/${id}`, target: `../../.agents/skills/${id}` });
  } else {
    if (agents.includes("claude-code")) plan.push({ rel: `.claude/skills/${id}`, target: `../../.agents/skills/${id}` });
    if (agents.includes("hermes-agent")) plan.push({ rel: `.hermes/skills/${id}`, target: `../../.agents/skills/${id}` });
  }
  return plan;
}

/**
 * Mira un destino sin escribir nada.
 * @param {string | null | undefined} base  proyecto o HOME; sin él no hay nada que mirar (se asume que tk lo creará si es destino)
 * @param {{ rel: string, target: string, shared?: boolean }} c
 * @param {boolean} wanted  ¿lo creará tk si falta?
 * @returns {{ state: "visible" | "create" | "blocked" | "absent", via: "own" | "parent", note: string }}
 */
export function inspectLink(base, c, wanted) {
  const falta = /** @type {{ state: "visible" | "create" | "blocked" | "absent", via: "own" | "parent", note: string }} */ ({ state: wanted ? "create" : "absent", via: "own", note: "" });
  if (!base) return falta;
  const abs = join(base, c.rel);
  const parts = relative(base, dirname(abs)).split("/").filter(Boolean);
  let cur = base;
  for (const [i, part] of parts.entries()) {
    cur = join(cur, part);
    const st = lst(cur);
    if (!st) return falta; // desde aquí no existe nada: tk lo creará si es destino
    const nombre = relative(base, cur);
    if (st.isSymbolicLink()) {
      // Un ancestro (o la propia carpeta de skills) enlazado solo hace visible al agente si la ruta COMPLETA final
      // acaba donde debía caer el enlace esperado (.agents/skills o .agents/skills/<id>), no por el texto del enlace.
      const esperado = resolve(base, dirname(c.rel), c.target);
      const resto = relative(cur, abs);
      let final = null;
      try { final = resolve(dirname(cur), readlinkSync(cur), resto); } catch { /* enlace ilegible */ }
      let igual = final !== null && final === esperado;
      if (!igual) { try { igual = realpathSync(abs) === realpathSync(esperado); } catch { /* destino aún inexistente */ } }
      if (igual) return { state: "visible", via: "parent", note: `${nombre} ya apunta a ${CANON}: la skill es visible sin enlace propio.` };
      if (i === parts.length - 1) return { state: "blocked", via: "own", note: `${nombre} es un enlace ajeno: no se crea ${c.rel}.` };
      return { state: "blocked", via: "own", note: `${c.rel}: ${nombre} no es una carpeta real; no se crea el enlace.` };
    }
    if (!st.isDirectory()) return { state: "blocked", via: "own", note: `${c.rel}: ${nombre} no es una carpeta real; no se crea el enlace.` };
  }
  const st = lst(abs);
  if (!st) return falta;
  if (sameLink(abs, c.target)) return { state: "visible", via: "own", note: "" };
  return { state: "blocked", via: "own", note: `${c.rel} ya existe y no es el enlace esperado a ${c.target}: no se toca${c.shared ? "; Claude no verá esta skill por ahí" : ""}.` };
}

/**
 * Inspección de los dos destinos que dependen de tk (Claude y Hermes) para una skill.
 * @param {{ scope: string, id: string, targets?: string[], base?: string | null, newProject?: boolean }} o
 *   targets: agentes a los que tk enlaza; newProject: `tk new` va a crear .claude/skills aunque aún no exista
 * @returns {{ claude: ReturnType<typeof inspectLink> & { shared: boolean, wanted: boolean, rel: string }, hermes: ReturnType<typeof inspectLink> & { wanted: boolean, rel: string } }}
 */
export function inspectLinks({ scope, id, targets = [], base = null, newProject = false }) {
  const proyecto = scope === "proyecto";
  const claudeWanted = targets.includes("claude-code") || (proyecto && newProject);
  const claude = { rel: proyecto ? ".claude/skills" : `.claude/skills/${id}`, target: proyecto ? "../.agents/skills" : `../../.agents/skills/${id}`, shared: proyecto };
  const hermes = { rel: `.hermes/skills/${id}`, target: `../../.agents/skills/${id}` };
  const hermesWanted = targets.includes("hermes-agent");
  let claudeRes = inspectLink(base, claude, claudeWanted);
  // En un proyecto, .claude/skills puede ser una carpeta real con un enlace válido por skill: también hace visible a Claude.
  // Es solo una comprobación de lo que YA existe: no depende de que tk vaya a crear enlaces de Claude (con plugin no los crea).
  let porSkill = false;
  if (proyecto && claudeRes.state === "blocked" && base) {
    const v = inspectLink(base, { rel: `.claude/skills/${id}`, target: `../../.agents/skills/${id}` }, claudeWanted);
    if (v.state === "visible") { claudeRes = { ...v, note: v.note || `.claude/skills/${id} ya apunta a .agents/skills/${id}: la skill es visible sin enlace compartido.` }; porSkill = true; }
  }
  // `shared` dice la realidad: la carpeta de skills de Claude ES el enlace a la canónica (cualquier grafía equivalente), o
  // tk la va a crear como tal (solo proyecto). Un alias a otra carpeta o una carpeta real con enlace por skill no lo son.
  const carpeta = inspectLink(base, { rel: ".claude/skills", target: "../.agents/skills" }, false);
  const shared = !porSkill && (carpeta.state === "visible" || (proyecto && claudeRes.state === "create"));
  return {
    claude: { ...claudeRes, shared, wanted: claudeWanted, rel: porSkill ? `.claude/skills/${id}` : claude.rel },
    hermes: { ...inspectLink(base, hermes, hermesWanted), wanted: hermesWanted, rel: hermes.rel },
  };
}

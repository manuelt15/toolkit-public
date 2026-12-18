// TP-1218-2A-C: las 6 skills que el CISO no aprueba para instalación automática pasan a manuales. tk las
// recomienda y no las instala, pero enseña su aviso junto al comando manual, también cuando en Claude el
// paso es un plugin.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { externalSteps } from "../src/external.mjs";
import { formatPlan } from "../src/external-cli.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo/catalog.json"), "utf8"));
const NUEVAS = ["neon-postgres", "resend", "security-audit", "shadcn", "systematic-debugging", "turso-db"];
const cuenta = (texto, trozo) => texto.split(trozo).length - 1;

test("el plan enseña el aviso del CISO de cada manual nueva, una sola vez, junto a su paso manual", () => {
  for (const agentes of [["claude-code", "codex"], ["claude-code"], ["codex"]]) {
    const steps = externalSteps(catalog, NUEVAS.map((id) => ({ id })), agentes);
    assert.ok(steps.length > 0 && steps.every((s) => s.kind === "manual"), "ninguna de las 6 es ejecutable");
    const plan = formatPlan(steps, { consent: "todos" }).join("\n");
    for (const id of NUEVAS) {
      const aviso = catalog.skills[id].aviso;
      assert.equal(cuenta(plan, `aviso de ${id}: ${aviso}`), 1, `${id} con ${agentes.join("+")}`);
    }
  }
});

test("una manual de siempre sin aviso no inventa ninguno", () => {
  const plan = formatPlan(externalSteps(catalog, [{ id: "stripe" }], ["codex"]), { consent: "todos" }).join("\n");
  assert.doesNotMatch(plan, /aviso de/);
});

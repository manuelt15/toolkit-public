// Encierra el temporal: ni `npm test` ni el arnés de mutaciones dejan carpetas en el temporal del
// sistema. Se mide contra un temporal de pega (sandbox), no contra el real, para que el resultado
// no dependa de lo que haga otro proceso del Mac a la vez.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, chmodSync, lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { runSuite } from "./mutaciones.mjs";
import { crearRaiz, borrarRaiz } from "../scripts/con-temporal.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENVOLTORIO = join(ROOT, "scripts/con-temporal.mjs");
const FIXTURE = join(ROOT, "test/temporal-fixture.mjs");
// Dentro de `node --test` el hijo hereda NODE_TEST_CONTEXT y un `node --test` anidado no ejecutaría nada.
const ENV = { ...process.env };
delete ENV.NODE_TEST_CONTEXT;

const sandboxes = [];
const sandbox = () => { const d = mkdtempSync(join(tmpdir(), "tk-sandbox-")); sandboxes.push(d); return d; };
const sucias = (d) => readdirSync(d).filter((n) => /^(toolkit|tk)-/.test(n));
// El sandbox de un caso sin envoltorio tiene carpetas cerradas: se abren para poder borrarlas.
const abrir = (p) => {
  let st; try { st = lstatSync(p); } catch { return; }
  if (!st.isDirectory()) return;
  chmodSync(p, 0o700);
  for (const n of readdirSync(p)) abrir(join(p, n));
};
after(() => {
  for (const d of sandboxes) { abrir(d); rmSync(d, { recursive: true, force: true }); }
});

test("control: sin envoltorio los tests dejan carpetas toolkit-*/tk-* en el temporal", () => {
  const sb = sandbox();
  const r = spawnSync(process.execPath, ["--test", FIXTURE], { env: { ...ENV, TMPDIR: sb }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(sucias(sb).map((n) => n.replace(/[A-Za-z0-9]{6}$/, "")).sort(), ["tk-fix-", "toolkit-fix-"]);
});

test("con el envoltorio el temporal queda sin una sola entrada nueva", () => {
  const sb = sandbox();
  const r = spawnSync(process.execPath, [ENVOLTORIO, process.execPath, "--test", FIXTURE], { env: { ...ENV, TMPDIR: sb }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(readdirSync(sb), [], "ni toolkit-*, ni tk-*, ni la raíz tk-run-*");
});

test("el comando ve TMPDIR, TMP y TEMP dentro de la raíz de la ejecución", () => {
  const sb = sandbox();
  const r = spawnSync(process.execPath, [ENVOLTORIO, process.execPath, "-e", "console.log([process.env.TMPDIR, process.env.TMP, process.env.TEMP].join('\\n'))"], { env: { ...ENV, TMPDIR: sb }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const [a, b, c] = r.stdout.trim().split("\n");
  assert.ok(a.includes("/tk-run-"), a);
  assert.equal(a, b);
  assert.equal(a, c);
  assert.deepEqual(readdirSync(sb), []);
});

test("un comando que falla devuelve su código y también se limpia", () => {
  const sb = sandbox();
  const r = spawnSync(process.execPath, [ENVOLTORIO, process.execPath, "--test", FIXTURE], { env: { ...ENV, TMPDIR: sb, FIXTURE_FALLA: "1" }, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.deepEqual(readdirSync(sb), []);
  const sin = spawnSync(process.execPath, [ENVOLTORIO], { encoding: "utf8" });
  assert.equal(sin.status, 2, "sin comando no hay nada que ejecutar");
});

for (const senal of /** @type {NodeJS.Signals[]} */ (["SIGINT", "SIGTERM"])) {
  test(`${senal} al envoltorio: se reenvía al hijo y la raíz desaparece`, async () => {
    const sb = sandbox();
    const hijo = spawn(process.execPath, [ENVOLTORIO, process.execPath, "--test", FIXTURE], { env: { ...ENV, TMPDIR: sb, FIXTURE_ESPERA: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let salida = "";
    hijo.stdout.setEncoding("utf8").on("data", (d) => { salida += d; });
    const cierre = new Promise((res) => hijo.on("close", (codigo, s) => res({ codigo, s })));
    const limite = Date.now() + 20000;
    while (!salida.includes("listo") && Date.now() < limite) await new Promise((r) => setTimeout(r, 50));
    assert.ok(salida.includes("listo"), `el fixture no llegó a ensuciar el temporal: ${salida}`);
    assert.ok(readdirSync(sb).some((n) => n.startsWith("tk-run-")), "la raíz existe mientras corre");
    hijo.kill(senal);
    const t0 = Date.now();
    const { codigo, s } = await cierre;
    assert.ok(Date.now() - t0 < 3000, "la señal llega al hijo: no se espera al SIGKILL de rescate");
    assert.equal(s, null, "el envoltorio sale por su cuenta, no muerto por la señal");
    assert.notEqual(codigo, 0);
    assert.deepEqual(readdirSync(sb), []);
  });
}

test("borrarRaiz solo borra raíces tk-run-*", () => {
  const sb = sandbox();
  assert.throws(() => borrarRaiz(sb), /no es una raíz/);
  const raiz = crearRaiz(sb);
  borrarRaiz(raiz);
  assert.deepEqual(readdirSync(sb), []);
});

test("el arnés de mutaciones da a cada ejecución de la suite su raíz y la borra", async () => {
  const sb = sandbox();
  for (let i = 0; i < 2; i++) {
    const r = await runSuite({ tests: [FIXTURE], base: sb, env: ENV });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.includes(`TMPDIR_DEL_TEST=${realpathSync(sb)}/tk-run-`), `el test usa la raíz de la ejecución: ${r.stdout}`);
    assert.deepEqual(readdirSync(sb), [], `ejecución ${i + 1}`);
  }
});

test("npm test y npm run mutaciones pasan por el envoltorio", () => {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.match(scripts.test, /^node scripts\/con-temporal\.mjs node --test test\/\*\.test\.mjs$/);
  assert.match(scripts.mutaciones, /^node scripts\/con-temporal\.mjs node test\/mutaciones\.mjs$/);
});

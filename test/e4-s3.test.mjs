// TP-1218-E4 S3: el git que ejecuta el instalador solo habla HTTPS, también el que lanza él mismo (submodulos) y
// aunque el llamador intente ampliar GIT_ALLOW_PROTOCOL. skills 1.11.0 (dist/_chunks/git.mjs l.173-174, 266-274, 727)
// pisa GIT_ALLOW_PROTOCOL con https:http:ssh:git, así que el filtro tiene que estar en el `git` que ve su PATH.
// Sin red: el git falso solo registra; el real se prueba con destinos que la política rechaza antes de conectar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync, lstatSync, chmodSync, mkdirSync } from "node:fs";
import { spawnSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createHttps } from "node:https";
import { join } from "node:path";
import * as stage from "../src/external-stage.mjs";
import { tmp, entradaAprobada, fakeRunner } from "./external-fixtures.mjs";

const PERMISIVO = "https:http:ssh:git";
const gitReal = stage.findGit();

/** git de mentira: deja en MARCA el entorno que recibe y sus argumentos. */
function gitFalso() {
  const dir = tmp("toolkit-e4-sistema-");
  const marca = join(dir, "MARCA");
  writeFileSync(join(dir, "git"), `#!/bin/sh\n{ echo "ALLOW=$GIT_ALLOW_PROTOCOL"; echo "FROMUSER=$GIT_PROTOCOL_FROM_USER"; echo "ARGS=$*"; } > '${marca}'\n`);
  chmodSync(join(dir, "git"), 0o755);
  return { dir, marca, git: join(dir, "git") };
}
const envLlamador = (extra = {}) => ({ PATH: "/usr/bin:/bin", GIT_ALLOW_PROTOCOL: PERMISIVO, GIT_PROTOCOL_FROM_USER: "1", ...extra });

test("S3: el envoltorio de git impone GIT_ALLOW_PROTOCOL=https y GIT_PROTOCOL_FROM_USER=0 aunque el llamador pida https:http:ssh:git", () => {
  const f = gitFalso();
  const bin = tmp("toolkit-e4-bin-");
  stage.writeGitWrapper(bin, f.git);
  const r = spawnSync(join(bin, "git"), ["clone", "x"], { env: envLlamador(), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(f.marca, "utf8"), "ALLOW=https\nFROMUSER=0\nARGS=clone x\n");
});

test("S3: el envoltorio también exporta la política cuando el llamador no trae ninguna de las dos variables", () => {
  const f = gitFalso();
  const bin = tmp("toolkit-e4-bin-");
  stage.writeGitWrapper(bin, f.git);
  const r = spawnSync(join(bin, "git"), ["fetch"], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(f.marca, "utf8"), "ALLOW=https\nFROMUSER=0\nARGS=fetch\n");
});

test("S3: el envoltorio es un fichero ejecutable propio (no un enlace al git del sistema) y la ruta del git real va entre comillas", () => {
  const f = gitFalso();
  const bin = tmp("toolkit-e4-bin-");
  stage.writeGitWrapper(bin, f.git);
  const st = lstatSync(join(bin, "git"));
  assert.ok(st.isFile() && !st.isSymbolicLink(), "fichero regular");
  assert.equal(st.mode & 0o777, 0o755);
  // una ruta rara no se interpreta como shell
  const raro = tmp("toolkit-e4-raro-");
  const dirRaro = join(raro, "a b'c$(touch PWNED)");
  mkdirSync(dirRaro);
  writeFileSync(join(dirRaro, "git"), `#!/bin/sh\necho ok > '${join(raro, "OK")}'\n`);
  chmodSync(join(dirRaro, "git"), 0o755);
  const bin2 = tmp("toolkit-e4-bin-");
  stage.writeGitWrapper(bin2, join(dirRaro, "git"));
  const r = spawnSync(join(bin2, "git"), [], { env: envLlamador(), encoding: "utf8", cwd: raro });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(raro, "OK")));
  assert.ok(!existsSync(join(raro, "PWNED")), "la ruta no se ejecutó como comando");
});

test("S3: el git del PATH del instalador (el que prepara tk) es el envoltorio y recibe la política", () => {
  const f = gitFalso();
  const entry = entradaAprobada();
  const runner = fakeRunner(entry, {});
  const r = stage.stageExternal(entry, { runner, tmpBase: tmp("toolkit-e4-base-"), cwd: tmp("toolkit-e4-cwd-"), systemPath: [f.dir] });
  assert.equal(r.ok, true, r.reason);
  const env = runner.calls[0].env;
  const st = lstatSync(join(r.root, "bin/git"));
  assert.ok(st.isFile() && !st.isSymbolicLink());
  const run = spawnSync(join(r.root, "bin/git"), ["submodule", "update"], { env: { ...env, GIT_ALLOW_PROTOCOL: PERMISIVO, GIT_PROTOCOL_FROM_USER: "1" }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(readFileSync(f.marca, "utf8"), /^ALLOW=https\nFROMUSER=0\nARGS=submodule update\n$/);
  r.cleanup();
});

const conGitReal = { skip: !gitReal };
const viaEnvoltorio = (args, extraEnv = {}) => {
  const bin = tmp("toolkit-e4-bin-");
  stage.writeGitWrapper(bin, /** @type {string} */ (gitReal));
  return spawnSync(join(bin, "git"), args, { env: { ...envLlamador(), HOME: bin, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", ...extraEnv }, encoding: "utf8", timeout: 20000 });
};

for (const url of ["git://127.0.0.1:1/x", "http://127.0.0.1:1/x", "ssh://127.0.0.1:1/x", "file:///no/existe/x"]) {
  test(`S3: con el git real, ${url.split(":")[0]}:// lo rechaza la política (transport not allowed), no la conexión`, conGitReal, () => {
    const r = viaEnvoltorio(["ls-remote", url]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /transport '[a-z]+' not allowed/, r.stderr);
    assert.doesNotMatch(r.stderr, /refused|Could not connect|Connection/i);
  });
}

test("S3: ni una configuración del llamador (GIT_CONFIG_*) que declare protocol.git.allow=always abre git://", conGitReal, () => {
  const r = viaEnvoltorio(["ls-remote", "git://127.0.0.1:1/x"], { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "protocol.git.allow", GIT_CONFIG_VALUE_0: "always", GIT_CONFIG_KEY_1: "protocol.allow", GIT_CONFIG_VALUE_1: "always" });
  assert.match(r.stderr, /transport 'git' not allowed/, r.stderr);
});

// Redirección de HTTPS a HTTP: dos servidores en 127.0.0.1 (sin salir de la máquina). El control demuestra que el test
// ve la redirección cuando la política la permite; con el envoltorio, el servidor http no recibe ni una petición.
test("S3: una redirección de https a http se rechaza por política: el servidor http no recibe ninguna petición", { skip: !gitReal || spawnSync("openssl", ["version"]).status !== 0 }, async () => {
  const dir = tmp("toolkit-e4-tls-");
  const cert = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "1", "-subj", "/CN=127.0.0.1"], { encoding: "utf8" });
  assert.equal(cert.status, 0, cert.stderr);
  let hitsHttp = 0;
  const http = createServer((_q, s) => { hitsHttp++; s.statusCode = 404; s.end("no"); });
  await new Promise((ok) => http.listen(0, "127.0.0.1", () => ok(undefined)));
  const puertoHttp = /** @type {any} */ (http.address()).port;
  const https = createHttps({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (_q, s) => { s.statusCode = 302; s.setHeader("Location", `http://127.0.0.1:${puertoHttp}/x/info/refs`); s.end(); });
  await new Promise((ok) => https.listen(0, "127.0.0.1", () => ok(undefined)));
  const url = `https://127.0.0.1:${/** @type {any} */ (https.address()).port}/x`;
  const bin = tmp("toolkit-e4-bin-");
  stage.writeGitWrapper(bin, /** @type {string} */ (gitReal));
  const lanza = (git, env) => new Promise((ok) => {
    const p = spawn(git, ["ls-remote", url], { env: { HOME: bin, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_SSL_NO_VERIFY: "1", PATH: "/usr/bin:/bin", ...env } });
    let err = ""; p.stderr.on("data", (d) => { err += d; }); p.on("close", (code) => ok({ code, err }));
  });
  try {
    await lanza(/** @type {string} */ (gitReal), { GIT_ALLOW_PROTOCOL: "https:http" });
    assert.ok(hitsHttp >= 1, "control: con http permitido, git sigue la redirección");
    hitsHttp = 0;
    const r = /** @type {any} */ (await lanza(join(bin, "git"), { GIT_ALLOW_PROTOCOL: PERMISIVO, GIT_PROTOCOL_FROM_USER: "1" }));
    assert.notEqual(r.code, 0);
    assert.equal(hitsHttp, 0, `git siguió la redirección a http: ${r.err}`);
  } finally { http.close(); https.close(); }
});

test("S3: los procesos hijos de git (los que lanzan los submodulos) heredan la política", conGitReal, () => {
  const r = viaEnvoltorio(["-c", "alias.hijo=!echo ALLOW=$GIT_ALLOW_PROTOCOL FROMUSER=$GIT_PROTOCOL_FROM_USER", "hijo"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "ALLOW=https FROMUSER=0");
});

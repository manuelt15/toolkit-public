// Huella completa de las skills externas (sha256-v1) y validación de los metadatos del catálogo.
// Es independiente de hashDir (src/project.mjs), que sigue siendo la huella corta de las propias:
// una huella de 16 hex sirve para detectar ediciones locales, no como raíz de confianza para
// contenido que viene de fuera. Este módulo no escribe nada y no ejecuta nada.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const LIMITS = Object.freeze({ maxDepth: 32, maxFiles: 2000, maxBytes: 50 * 1024 * 1024 });
export const FINGERPRINT_PREFIX = "sha256-v1-";
const DOMAIN = "tk-external-v1\0";

export class ExternalIntegrityError extends Error {
  /** @param {string} code  "structure" (árbol no admitido) | "integrity" (no coincide con lo aprobado) */
  constructor(message, code = "structure") {
    super(message);
    this.name = "ExternalIntegrityError";
    this.code = code;
  }
}
const bad = (msg) => new ExternalIntegrityError(msg, "structure");

// ── validadores de metadatos (los comparte build-catalog y la ejecución) ─────

// Un valor con pocos símbolos distintos es un marcador (0000…, aaaa…, deadbeef…), no un hash real.
const lowEntropy = (hex, min) => new Set(hex).size < min;
const MARCADORES_SHA = ["0123456789abcdef0123456789abcdef01234567", "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef", "cafebabecafebabecafebabecafebabecafebabe"];

export const isFullSha = (s) => typeof s === "string" && /^[0-9a-f]{40}$/.test(s) && !lowEntropy(s, 6) && !MARCADORES_SHA.includes(s) && !/^(.{1,20})\1+$/.test(s);
export const isValidFingerprint = (s) => typeof s === "string" && /^sha256-v1-[0-9a-f]{64}$/.test(s) && !lowEntropy(s.slice(FINGERPRINT_PREFIX.length), 8);
export const isGithubRepo = (s) => typeof s === "string"
  && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/.test(s)
  && !["." , ".."].includes(s.split("/")[1]);
export const isCanonicalId = (s) => typeof s === "string" && s.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)
  && !["constructor", "prototype", "proto", "default"].includes(s);
const hasControl = (s) => { for (const ch of s) { const c = ch.codePointAt(0); if (c < 0x20 || c === 0x7f) return true; } return false; };
export function isSafeSkillPath(s) {
  if (typeof s !== "string" || !s || s.length > 300) return false;
  if (s.startsWith("/") || s.includes("\\") || hasControl(s)) return false;
  const parts = s.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return false;
  return parts.at(-1) === "SKILL.md";
}

const TIENE = (o, k) => o[k] !== undefined && o[k] !== null;
const MANUAL_PROHIBIDO = ["revision", "integridad", "ruta"];
const EXTERNO_PROHIBIDO_EN_PROPIA = ["modo", "revision", "integridad", "ruta", "motivo_manual", "repo", "instalar"];

/**
 * Valida la parte "de instalación externa" de una entrada del catálogo.
 * @returns {{ errors: string[], warnings: string[], complete: boolean }}
 *   complete: solo una automática con revisión e integridad válidas, y nada más, es ejecutable.
 *   Una automática sin pins es aviso, o error con { strict: true } (puerta de la release).
 */
export function validateExternalEntry(e, { strict = false } = {}) {
  const errors = [], warnings = [];
  const id = e?.id;
  const tag = `skill ${typeof id === "string" ? id : JSON.stringify(id)}`;
  const err = (m) => errors.push(`${tag}: ${m}`);
  if (!isCanonicalId(id)) err("id no canónico o reservado (solo minúsculas, números y guiones)");

  if (e.origen === "propia") {
    for (const k of EXTERNO_PROHIBIDO_EN_PROPIA) if (TIENE(e, k)) err(`una propia no lleva ${k} (es metadato de instalación externa)`);
    return { errors, warnings, complete: false };
  }
  if (e.origen !== "externa") return { errors, warnings, complete: false }; // el origen lo valida build-catalog

  if (e.modo !== "automatica" && e.modo !== "manual") { err(`externa sin modo válido (automatica | manual), tiene ${JSON.stringify(e.modo)}`); return { errors, warnings, complete: false }; }

  if (e.modo === "manual") {
    if (typeof e.motivo_manual !== "string" || !e.motivo_manual.trim()) err("manual sin motivo_manual");
    for (const k of MANUAL_PROHIBIDO) if (TIENE(e, k)) err(`una manual no puede llevar ${k}: la haría ejecutable`);
    return { errors, warnings, complete: false };
  }

  // automática
  if (TIENE(e, "motivo_manual")) err("una automática no lleva motivo_manual");
  if (!isGithubRepo(e.repo)) err(`repo no es un owner/repo de GitHub válido (${JSON.stringify(e.repo)})`);
  if (!isSafeSkillPath(e.ruta)) err(`ruta ausente o insegura, o no termina en SKILL.md (${JSON.stringify(e.ruta)})`);
  if (e.scope !== "proyecto" && e.scope !== "global") err(`scope debe ser proyecto o global (${JSON.stringify(e.scope)})`);
  const hasRev = TIENE(e, "revision"), hasFp = TIENE(e, "integridad");
  if (hasRev && !isFullSha(e.revision)) err(`revision no es un SHA de 40 hex completo (rama, etiqueta, URL, SHA corto, nulo o marcador): ${JSON.stringify(e.revision)}`);
  if (hasFp && !isValidFingerprint(e.integridad)) err(`integridad no es sha256-v1-<64 hex> válida: ${JSON.stringify(e.integridad)}`);
  if (hasRev !== hasFp) err("pins incompletos: revision e integridad van juntas");
  if (!hasRev && !hasFp) (strict ? errors : warnings).push(`${tag}: automática sin fijar (faltan revision e integridad)`);
  return { errors, warnings, complete: errors.length === 0 && hasRev && hasFp };
}

// ── huella ───────────────────────────────────────────────────────────────────

// Rutas relativas de ficheros. Valida cada componente y busca colisiones entre cualquier par de
// rutas o carpetas que sean la misma tras NFC y minúsculas (en un disco que no distingue
// mayúsculas, dos de ellas serían la misma cosa).
export function checkRelativePaths(paths) {
  const vistos = new Map(); // clave normalizada -> forma original
  for (const p of paths) {
    if (typeof p !== "string" || !p) throw bad("ruta vacía");
    if (p.startsWith("/")) throw bad(`ruta absoluta no admitida: ${JSON.stringify(p)}`);
    if (p.includes("\\")) throw bad(`barra inversa en la ruta ${JSON.stringify(p)}`);
    if (hasControl(p)) throw bad(`carácter de control en la ruta ${JSON.stringify(p)}`);
    const partes = p.split("/");
    if (partes.some((c) => c === "" || c === "." || c === "..")) throw bad(`ruta no válida (componente vacío, . o ..): ${JSON.stringify(p)}`);
    if (p.includes("\ufffd")) throw bad(`nombre que no es UTF-8 válido: ${JSON.stringify(p)}`);
    for (let i = 1; i <= partes.length; i++) {
      const forma = partes.slice(0, i).join("/");
      const clave = forma.normalize("NFC").toLowerCase();
      const previa = vistos.get(clave);
      if (previa !== undefined && previa !== forma) throw bad(`colisión de nombres (mayúsculas o Unicode): ${JSON.stringify(previa)} y ${JSON.stringify(forma)}`);
      vistos.set(clave, forma);
    }
  }
}

/**
 * Recorre la skill con lstat (sin seguir enlaces) y devuelve su inventario y su huella.
 * @returns {{ hash: string, files: {path:string,size:number,exec:boolean}[], bytes: number }}
 */
export function inventoryExternalDirV1(dir, limits = {}) {
  const { maxDepth, maxFiles, maxBytes } = { ...LIMITS, ...limits };
  let root;
  try { root = lstatSync(dir); } catch (e) { throw bad(`no se puede leer ${dir}: ${e.code ?? e.message}`); }
  if (root.isSymbolicLink()) throw bad("la raíz de la skill es un enlace simbólico");
  if (!root.isDirectory()) throw bad("la raíz de la skill no es una carpeta");

  const found = [];
  let bytes = 0;
  const walk = (abs, rel, depth) => {
    for (const name of readdirSync(abs)) {
      const relPath = rel ? `${rel}/${name}` : name;
      if (depth + 1 > maxDepth) throw bad(`profundidad máxima superada (${maxDepth}) en ${JSON.stringify(relPath)}`);
      const p = join(abs, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) throw bad(`enlace simbólico no admitido: ${JSON.stringify(relPath)}`);
      if (st.isDirectory()) { walk(p, relPath, depth + 1); continue; }
      if (!st.isFile()) throw bad(`fichero especial no admitido (socket, dispositivo o FIFO): ${JSON.stringify(relPath)}`);
      if (st.nlink > 1) throw bad(`enlace físico no admitido: ${JSON.stringify(relPath)}`);
      if (found.length + 1 > maxFiles) throw bad(`demasiados ficheros (máximo ${maxFiles})`);
      bytes += st.size;
      if (bytes > maxBytes) throw bad(`tamaño acumulado superado (máximo ${maxBytes} bytes)`);
      found.push({ path: relPath, abs: p, size: st.size, exec: (st.mode & 0o111) !== 0 });
    }
  };
  walk(dir, "", 0);

  checkRelativePaths(found.map((f) => f.path));
  if (!found.some((f) => f.path === "SKILL.md")) throw bad("falta SKILL.md regular en la raíz de la skill");
  found.sort((a, b) => Buffer.compare(Buffer.from(a.path, "utf8"), Buffer.from(b.path, "utf8")));

  const h = createHash("sha256");
  h.update(DOMAIN, "utf8");
  for (const f of found) {
    const pathBytes = Buffer.from(f.path, "utf8");
    const content = readFileSync(f.abs);
    if (content.length !== f.size) throw bad(`${JSON.stringify(f.path)} cambió mientras se leía`);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(pathBytes.length);
    const size = Buffer.alloc(8);
    size.writeBigUInt64BE(BigInt(content.length));
    h.update(head).update(pathBytes).update(Buffer.from([f.exec ? 1 : 0])).update(size).update(content);
  }
  return {
    hash: FINGERPRINT_PREFIX + h.digest("hex"),
    files: found.map(({ path, size, exec }) => ({ path, size, exec })),
    bytes,
  };
}

export const hashExternalDirV1 = (dir, limits) => inventoryExternalDirV1(dir, limits).hash;

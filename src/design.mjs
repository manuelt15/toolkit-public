// Validación única del fichero de diseño que se copia al proyecto (--design y wizard).
import { lstatSync, realpathSync } from "node:fs";
import { resolve, extname } from "node:path";

export const TOKEN_EXTS = [".json", ".css", ".scss", ".js", ".ts", ".yaml", ".yml"];

/** Tipo de fichero de diseño que corresponde a una ruta según su extensión (sin distinguir mayúsculas). */
export const designKindOf = (v) => (extname(v ?? "").toLowerCase() === ".md" ? "file" : "tokens");

/**
 * Acepta un fichero regular (ni enlace ni carpeta) esté donde esté: quien pasa la ruta la consiente,
 * y por eso quien llama debe enseñar `real`. `kind` "file" (DESIGN.md) solo admite .md; "tokens"
 * solo las extensiones de TOKEN_EXTS. Si no cumple, lanza un Error con el motivo. No escribe nada.
 * Devuelve la ruta absoluta pedida y la real (sin enlaces).
 */
export function checkDesignFile(v, cwd, kind = "file") {
  const abs = resolve(cwd, v ?? "");
  let st;
  try { st = lstatSync(abs); } catch (e) { throw new Error(`no se puede leer ${abs} (${e.code ?? e.message})`, { cause: e }); }
  if (st.isSymbolicLink()) throw new Error(`${abs} es un enlace simbólico: pasa el fichero real`);
  if (!st.isFile()) throw new Error(`${abs} no es un fichero`);
  const ext = extname(abs).toLowerCase();
  if (kind === "file" && ext !== ".md") throw new Error(`${abs} no termina en .md`);
  if (kind === "tokens" && !TOKEN_EXTS.includes(ext)) {
    throw new Error(`${abs} no tiene una extensión válida: un DESIGN.md es .md y unos tokens son ${TOKEN_EXTS.join(", ")}`);
  }
  return { abs, real: realpathSync(abs) };
}

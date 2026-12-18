// Validación única del fichero de diseño que se copia a DESIGN.md (--design y wizard).
import { lstatSync, realpathSync } from "node:fs";
import { resolve, extname } from "node:path";

/**
 * Acepta un fichero regular (ni enlace ni carpeta) que termine en .md, esté donde esté: quien pasa
 * la ruta la consiente, y por eso quien llama debe enseñar `real`. Si no cumple, lanza un Error con
 * el motivo. No escribe nada. Devuelve la ruta absoluta pedida y la real (sin enlaces).
 */
export function checkDesignFile(v, cwd) {
  const abs = resolve(cwd, v ?? "");
  let st;
  try { st = lstatSync(abs); } catch (e) { throw new Error(`no se puede leer ${abs} (${e.code ?? e.message})`); }
  if (st.isSymbolicLink()) throw new Error(`${abs} es un enlace simbólico: pasa el fichero real`);
  if (!st.isFile()) throw new Error(`${abs} no es un fichero`);
  if (extname(abs).toLowerCase() !== ".md") throw new Error(`${abs} no termina en .md`);
  return { abs, real: realpathSync(abs) };
}

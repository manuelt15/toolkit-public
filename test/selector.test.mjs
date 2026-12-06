// Tests del selector del wizard sin terminal. El dibujo es puro (estado + ancho -> líneas),
// así que se comprueba el texto y los marcadores sin depender de un TTY.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import { selectorLines, chooseMany } from "../src/selector.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = JSON.parse(readFileSync(join(ROOT, "catalogo", "catalog.json"), "utf8"));

// Borrar los códigos de color para comparar texto: hace falta el carácter de control.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[\d;]*m/g;
const plain = (line) => line.replace(ANSI, "");
const sinBarra = (lines) => lines.map((l) => (l.startsWith("│") ? l.slice(1) : l));

// Mismo estado que arma runWizard para la arquitectura saas.
function estado({ cursor = 0, selected = [], color = false } = {}) {
  const arch = catalog.architectures.saas;
  const order = [
    ...arch.recommended,
    ...arch.optional,
    ...Object.keys(catalog.modules).filter((id) => !arch.recommended.includes(id) && !arch.optional.includes(id)),
  ];
  const options = order.map((id) => {
    const m = catalog.modules[id];
    const tag = arch.recommended.includes(id) ? "recomendado · " : arch.optional.includes(id) ? "opcional · " : "otro · ";
    return { value: id, label: m.title, detail: `${tag}da: ${m.gives} | cuesta: ${m.costs}` };
  });
  return { message: "Módulos (espacio marca, enter acepta). Marcados: los recomendados", options, cursor, selected, color };
}

// Bloque de detalle: lo que va entre la última barra sola y el cierre de la caja.
function detalle(lines) {
  const texto = lines.map(plain);
  const desde = texto.lastIndexOf("│");
  return texto.slice(desde + 1, -1).map((l) => l.replace(/^│\s*/, "")).join(" ").replace(/\s+/g, " ").trim();
}

test("a 80 columnas el detalle del módulo enfocado se lee entero, sin recortes", () => {
  const state = estado();
  const lines = selectorLines(state, 80);
  const texto = sinBarra(lines.map(plain)).join(" ").replace(/\s+/g, " ");

  for (const l of lines.map(plain)) assert.ok(l.length <= 80, `línea de ${l.length} columnas: ${l}`);
  assert.equal(detalle(lines), state.options[0].detail, "el detalle va completo y en su bloque");
  assert.ok(state.options[0].detail.length > 80, "el caso prueba un detalle más largo que una línea");
  assert.ok(!texto.includes("…"), "sin recorte con puntos suspensivos");
  assert.ok(lines.length > state.options.length, "el detalle ocupa líneas aparte, no la de la opción");
});

test("la línea enfocada se distingue de una marcada sin foco", () => {
  const state = estado({ cursor: 1, color: true });
  state.selected = [state.options[0].value, state.options[1].value];
  const lines = selectorLines(state, 80).map(plain);

  const enfocada = lines.find((l) => l.includes("❯") && l.includes(state.options[1].label));
  const marcada = lines.find((l) => l.startsWith(`│  `) && !l.includes("❯") && l.includes(state.options[0].label));
  assert.ok(enfocada && marcada, "las dos líneas están en el dibujo");
  assert.ok(marcada.includes("◼"), "la marcada sin foco sigue marcada");
  assert.ok(enfocada.includes("◼"), "la enfocada sigue marcada");
  assert.ok(!marcada.includes("❯"), "solo el foco lleva puntero");
  assert.notEqual(enfocada.slice(0, 4), marcada.slice(0, 4), "el prefijo cambia");

  const crudo = selectorLines(state, 80);
  const enfocadaCruda = crudo.find((l) => l.includes("❯") && l.includes(state.options[1].label));
  const marcadaCruda = crudo.find((l) => l.startsWith("│  ") && !l.includes("❯") && l.includes(state.options[0].label));
  assert.ok(enfocadaCruda.includes("\u001b[36m"), "el texto del foco va en cian");
  assert.ok(!enfocadaCruda.includes("\u001b[2m"), "el texto del foco no va atenuado");
  assert.ok(marcadaCruda.includes("\u001b[32m◼"), "la marcada conserva la casilla verde");
  assert.ok(marcadaCruda.includes("\u001b[2m"), "la marcada sin foco va atenuada");
});

test("moverse una posición cambia el detalle mostrado", () => {
  const primero = estado({ cursor: 0 });
  const segundo = estado({ cursor: 1 });
  const a = selectorLines(primero, 80);
  const b = selectorLines(segundo, 80);

  assert.equal(detalle(a), primero.options[0].detail);
  assert.equal(detalle(b), primero.options[1].detail);
  assert.notEqual(detalle(a), detalle(b));
});

test("el bucle de teclas marca con espacio y cierra con enter", async () => {
  const input = new PassThrough();
  const escrito = [];
  const output = { columns: 80, rows: 30, isTTY: false, write: (s) => escrito.push(s) };
  const options = [
    { value: "a", label: "A", detail: "da: a" },
    { value: "b", label: "B", detail: "da: b" },
  ];

  const listo = chooseMany({ message: "Elige", options, initialValues: ["a"], input, output });
  input.write(" "); // desmarca A
  input.write("\u001b[B"); // baja a B
  input.write(" "); // marca B
  input.write("\r");

  assert.deepEqual(await listo, ["b"]);
  assert.ok(escrito.join("").includes("Elige"), "ha pintado el selector");
});

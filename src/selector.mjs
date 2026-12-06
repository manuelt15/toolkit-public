// Selector de varias opciones para el wizard. Clack no deja cambiar ni el detalle ni el
// resaltado del foco: con los recomendados ya marcados no se veía dónde estabas.
// El dibujo es una función pura (estado + ancho -> líneas); el bucle solo lee teclas y repinta.
import { emitKeypressEvents } from "node:readline";
import { styleText } from "node:util";

const BAR = "│";
const END = "└";
const PREFIX = `${BAR}  `;
const FOCUS = "❯";
const MARKED = "◼";
const UNMARKED = "◻";

const paint = (color, format, text) => (color && format ? styleText(format, text, { validateStream: false }) : text);

// Parte por palabras. Nunca corta a mitad de palabra ni mete puntos suspensivos.
function wrapWords(text, width) {
  const lines = [];
  let line = "";
  for (const word of String(text ?? "").split(/\s+/).filter(Boolean)) {
    if (!line) line = word;
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines;
}

function block(text, width, color, format) {
  return wrapWords(text, Math.max(8, width - PREFIX.length)).map((line) => PREFIX + paint(color, format, line));
}

// Estado: { message, options: [{ value, label, detail }], cursor, selected, color?, maxVisible?, submitted? }
export function selectorLines(state, columns = 80) {
  const color = state.color !== false;
  // Un hueco menos que el ancho: si la línea llena el borde, el terminal la parte y descuadra el repintado.
  const width = Math.max(30, columns) - 1;
  const options = state.options ?? [];
  const selected = state.selected ?? [];
  const cursor = Math.min(Math.max(state.cursor ?? 0, 0), Math.max(options.length - 1, 0));

  if (state.submitted) {
    const picked = options.filter((o) => selected.includes(o.value)).map((o) => o.label).join(", ") || "ninguno";
    return [...block(state.message, width, color, "bold"), ...block(`marcados: ${picked}`, width, color, "green")];
  }

  const lines = block(state.message, width, color, "bold");
  lines.push(BAR);

  // Ventana sobre la lista: el foco siempre dentro y el detalle del enfocado cabe en pantalla.
  const max = Math.max(1, Math.min(state.maxVisible ?? options.length, options.length));
  const first = Math.min(Math.max(cursor - Math.floor(max / 2), 0), Math.max(options.length - max, 0));
  const last = Math.min(first + max, options.length);
  if (first > 0) lines.push(PREFIX + paint(color, "dim", `↑ ${first} más`));

  for (let i = first; i < last; i++) {
    const option = options[i];
    const focused = i === cursor;
    const marked = selected.includes(option.value);
    // Foco: puntero propio y texto en cian. Marcado sin foco: casilla verde y texto atenuado.
    const marker = focused ? paint(color, "cyan", FOCUS) : " ";
    const box = marked ? paint(color, "green", MARKED) : paint(color, "dim", UNMARKED);
    const format = focused ? ["cyan", "bold"] : marked ? "dim" : null;
    const head = `${BAR}  ${marker} ${box} `;
    const cont = `${BAR}     `;
    wrapWords(option.label, Math.max(8, width - head.length)).forEach((part, n) => {
      lines.push((n ? cont : head) + paint(color, format, part));
    });
  }
  if (last < options.length) lines.push(PREFIX + paint(color, "dim", `↓ ${options.length - last} más`));

  const current = options[cursor];
  if (current?.detail) {
    lines.push(BAR);
    lines.push(...block(current.detail, width, color, null));
  }
  lines.push(END);
  return lines;
}

// Lee teclas y repinta. Devuelve los valores marcados, o null si se cancela (Ctrl+C).
/**
 * input y output se inyectan en los tests (un PassThrough y un objeto con write/columns).
 * @param {{ message: string, options: Array<{ value: string, label: string, detail?: string }>, initialValues?: string[], input?: any, output?: any }} opts
 */
export async function chooseMany({ message, options, initialValues = [], input = process.stdin, output = process.stdout }) {
  const state = {
    message,
    options,
    cursor: 0,
    selected: [...initialValues],
    color: Boolean(output.isTTY) && !process.env.NO_COLOR,
    maxVisible: Math.max(3, (output.rows ?? 24) - 10),
  };
  let painted = 0;

  const draw = () => {
    const lines = selectorLines(state, output.columns ?? 80);
    // Vuelve al principio del bloque anterior y borra hasta el final: el bloque nuevo ocupa lo mismo.
    if (painted > 1) output.write(`\u001b[${painted - 1}A\r\u001b[J`);
    else output.write("\r\u001b[J");
    output.write(lines.join("\n"));
    painted = lines.length;
  };

  return new Promise((resolve) => {
    const finish = (value) => {
      input.removeListener("keypress", onKey);
      if (value !== null) {
        state.submitted = true;
        draw();
      }
      output.write("\n\u001b[?25h");
      if (typeof input.setRawMode === "function") input.setRawMode(false);
      input.pause?.();
      output.removeListener?.("resize", draw);
      resolve(value);
    };

    const onKey = (str, key) => {
      if (!key) return;
      if (key.ctrl && key.name === "c") return finish(null);
      const current = state.options[state.cursor];
      if (key.name === "up") state.cursor = Math.max(0, state.cursor - 1);
      else if (key.name === "down") state.cursor = Math.min(state.options.length - 1, state.cursor + 1);
      else if (key.name === "space" && current) {
        state.selected = state.selected.includes(current.value)
          ? state.selected.filter((v) => v !== current.value)
          : [...state.selected, current.value];
      } else if (key.name === "return" || key.name === "enter") return finish(state.selected);
      else return;
      draw();
    };

    if (typeof input.setRawMode === "function") input.setRawMode(true);
    emitKeypressEvents(input);
    input.on("keypress", onKey);
    input.resume?.();
    output.on?.("resize", draw);
    output.write("\u001b[?25l");
    draw();
  });
}

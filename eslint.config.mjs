// ESLint 10 (flat config). Reglas de corrección para Node ESM; de estilo no se pone nada.
import js from "@eslint/js";
import globals from "globals";

export default [
  {
    ignores: ["node_modules/", "assets/", "catalogo/", "plantillas/", "modulos/", "arquitecturas/", "docs/"],
  },
  js.configs.recommended,
  {
    files: ["**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: { ...globals.node },
    },
    rules: {
      "no-unused-vars": ["error", { args: "after-used", caughtErrors: "none" }],
      eqeqeq: ["error", "smart"],
      "no-var": "error",
      "prefer-const": "error",
      "no-throw-literal": "error",
      "no-return-await": "error",
      "no-self-assign": "error",
      "no-unmodified-loop-condition": "error",
      "no-constant-condition": ["error", { checkLoops: false }],
    },
  },
  {
    // Los tests escriben fixtures en temporales y comprueban efectos, no estilo.
    files: ["test/**/*.mjs"],
    rules: {
      "no-unused-vars": ["error", { args: "none", caughtErrors: "none" }],
    },
  },
];

---
id: next-react
title: Next.js y React
when: Proyectos con Next.js
gives: Convenciones de App Router y reglas de rendimiento de React
costs: Nada
requires: []
conflicts: []
skills: [vercel-react-best-practices]
---

# Módulo: Next.js y React

## Qué incluye
| Pieza | Tipo | Para qué |
|---|---|---|
| `vercel-react-best-practices` | Skill (Vercel) | Rendimiento en React/Next |
| Pautas de Next para agentes | Docs de Next 16.3+ | Convenciones de App Router, RSC, datos, metadata y route handlers; ya vienen en los docs incluidos y en el `AGENTS.md` y `CLAUDE.md` que genera `next dev`. No hay skill que instalar. |

## Cuándo
Proyectos con Next.js (tu stack por defecto con TypeScript).

## Instalación
```bash
npx skills add vercel-labs/agent-skills --skill vercel-react-best-practices -a <agente>
```
(Comando deducido de la URL de skills.sh: comprobar en la página antes de ejecutar.)

## Notas
- Next 16.3 o superior ya trae sus pautas para agentes. Con una versión anterior, actualiza Next
  o lee los docs de la versión que uses.
- Si ya la tienes en global, el arranque pregunta si la quieres también en el proyecto.
- Seguridad de serie en Next: cabeceras y CSP en la config, zod en route handlers y server
  actions. Ver `seguridad-rgpd`.

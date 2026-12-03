---
id: mapas
title: Mapas
when: Solo si el proyecto muestra mapas
gives: Componentes de mapa estilo shadcn sobre MapLibre
costs: Dependencias de MapLibre; proveedor de teselas (revisar coste y privacidad)
requires: [diseno]
conflicts: []
skills: [mapcn]
---

# Módulo: mapas

## Qué incluye
| Pieza | Tipo | Para qué |
|---|---|---|
| mapcn | Componentes vía registry de shadcn + skill | Mapas en React con MapLibre y Tailwind |

## Cuándo
Solo si el proyecto muestra mapas. Requiere el módulo `diseno` (shadcn).

## Instalación
```bash
npm install -D shadcn@^4.23.0
npx shadcn add @mapcn/map
```
Skill del agente: ver https://mapcn.vercel.app/docs/skill (sin verificar comando).

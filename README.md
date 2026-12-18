# toolkit

Un comando para empezar un proyecto con agentes de IA (Claude Code, Codex, Hermes): te
pregunta qué vas a construir, propone módulos y skills explicando para qué sirve cada una,
y deja el proyecto con un flujo de sesión (arranque y cierre) que cualquier agente sigue.

**Estado:** 0.3. Puede cambiar entre versiones menores.

**Web:** [toolkit-landing-delta.vercel.app](https://toolkit-landing-delta.vercel.app)

![Portada de tk: "Empieza proyectos con agentes. Sin partir de cero." junto a un terminal con el asistente de tk](https://raw.githubusercontent.com/manuelt15/toolkit-public/main/docs/img/portada.jpg)

## Por qué existe

tk recoge cómo empiezo y cierro mis proyectos con agentes. Lo publico tal cual, por si le
sirve a alguien más.

- **Las skills que más uso, en su origen.** Las de otras personas que me sirven al empezar
  un proyecto, junto a cuatro propias. tk no las incluye en el paquete: las descarga desde su
  origen, con su licencia, y solo las activa si el contenido coincide con una revisión que ya
  he revisado (ver «Skills de terceros»).
- **Flujos con IA que no sean genéricos ni peligrosos.** `diseno-propio` hace que la
  interfaz salga de tu `DESIGN.md` y no de valores por defecto. `seguridad-rgpd` aplica RGPD
  y seguridad mínima, con una validación antes de cada lanzamiento. `tk close` comprueba en
  cada cierre que no haya un `.env` en git.
- **Cada sesión, legible para el siguiente agente.** `tk start` enseña lo pendiente y el
  último handover; `tk close` deja lo hecho, lo pendiente y lo decidido. Cualquier agente,
  mañana u otro distinto, sigue desde ahí.

## Instalar

Requisitos: Node 22.20.0 o superior (lo exige el instalador de skills que viaja con tk),
macOS o Linux (en Windows, WSL).

```bash
npm install -g @manuelt15/toolkit
```

El comando se llama `tk`. Sin `postinstall` y sin telemetría. Instalar skills de terceros es
una acción aparte que tienes que autorizar (ver «Skills de terceros»): nada se descarga ni
se ejecuta sin que lo pidas con `--install`.

## Uso

```bash
mkdir mi-proyecto && cd mi-proyecto
tk
```

El asistente pregunta, en este orden: qué vas a construir, el tipo de proyecto (SaaS,
landing, agente IA, API, herramienta), los módulos (con lo que te dan y lo que te cuestan),
las skills (las recomendadas marcadas, y te avisa de las que ya tienes en global), tu sistema
de diseño si hay interfaz, y la identidad de git solo si no se puede deducir.

Sin teclado (CI, scripts, otro agente):

```bash
tk --preset saas --option datos=neon --description "Reservas para clínicas" --design reference --yes
tk --preset landing --dry-run                      # enseña lo que haría, sin escribir ni descargar nada
tk --preset landing --yes --install proyecto       # y además instala las skills de proyecto aprobadas
```

| Comando | Para qué |
|---|---|
| `tk` / `tk new` | Monta el proyecto |
| `tk start` | Brief al empezar la sesión: pendientes, última lección, git |
| `tk close` | Cierre: handover con huecos para el agente, índice, poda de pendientes y checklist |
| `tk close --commit` | Commit de `memory/` (nunca push), solo si no quedan huecos sin rellenar |
| `tk skills` | Catálogo con el estado de cada skill |
| `tk skills add <id> [--install proyecto\|todos]` | Añade una skill; las externas aprobadas las instala y verifica tk |
| `tk skills add <id> --reinstall --install proyecto` | Reemplaza una copia local distinta de la aprobada, conservando la anterior |
| `tk skills remove <id>` | La quita del proyecto (las del flujo no; una global nunca se desinstala) |
| `tk doctor` | Comprueba el proyecto contra `toolkit.lock.json`; `--fix` repara lo local y `--strict` sale con 1 si hay avisos |

## Skills de terceros

tk puede instalar por ti las skills de otras personas, de forma segura y a la vista:

1. **Antes de nada te enseña la lista** de lo que va a ejecutar: por skill, su origen
   (`owner/repo`), el commit exacto, la huella del contenido aprobado, el ámbito (proyecto o
   máquina) y el comando completo. Los avisos de riesgo salen antes del comando. Las que no
   se pueden instalar solas (un plugin de Claude, una fuente web sin commit) salen aparte,
   con su motivo y su paso manual: tk nunca las ejecuta.
2. **Te pregunta qué autorizas**: Todos, Proyecto, Obligatorios o Ninguno, con Ninguno como
   opción inicial. Sin teclado, con `--install todos|proyecto|obligatorios|ninguno`; sin esa
   opción es `ninguno`, y `--yes` **no** concede permiso de instalar. Un valor inválido sale
   con 2 antes de hacer nada.
3. **Las instala en una carpeta temporal** con el instalador `skills@1.11.0` que viaja
   fijado dentro de tk (nunca el que haya en tu `PATH`), con un entorno propio y sin tus
   credenciales. El entorno se construye desde cero: `HOME` y carpetas de caché temporales,
   sin `SSH_AUTH_SOCK` ni tokens, y el `PATH` es una carpeta con un único `git` (no hay `gh` ni
   `ssh` que encontrar). Ese `git` es un envoltorio de tk que, justo antes de ejecutar el git
   del sistema, fija `GIT_ALLOW_PROTOCOL=https` y `GIT_PROTOCOL_FROM_USER=0`: git rechaza
   `git://`, `ssh://`, `http://` y `file://` (también en los submódulos y las redirecciones,
   que heredan ese entorno), aunque el instalador intente ampliar la lista de protocolos. No usa
   ningún asistente de credenciales y las URL SSH de GitHub se reescriben a
   `https://github.com/`; si algo intentara SSH de todos modos, falla en vez de usar tus
   claves. Es una barrera, no un aislamiento del sistema: ese instalador sigue siendo código
   que corre con tu usuario, y tk no limita lo que ese código haga con tus ficheros o con la red.
4. **Verifica antes de activar**: origen, commit y contenido (huella SHA-256 completa) tienen
   que coincidir con el catálogo aprobado que viaja en el paquete. Si algo no cuadra, se
   descarta y no queda nada. Solo entonces se copia a `.agents/skills/<id>` (proyecto) o a
   `~/.agents/skills/<id>` (máquina) y se enlaza a Claude y Hermes. El enlace de Claude de
   proyecto es compartido: Claude verá esa skill aunque uses su plugin.
5. **Te informa de cada paso**: una línea al empezar y su resultado al acabar, un resumen final
   (instaladas y verificadas, reutilizadas, sin fijar, manuales, fallidas, conflictos) y el
   código de salida: 0 si todo lo autorizado fue bien, 1 si algo falló o chocó, 2 por uso inválido.

`toolkit.lock.json` anota, por skill, la revisión, la huella, la fecha y `gestor: tk`;
`memory/pending.md` y `AGENTS.md` reflejan el resultado final y el comando para reintentar lo
pendiente. Una skill sin revisión aprobada en el catálogo de tu versión de tk no se instala:
queda como instalación manual y `tk doctor` lo dice.

**Qué no hace.** No sobrescribe una copia tuya: si ya hay una local distinta, no la reemplaza
(`--reinstall` la reemplaza solo con tu permiso y conserva la anterior en
`.agents/.tk-backup/`); una global distinta nunca se toca, ni con `--reinstall`. `tk skills
remove` no desinstala globales ni lanza ningún proceso: una copia local que instaló tk, intacta
y con tu permiso, se borra; una modificada o de origen incierto se conserva. `tk doctor`
comprueba cada copia contra su huella y no da por verde lo que no la tiene; `--fix` no
descarga nada ni legitima contenido de terceros.

## Qué deja en el proyecto

- `AGENTS.md` con el flujo de sesión y las skills (`CLAUDE.md` apunta a él).
- `DESIGN.md` si hay interfaz: toda la UI sale de ahí, nunca del tema por defecto.
- `memory/`: índice, pendientes, lecciones y handovers de cada sesión.
- `.agents/skills/` con las skills del proyecto (también las externas que hayas autorizado),
  enlazadas para Claude (`.claude/skills`) y Hermes (`.hermes/skills`), y el hook de Claude que lanza `tk start`.
- `docs/toolkit/modulos/` con la guía de cada módulo elegido.
- `toolkit.lock.json`: lo instalado (con revisión y huella de las externas), para que `doctor` y `skills` sepan qué hay.

En Codex y Hermes el brief llega porque `AGENTS.md` pide `tk start` al empezar.

## Perfil propio (opcional)

Si tienes reglas o identidades que quieres en todos tus proyectos, crea
`~/.config/tk/profile.json` (o pásalo con `--profile`):

```json
{
  "nombre": "tu-usuario",
  "agents_md": "AGENTS.md",
  "identidades": [
    { "cuenta": "personal", "github": "tu-usuario", "email": "tu@correo" },
    { "cuenta": "trabajo", "github": "tu-usuario-trabajo", "detectar": "global" }
  ]
}
```

`agents_md` es un fichero junto al perfil con tus reglas: se añade a cada `AGENTS.md` en su
propio bloque. Con identidades, `--git personal` o `--git trabajo`. Los emails nunca se
escriben en el proyecto.

## Desarrollo

```bash
npm test            # tests del CLI y del catálogo
npm run lint        # ESLint 10
npm run typecheck   # tsc sobre el JS (allowJs + checkJs)
```

La CI corre los tres en cada push y en cada PR.

## Condiciones

- Se ofrece tal cual (as-is), sin soporte ni plazos. No se aceptan PRs de módulos.
- Las skills de terceros no se incluyen en el paquete: se descargan desde su origen, con su
  licencia, solo con tu permiso (`--install`) y solo si su contenido coincide con la revisión
  aprobada. tk avisa de los riesgos que conoce antes de ejecutar nada.
- Una versión publicada en npm no se puede reemplazar. Si alguna vez se filtrara un secreto,
  se rota; borrar el paquete no lo arregla.

## Licencia

MIT

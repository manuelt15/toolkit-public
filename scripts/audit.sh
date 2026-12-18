#!/bin/bash
# Gate contra secretos y datos personales. Lo usa el pre-commit y, en F6, el publish.
#   scripts/audit.sh --staged     lo que va a entrar en el commit
#   scripts/audit.sh <carpeta>    un directorio
#   scripts/audit.sh --pack       el paquete tal cual se publicaría (npm pack, extraído aparte)
# La denylist vive en el repo privado; si no se encuentra, el audit falla (nunca pasa a ciegas).
set -u -o pipefail
DENY="${TOOLKIT_DENYLIST:-$HOME/.toolkit/privado/denylist.txt}"
fail=0

if [ ! -f "$DENY" ] || [ ! -r "$DENY" ]; then
  echo "audit: no encuentro o no puedo leer la denylist ($DENY). Define TOOLKIT_DENYLIST." >&2
  exit 1
fi
command -v gitleaks >/dev/null || { echo "audit: falta gitleaks (brew install gitleaks)" >&2; exit 1; }

# Cada etapa se comprueba por separado: un "sin coincidencias" de grep no puede tapar un fallo anterior.
PATTERNS="$(grep -vE '^\s*(#|$)' "$DENY")"
rc=$?
if [ $rc -gt 1 ]; then
  echo "audit: no se pudo leer la denylist ($DENY)." >&2
  exit 1
fi
if [ -z "$PATTERNS" ]; then
  echo "audit: denylist sin patrones ($DENY): no se audita a ciegas." >&2
  exit 1
fi

# Un patron que no compila no puede acabar en "audit: limpio": se comprueba una sola vez, aqui.
grep -qE -f <(echo "$PATTERNS") /dev/null 2>/dev/null
if [ $? -gt 1 ]; then
  echo "audit: algun patron de la denylist no compila. Revisa $DENY." >&2
  exit 1
fi

if [ "${1:-}" = "--pack" ]; then
  tmp="$(mktemp -d)" || { echo "audit: no se pudo crear la carpeta temporal" >&2; exit 1; }
  trap 'rm -rf "$tmp"' EXIT
  # --dry-run=false: dentro de `npm publish --dry-run` npm hereda dry_run y no escribiría el tgz
  npm pack --silent --dry-run=false --pack-destination "$tmp" >/dev/null || { echo "audit: npm pack falló" >&2; exit 1; }
  mkdir "$tmp/x" || { echo "audit: no se pudo extraer el paquete (no se creó la carpeta de extracción)" >&2; exit 1; }
  tgz=("$tmp"/*.tgz)
  [ -f "${tgz[0]}" ] || { echo "audit: no se pudo extraer el paquete (npm pack no dejó ningún .tgz)" >&2; exit 1; }
  tar -xzf "${tgz[0]}" -C "$tmp/x" || { echo "audit: no se pudo extraer el paquete (tar falló)" >&2; exit 1; }
  [ -d "$tmp/x/package" ] || { echo "audit: no se pudo extraer el paquete (falta la carpeta package)" >&2; exit 1; }
  set -- "$tmp/x/package"
  # Estilo del autor: sin raya larga en nada de lo que se publica
  dashes="$(grep -rlF "$(printf '\342\200\224')" "$1")"
  if [ $? -gt 1 ]; then echo "audit: no se pudo buscar la raya larga en el paquete" >&2; exit 1; fi
  if [ -n "$dashes" ]; then echo "audit: raya larga en: $dashes" >&2; fail=1; fi
fi

if [ "${1:-}" = "--staged" ]; then
  gitleaks git --pre-commit --staged --redact --no-banner -v || fail=1
  diff="$(git diff --cached -U0 --no-color)"
  if [ $? -ne 0 ]; then echo "audit: git diff --cached falló: no se puede auditar lo staged." >&2; exit 1; fi
  # Solo líneas añadidas: se saltan las cabeceras de cada fichero (hasta su primer @@), no las
  # líneas cuyo CONTENIDO empieza por `+` (en el diff salen como `++...` y son contenido).
  added="$(printf '%s\n' "$diff" | awk '/^diff --git /{h=1; next} /^@@/{h=0; next} !h && /^\+/{print}')"
  if [ $? -ne 0 ]; then echo "audit: no se pudo leer el diff staged." >&2; exit 1; fi
  hits=""
  if [ -n "$added" ]; then
    hits="$(printf '%s\n' "$added" | grep -inE -f <(echo "$PATTERNS"))"
    [ $? -le 1 ] || fail=1
  fi
else
  dir="${1:?uso: audit.sh --staged | <carpeta>}"
  gitleaks dir "$dir" --redact --no-banner -v || fail=1
  hits="$(grep -rinE -f <(echo "$PATTERNS") "$dir")"
  [ $? -le 1 ] || fail=1
fi

if [ -n "$hits" ]; then
  echo "audit: datos personales o privados encontrados:" >&2
  # Nunca el contenido, ni en CI ni en local: el dato que se quiere proteger no se repite en la terminal.
  # En --staged grep no da fichero (solo "línea:+contenido"); en carpeta da "fichero:línea:contenido"
  if [ "${1:-}" = "--staged" ]; then
    echo "$hits" | cut -d: -f1 | sed 's/^/  línea del diff staged: /' >&2
  else
    echo "$hits" | cut -d: -f1-2 >&2
  fi
  fail=1
fi

[ $fail = 0 ] && echo "audit: limpio" || echo "audit: BLOQUEADO" >&2
exit $fail

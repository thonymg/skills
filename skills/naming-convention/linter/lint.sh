#!/usr/bin/env bash
set -u
ENGINE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/nc-lint.pl"

since=""; args=(); targets=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --since) [ "$#" -ge 2 ] || { echo "lint.sh: --since demande une ref git" >&2; exit 2; }
             since="$2"; shift 2 ;;
    --only|--baseline|--path-map|--strip-prefix) [ "$#" -ge 2 ] || { echo "lint.sh: $1 demande une valeur" >&2; exit 2; }
             args+=("$1" "$2"); shift 2 ;;
    -*)      args+=("$1"); shift ;;
    *)       targets+=("$1"); shift ;;
  esac
done
[ "${#targets[@]}" -gt 0 ] || targets=(.)

[ -n "$since" ] || exec perl "$ENGINE" "${targets[@]}" ${args[@]+"${args[@]}"}

git rev-parse --verify --quiet "$since^{commit}" >/dev/null \
  || { echo "lint.sh: --since : ref git introuvable : $since" >&2; exit 2; }
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT

top="$(cd "$(git rev-parse --show-toplevel)" && pwd -P)"
files=()
for t in "${targets[@]}"; do
  [ -e "$t" ] || { echo "lint.sh: cible introuvable : $t" >&2; exit 2; }
  if [ -d "$t" ]; then
    abs_t="$(cd "$t" && pwd -P)"
    while IFS= read -r rel_top; do
      [ -n "$rel_top" ] || continue
      full="$top/$rel_top"
      [ -f "$full" ] || continue
      sub="${full#"$abs_t"}"
      sub="${sub#/}"
      if [ "$t" = "." ]; then
        files+=("$sub")
      else
        files+=("${t%/}${sub:+/$sub}")
      fi
    done < <(
      { git -C "$top" diff --name-only "$since" -- "$abs_t"; git -C "$top" ls-files --others --exclude-standard -- "$abs_t"; } | sort -u)
  else
    files+=("$t")
  fi
done
if [ "${#files[@]}" -eq 0 ]; then
  case " ${args[*]+"${args[*]}"} " in
    *" --json "*)
      mkdir -p "$work/empty"
      exec perl "$ENGINE" "$work/empty" ${args[@]+"${args[@]}"} ;;
  esac
  echo "Aucun fichier modifié depuis $since sous ${targets[*]} — rien de nouveau à vérifier."
  exit 0
fi

i=0; old=()
: > "$work/map.tsv"
for f in "${files[@]}"; do
  i=$((i + 1))
  rel="$(git ls-files --full-name --error-unmatch -- "$f" 2>/dev/null)" || continue
  mkdir -p "$work/ref/$i"
  tmp="$work/ref/$i/$(basename "$f")"
  if git show "$since:$rel" > "$tmp" 2>/dev/null; then
    old+=("$tmp")
    printf '%s\t%s\n' "$tmp" "$f" >> "$work/map.tsv"
  fi
done

if [ "${#old[@]}" -gt 0 ]; then
  perl "$ENGINE" "${old[@]}" --path-map "$work/map.tsv" --json > "$work/baseline.json"
  rc=$?; [ "$rc" -le 1 ] || exit "$rc"
else
  echo '{"findings":[]}' > "$work/baseline.json"
fi
perl "$ENGINE" "${files[@]}" --baseline "$work/baseline.json" --exact-baseline-paths ${args[@]+"${args[@]}"}

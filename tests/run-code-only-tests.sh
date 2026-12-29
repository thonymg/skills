#!/usr/bin/env bash
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GATE="$REPO/skills/done-gate/scripts/gate.mjs"
LEDGER="$REPO/skills/fix-root/scripts/check-ledger.sh"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
FAIL=0
gate() { node "$GATE" "$@" 2>&1; }
ok() { printf '  ✅ %s\n' "$1"; }
ko() { printf '  ❌ %s\n%s\n' "$1" "${2:-}"; FAIL=1; }
expect() {
  local name="$1" want="$2" pattern="$3"; shift 3
  local out; out="$("$@")"; local got=$?
  if [[ $got == "$want" ]] && grep -qE -- "$pattern" <<<"$out"; then ok "$name"; else ko "$name (exit $got, attendu $want /$pattern/)" "$out"; fi
}
check_ledger() { bash "$LEDGER" --final 2>&1; }
gate_is() {
  local out; out="$(gate finish | awk -v g="$2" '/^(✓|✗) /{on=($2==g)} on')"
  if grep -q "^$3 $2" <<<"$out" && grep -qE -- "$4" <<<"$out"; then ok "$1"; else ko "$1 (attendu $3 $2 /$4/)" "$out"; fi
}
new_repo() {
  mkdir -p "$WORK/$1/src" && cd "$WORK/$1" && git init -q -b main
  printf 'export const a = 1; // ancien\n' > src/old.js
  printf '# Projet\n' > README.md
  git add -A && git commit -qm base
  gate start "src/**" "*.md" >/dev/null
  gate require suite "tests" -- true >/dev/null
}

case_comments() {
  new_repo comments; gate waive any src/old.js "garde la tâche ouverte" >/dev/null
  local name body
  while IFS='|' read -r name body; do
    printf "$body\n" > "src/$name"
    gate_is "refusé : $name" comments ✗ "src/$name:[0-9]+"
    rm "src/$name"
  done <<'L'
a.js|export const b = 2; // deux
b.ts|/** Doc. */\nexport const b = 2;
c.svelte|<!-- note -->\n<p>x</p>
d.css|p { color: red; } /* rouge */
e.py|def add(a, b):\n    """Add."""\n    return a + b
f.py|x = 1  # un
g.go|package a\n\n// Add adds.\nfunc Add() {}
h.sh|#!/bin/sh\necho a # dit a
i.sql|select 1; -- un
j.yml|a: 1 # un
L
  while IFS='|' read -r name body; do
    printf "$body\n" > "src/$name"
    gate_is "accepté : $name" comments ✓ comments
    rm "src/$name"
  done <<'L'
url.js|export const url = 'https://a.b/c'; export const re = /[/]\\/x/; export const t = `// ${url} /* x */`;
hash.py|x = "# pas un commentaire"
color.css|p { background: url(https://a.b/c.png); color: #fff; }
run.sh|#!/usr/bin/env bash\necho "# ${#1} $#"
build.go|//go:build linux\n\npackage a
anchor.yml|a: "b # c"\nu: http://a.b/#c
L
  printf 'export const a = 2; // ancien\nexport const c = 3;\n' > src/old.js
  gate_is "ligne modifiée qui garde son commentaire : refusée" comments ✗ 'src/old.js:1'
  printf 'export const a = 1; // ancien\nexport const c = 3;\n' > src/old.js
  gate_is "commentaire déjà là : ne bloque pas" comments ✓ comments
  expect "gate comments liste l'existant" 1 'src/old.js:1' gate comments
}

case_documents() {
  new_repo documents
  echo "export const b = 2;" > src/b.js; echo "# Plan" > PLAN.md
  gate_is "document créé et laissé : refusé" documents ✗ 'PLAN.md'
  [[ -e .done-gate/report.md ]] && ok "échec : le rapport reste pour reprendre" || ko "rapport absent après un échec"
  rm PLAN.md; mkdir -p autre/a; echo "export const c = 3;" > autre/a/c.js
  gate waive scope "autre/**" "tâche élargie" >/dev/null
  gate_is "hors périmètre : signalé, pas bloqué" scope ✓ 'autre/a/c.js.*not blocking'
  gate_is "exception proposée : refusée sans la personne" waivers ✗ 'autre/\*\*'
  sed -i.bak 's/| non |/| oui |/' .done-gate/waivers.md && rm .done-gate/waivers.md.bak; echo "# Autre plan" > PLAN.md
  gate_is "accordée par la personne : couvre le dossier" scope ✓ scope
  rm PLAN.md; echo "Suite" >> README.md
  printf '{"checks":[]}' > .done-gate/checks.json; mkdir -p .done-gate/proof; echo x > .done-gate/proof/a.png; echo '[]' > .done-gate/live.json; echo x > .done-gate/spec.md
  rm .done-gate/checks.json
  expect "document existant modifié : accepté" 0 'documents' gate finish
  local left; left="$(cd .done-gate && find . -type f ! -name state.json ! -name .gitignore)"
  [[ -z "$left" ]] && ok "réussite : plus aucun document de la tâche" || ko "documents restants" "$left"
}

case_fixroot() {
  mkdir -p "$WORK/fix" && cd "$WORK/fix" && git init -q -b main
  printf 'def norm(xs):\n    return sum(xs) / len(xs)\n' > core.py; git add -A; git commit -qm base
  mkdir -p .fix-root && echo '*' > .fix-root/.gitignore
  printf 'track | short\nrepro | x\nH1 | confirmed | core.py:2 | norm fails on empty | -\nfix | H1 | pass\n' > .fix-root/ledger
  printf 'def norm(xs):\n    return sum(xs) / len(xs) if xs else 0  # vide\n' > core.py
  expect "correctif commenté : refusé" 1 'core.py:2.*comment' check_ledger
  [[ -e .fix-root/ledger ]] && ok "échec : le registre reste" || ko "registre perdu"
  printf 'def norm(xs):\n    return sum(xs) / len(xs) if xs else 0\n' > core.py
  expect "correctif propre : accepté, le registre s'affiche" 0 'norm fails on empty' check_ledger
  [[ ! -e .fix-root/ledger ]] && ok "réussite : registre effacé" || ko "registre gardé"
}

case_skills() {
  cd "$REPO" || return
  expect "aucun commentaire dans les skills, leurs tests et leurs exemples" 0 '' gate comments "skills/**" "tests/*" "evals/*.py"
  local name; for name in done-gate fix-root svelte-strict pocketbase-go naming-convention arch; do
    grep -qiE 'no comment|never.* comment' "skills/$name/SKILL.md" && ok "$name dit de ne pas commenter" || ko "$name ne dit rien des commentaires"
  done
}

ALL=(comments documents fixroot skills)
[[ $# -gt 0 ]] || set -- "${ALL[@]}"
for name in "$@"; do
  echo "── $name"
  (FAIL=0; "case_$name"; exit $FAIL) || FAIL=1
done
exit $FAIL

#!/usr/bin/env bash
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GATE="$REPO/skills/done-gate/scripts/gate.mjs"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
export WORK GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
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
commit() { git add -A && git commit -qm "$1"; }
config() {
  local workers="${1:-}"; [[ -n "$workers" ]] || workers="{}"
  cat > done-gate.json <<J
{ "checks": [ { "id": "suite", "says": "tests", "run": "node test/base.mjs", "files": ["test/base.mjs"] } ],
  "workers": $workers,
  "architecture": { "source": "src/**",
    "modules": { "domain": { "files": "src/domain/**", "uses": [] },
                 "ui": { "files": "src/ui/**", "uses": ["domain"], "entry": "src/ui/index.mjs" },
                 "app": { "files": "src/app/**", "uses": ["ui", "domain"] } },
    "bans": [ { "id": "no-timer", "pattern": "setTimeout\\\\(", "files": "src/**", "except": "src/ui/**", "fix": "await the event instead" } ],
    "comments": "ban" } }
J
}
new_repo() {
  mkdir -p "$WORK/$1" && cd "$WORK/$1" && git init -q -b main && mkdir -p src/domain src/ui src/app test
  echo "export const getPrice = () => 1;" > src/domain/price.mjs
  echo "export const renderPrice = () => 'x';" > src/ui/index.mjs
  echo "export const renderPart = () => 'y';" > src/ui/part.mjs
  echo "import { getPrice } from '../src/domain/price.mjs';
if (getPrice() !== 1) process.exit(1);" > test/base.mjs
  config; commit init
}
begin() { gate start "src/**" "done-gate.json" >/dev/null; }
reset() { git checkout -q . && git clean -fdq src; }

case_layers() {
  new_repo layers; begin
  echo "import { getPrice } from '../domain/price.mjs';" >> src/ui/index.mjs
  expect "import autorisé" 0 '✓ architecture' gate finish
  begin; echo "import { renderPrice } from '../ui/index.mjs';" >> src/domain/price.mjs
  expect "import interdit bloqué, avec fichier et ligne" 1 'src/domain/price.mjs:2 .*domain.*ui' gate finish
}
case_structure() {
  new_repo structure; begin
  echo "import { renderPart } from '../ui/part.mjs';" > src/app/main.mjs
  expect "un module se consomme par son entrée" 1 'src/app/main.mjs:1 .*src/ui/index.mjs' gate finish
  reset; echo "export const getX = () => 1;" > src/loose.mjs
  expect "un fichier sans module est refusé" 1 'src/loose.mjs.*module' gate finish
  reset; echo "import './b.mjs';" > src/domain/a.mjs; echo "import './a.mjs';" > src/domain/b.mjs
  expect "un cycle est refusé" 1 'cycle' gate finish
}
case_bans() {
  new_repo bans; begin
  echo "export const runLater = (f) => setTimeout(f, 10);" >> src/domain/price.mjs
  expect "motif interdit, avec la vraie correction" 1 'no-timer.*await the event instead' gate finish
  reset; echo "// quick fix, justified because it is hard" >> src/domain/price.mjs
  expect "commentaire refusé" 1 'price.mjs:2 .*comment' gate finish
  reset; echo "export const runLater = (f) => setTimeout(f, 10);" >> src/ui/part.mjs
  expect "l'exception déclarée passe" 0 '✓ architecture' gate finish
}
case_legacy() {
  new_repo legacy; echo "import { renderPrice } from '../ui/index.mjs';" >> src/domain/price.mjs; commit legacy; begin
  echo "export const getTax = () => 2;" >> src/domain/price.mjs
  expect "l'existant ne bloque pas" 0 '✓ architecture' gate finish
  expect "l'existant est la liste de travail" 1 'src/domain/price.mjs:2 .*domain.*ui' gate arch
}
case_ratchet() {
  new_repo ratchet; begin
  sed 's/"uses": \[\]/"uses": ["ui"]/' done-gate.json > t && mv t done-gate.json
  expect "assouplir une règle est refusé" 1 '✗ ratchet' gate finish
  git checkout -q done-gate.json
  gate require other "x" -- "true" >/dev/null
  expect "ajouter un contrôle garde l'architecture" 0 'no-timer' cat done-gate.json
}
case_required() {
  new_repo required; echo '{"checks":[{"id":"suite","says":"t","run":"true","files":[]}]}' > done-gate.json; commit bare; begin
  for n in one two three; do echo "export const get_$n = 1;" > "src/domain/$n.mjs"; done
  expect "sans architecture déclarée : averti, pas bloqué" 1 'not checked: no architecture declared' gate finish
}
case_languages() {
  new_repo languages
  mkdir -p py/domain py/ui go/domain go/ui web
  printf 'from py.ui.view import render\n' > py/domain/order.py; echo 'render = 1' > py/ui/view.py
  printf 'module ex.com/m\n' > go.mod
  printf 'package domain\n\nimport (\n\t"ex.com/m/go/ui"\n)\n' > go/domain/order.go; echo 'package ui' > go/ui/view.go
  printf '<script lang="ts">\n  import { getPrice } from "../src/domain/price.mjs";\n</script>\n' > web/Page.svelte
  cat > done-gate.json <<'J'
{ "checks": [], "architecture": { "source": ["py/**", "go/**", "web/**", "src/**"], "modules": {
  "domain": { "files": ["py/domain/**", "go/domain/**", "src/domain/**"], "uses": [] }, "ui": { "files": ["py/ui/**", "go/ui/**", "src/ui/**"], "uses": [] }, "web": { "files": "web/**", "uses": [] } } } }
J
  expect "Python"  1 'py/domain/order.py:1 '  gate arch
  expect "Go"      1 'go/domain/order.go:4 '  gate arch
  expect "Svelte"  1 'web/Page.svelte:2 '     gate arch
  expect "la carte montre les imports entre dossiers" 0 'py/domain +→ +py/ui +1' gate map
}

legacy_swarm() {
  new_repo "$1"
  for n in a b c; do printf "import { renderPrice } from '../ui/index.mjs';\nexport const getValue = () => 1;\n" > "src/domain/$n.mjs"; done
  printf "for (const n of ['a', 'b', 'c']) { const m = await import('../src/domain/' + n + '.mjs'); if (m.getValue() !== 1) process.exit(1); }\n" > test/base.mjs
  echo "export const renderPrice = (price) => '<b>' + price + '</b>';" > src/ui/index.mjs
  mkdir -p "$WORK/bin"
  cat > "$WORK/bin/copycat.sh" <<'S'
f=$(sed -n 's/^File: //p' | head -1); { echo "const buildLabel = (value) => '<b>' + value + '</b>';"; grep -v 'ui/' "$f"; } > "$f.t"; mv "$f.t" "$f"
S
  cat > "$WORK/bin/good.sh" <<'S'
f=$(sed -n 's/^File: //p' | head -1); grep -v 'ui/' "$f" > "$f.t"; mv "$f.t" "$f"
S
  cat > "$WORK/bin/together.sh" <<'S'
f=$(sed -n 's/^File: //p' | head -1); mkdir -p "$WORK/barrier"; touch "$WORK/barrier/$(basename "$f")"
for _ in $(seq 1 100); do [ "$(ls "$WORK/barrier" | wc -l)" -ge 3 ] && break; sleep 0.2; done
[ "$(ls "$WORK/barrier" | wc -l)" -ge 3 ] || exit 1
grep -v 'ui/' "$f" > "$f.t"; mv "$f.t" "$f"
S
  echo 'f=$(sed -n "s/^File: //p" | head -1); : > "$f"' > "$WORK/bin/gutted.sh"
  echo 'cat >/dev/null; echo "{\"checks\":[]}" > done-gate.json' > "$WORK/bin/rules.sh"
  echo 'f=$(sed -n "s/^File: //p" | head -1); grep -v "ui/" "$f" > t; mv t "$f"; echo "export const getY = () => 1;" >> src/ui/part.mjs' > "$WORK/bin/wander.sh"
  echo 'cat >/dev/null; exit 0' > "$WORK/bin/lazy.sh"
  config "{ \"good\": \"bash $WORK/bin/good.sh\", \"together\": \"bash $WORK/bin/together.sh\", \"gutted\": \"bash $WORK/bin/gutted.sh\", \"rules\": \"bash $WORK/bin/rules.sh\", \"wander\": \"bash $WORK/bin/wander.sh\", \"lazy\": \"bash $WORK/bin/lazy.sh\", \"copycat\": \"bash $WORK/bin/copycat.sh\" }"
  commit swarm
}
branch() { git for-each-ref --format='%(refname:short)' 'refs/heads/swarm/*' | head -1; }
case_swarm_fix() {
  legacy_swarm swarm_fix; local head; head=$(git rev-parse HEAD)
  expect "trois tâches en parallèle, toutes résolues" 0 '3/3' gate swarm --workers together --jobs 3
  [[ -n "$(branch)" && "$(git rev-list --count "main..$(branch)")" == 3 ]] && ok "un commit par tâche sur swarm/…" || ko "un commit par tâche"
  [[ "$(git rev-parse HEAD)" == "$head" && "$(git symbolic-ref --short HEAD)" == main && -z "$(git status --porcelain)" ]] && ok "ta branche et tes fichiers n'ont pas bougé" || ko "arbre modifié" "$(git status --porcelain)"
  [[ "$(git worktree list | wc -l | tr -d ' ')" == 1 ]] && ok "aucun worktree laissé derrière" || ko "worktree oublié"
}
case_swarm_reject() {
  legacy_swarm swarm_reject
  for w in gutted rules wander lazy copycat; do
    expect "triche rejetée : $w" 1 '0/3' gate swarm --workers "$w" --jobs 3
    [[ -z "$(branch)" ]] || ko "$w : une branche a été créée"
  done
}
case_swarm_escalate() {
  legacy_swarm swarm_escalate
  expect "le worker suivant reprend après un rejet" 0 'good' gate swarm --workers lazy,good --jobs 3
  git branch -qD "$(branch)"
  echo '[{ "id": "tax", "prompt": "x", "files": ["src/domain/a.mjs"], "check": "true" }]' > "$WORK/tasks.json"
  expect "une tâche dont le contrôle est déjà vert est refusée" 1 'already green' gate swarm "$WORK/tasks.json" --workers good
  echo '[{ "id": "tax", "prompt": "drop the ui import", "files": ["src/domain/a.mjs"], "check": "! grep -q ui/ src/domain/a.mjs" }]' > "$WORK/tasks.json"
  expect "une liste de tâches libre fonctionne" 0 '1/1' gate swarm "$WORK/tasks.json" --workers good
}

cases=("$@"); [[ $# -gt 0 ]] || cases=(layers structure bans legacy ratchet required languages swarm_fix swarm_reject swarm_escalate)
for c in "${cases[@]}"; do echo "── $c"; "case_$c"; done
exit $FAIL

#!/usr/bin/env bash
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GATE="$REPO/skills/done-gate/scripts/gate.mjs"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
PASS=0; FAIL=0
gate() { node "$GATE" "$@" 2>&1; }
expect() {
  local name="$1" want="$2" pattern="$3"; shift 3
  local out; out="$("$@")"; local got=$?
  if [[ $got == "$want" ]] && grep -qE -- "$pattern" <<<"$out"; then printf '  ✅ %s\n' "$name"; PASS=$((PASS + 1))
  else printf '  ❌ %s (exit %s, attendu %s /%s/)\n%s\n' "$name" "$got" "$want" "$pattern" "$out"; FAIL=$((FAIL + 1)); fi
}
approve() {
  python3 - "$GATE" "$1" <<'PY'
import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp('node', ['node', sys.argv[1], 'approve'])
out, sent = b'', False
while True:
    try: chunk = os.read(fd, 4096)
    except OSError: break
    if not chunk: break
    out += chunk
    if not sent and b'(oui/non)?' in out:
        os.write(fd, (sys.argv[2] + '\n').encode()); sent = True
print(out.decode(errors='replace'))
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
PY
}
new_repo() {
  mkdir -p "$WORK/$1" && cd "$WORK/$1" && git init -q -b main
  mkdir src test
  echo 'export const total = (price) => price;' > src/price.mjs
  printf "import { total } from '../src/price.mjs';\nif (total(10) !== 10) process.exit(1);\n" > test/base.mjs
  git add -A && git commit -qm init
}
discount_test() {
  printf "import { total } from '../src/price.mjs';\nif (total(100, 'SAVE10') !== 90) process.exit(1);\n" > test/discount.mjs
  cat > .done-gate/checks.json <<'J'
{ "checks": [ { "id": "C1", "says": "SAVE10 retire 10%", "run": "node test/discount.mjs", "files": ["test/discount.mjs"] } ] }
J
}
feature() {
  { echo "export const total = (price, code) => code === 'SAVE10' ? price * 0.9 : price;"
    for i in $(seq 1 45); do echo "export const RATE_$i = $i;"; done; } > src/price.mjs
}

echo "── done-gate ──────────────────────────────────────────────"
new_repo main
expect "require: une commande rouge est refusée"   1 'must pass today' gate require suite "tests" -- "exit 1"
expect "require: suite verte enregistrée"          0 'added'           gate require suite "tests" -- "node test/base.mjs"
expect "require: id jamais réécrit"                2 'already exists'  gate require suite "x" -- "true"
expect "learn: un contrôle déjà vert est refusé"   1 'catches nothing' gate learn noop "x" -- "true"
declare_architecture() {
  python3 -c "import json,sys; d=json.load(open('done-gate.json')); d['architecture']={'source':'src/**','modules':{'core':{'files':'src/**','uses':json.loads(sys.argv[1])}}}; json.dump(d,open('done-gate.json','w'))" "$1"
}
git add -A && git commit -qm gate
gate start "src/**" >/dev/null; declare_architecture '[]'
expect "architecture: déclarée, à valider"         1 'must run `gate approve`' gate finish
expect "approve: montre l'architecture"            0 '"source": "src'  approve oui
expect "architecture: validée"                     0 'finish: PASS'    gate finish
declare_architecture '["ghost"]'
expect "architecture: module inconnu refusé"       2 'unknown module ghost' gate arch
echo '{ oops' > done-gate.json
expect "done-gate.json invalide: jamais ignoré"    2 'not valid JSON'  gate arch
git checkout -q done-gate.json; declare_architecture '[]'
git add -A && git commit -qm architecture
expect "start"                                     0 'task started'    gate start "src/**" "test/**"
discount_test
echo 'export const early = 1;' >> src/price.mjs
expect "lock: écrite après le code, prouvée sans lui" 0 'proven red without the code' gate lock
git checkout -q src/price.mjs
expect "lock: chaque contrôle est rouge"           0 '✓ red C1'        gate lock
expect "approve: impossible sans terminal"         2 'interactive terminal' gate approve
feature; echo 'export const deleteOrders = () => db.deleteMany({});' >> src/price.mjs
expect "finish: la checklist se passe d'accord"    1 '✓ checklist'     gate finish
expect "finish: une ligne irréversible l'attend"   1 '✗ irreversible'  gate finish
expect "status: dit ce qui attend la personne"     0 'irreversible: .*deleteMany' gate status
expect "lock: re-verrouillage après le code, rouge sur la baseline" 0 '✓ red C1' gate lock
hook_stop() { echo '{}' | gate hook stop; }
expect "hook stop: bloque tant que finish échoue"  2 'finish fails'    hook_stop
expect "approve: réponse non"                      1 'NOT approved'    approve non
expect "approve: Ctrl-C n'approuve rien, sans trace"  1 'NOT approved'  approve $'\x03'
expect "approve: Ctrl-D n'approuve rien"           1 'NOT approved'    approve $'\x04'
expect "approve: réponse oui"                      0 'approved'        approve oui
cp test/discount.mjs "$WORK/discount.bak"; echo 'process.exit(0);' > test/discount.mjs
expect "finish: test validé modifié"               1 'changed after `lock`' gate finish
mv "$WORK/discount.bak" test/discount.mjs
echo 'export const x = 1; // eslint-disable-line' >> src/price.mjs
expect "finish: suppression ajoutée"               1 'suppression'     gate finish
feature
expect "finish: tout est vert"                     0 'finish: PASS'    gate finish

git add -A && git commit -qm feature
expect "start: petite tâche"                       0 'task started'    gate start "src/**" "done-gate.json"
echo 'export const one = 1;' >> src/price.mjs
echo '{"checks":[]}' > done-gate.json
expect "finish: contrôle permanent retiré"         1 'removed or edited' gate finish
git checkout -q done-gate.json
echo 'export const deleteOrders = () => db.deleteMany({});' >> src/price.mjs
expect "finish: ligne irréversible"                1 'gate approve'    gate finish
expect "approve: lignes irréversibles, réponse o"  0 'deleteMany'      approve o
expect "finish: petite tâche sans checklist"       0 'finish: PASS'    gate finish

git add -A && git commit -qm small
expect "start: tâche grosse"                       0 'task started'    gate start "src/**"
feature; for i in $(seq 1 45); do echo "export const MORE_$i = $i;"; done >> src/price.mjs
expect "finish: checklist obligatoire"             1 'needs a checklist' gate finish

new_repo lint
mkdir -p node_modules/.bin && echo node_modules > .gitignore
cat > node_modules/.bin/oxlint <<'S'
#!/usr/bin/env bash
shift 2; rc=0
for f in "$@"; do while IFS=: read -r n line; do echo "$f:$n:1: bad thing [Error/demo]"; rc=1; done < <(grep -n BAD "$f"); done
exit $rc
S
chmod +x node_modules/.bin/oxlint
echo '{}' > .oxlintrc.json; echo "export const legacy = 'BAD';" >> src/price.mjs; git add -A && git commit -qm lint
gate require suite "tests" -- "node test/base.mjs" >/dev/null; gate start "src/**" >/dev/null
echo 'export const ok = 1;' >> src/price.mjs
expect "lint: l'existant ne bloque pas"            0 '✓ lint'          gate finish
git add -A && git commit -qm ok; gate start "src/**" >/dev/null
echo "export const fresh = 'BAD';" >> src/price.mjs
expect "lint: un nouveau finding bloque"           1 '✗ lint'          gate finish

expect "hotspots"                                  0 'src/price.mjs'   gate hotspots

echo "═══════════════════════════════════════════════════════════"
echo "  $PASS pass, $FAIL fail"
[[ $FAIL == 0 ]]

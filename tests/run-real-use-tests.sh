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
usage_is() {
  local out; out="$(gate finish | awk '/^(✓|✗) /{on=($2=="usage")} on')"
  if grep -q "^$2 usage" <<<"$out" && grep -qE -- "$3" <<<"$out"; then ok "$1"; else ko "$1 (attendu $2 /$3/)" "$out"; fi
}
commit() { git add -A && git commit -qm "$1"; }
set_config() {
  node -e "const fs=require('fs');const c=JSON.parse(fs.readFileSync('done-gate.json'));$1;fs.writeFileSync('done-gate.json',JSON.stringify(c,null,2))"
}
new_app() {
  mkdir -p "$WORK/$1" && cd "$WORK/$1" && git init -q -b main && mkdir -p src/cart src/pay test
  echo "process.exit(0)" > test/base.mjs
  echo "export const calculateTotal = (code) => (code === 'SAVE10' ? 90 : 100);" > src/cart/total.mjs
  cat > src/cart/cart.html <<'H'
<!doctype html><meta charset=utf-8><title>Panier</title><h1>Panier</h1>
<label>Code promo <input id=code></label><button id=apply>Appliquer</button><p id=total>Total 100 €</p>
<button id=add>Ajouter</button><p id=count></p><a href="https://example.com/">Partenaire</a>
<script>
apply.onclick = async () => { total.textContent = 'Total ' + await (await fetch('/total?' + code.value)).text() + ' €'; };
add.onclick = async () => { count.textContent = 'Articles : ' + await (await fetch('/add')).text(); };
</script>
H
  cat > src/pay/pay.html <<'H'
<!doctype html><meta charset=utf-8><title>Paiement</title><p id=state>En attente</p>
<div style="position:relative"><button onclick="state.textContent='Payé'">Payer</button><div style="position:absolute;inset:0"></div></div>
<button style="display:none">Fantôme</button><button disabled>Bloqué</button><button>Double</button><button>Double</button>
<button onclick="state.textContent='Fait';throw new Error('boom')">Planter</button>
<button onclick="fetch('/crash').then(()=>state.textContent='Fait')">Casser</button>
H
  cat > server.mjs <<'S'
import fs from 'node:fs';
import http from 'node:http';
import { calculateTotal } from './src/cart/total.mjs';
fs.writeFileSync('server.port', process.env.PORT);
http.createServer((request, response) => {
  const { pathname, search } = new URL(request.url, 'http://localhost');
  const pages = { '/cart': 'src/cart/cart.html', '/pay': 'src/pay/pay.html' };
  if (pages[pathname]) { response.setHeader('content-type', 'text/html'); return response.end(fs.readFileSync(pages[pathname])); }
  if (pathname === '/total') return response.end(String(calculateTotal(search.slice(1))));
  if (pathname === '/add') {
    const count = (fs.existsSync('data.txt') ? Number(fs.readFileSync('data.txt')) : 0) + 1;
    fs.writeFileSync('data.txt', String(count));
    return response.end(String(count));
  }
  if (pathname === '/late') return setTimeout(() => response.end('ok'), 700);
  if (pathname === '/crash') response.statusCode = 500;
  response.end('ok');
}).listen(process.env.PORT);
S
  printf 'data.txt\nserver.port\n' > .gitignore
  cat > done-gate.json <<'J'
{ "checks": [{ "id": "suite", "says": "tests", "run": "node test/base.mjs", "files": ["test/base.mjs"] }],
  "app": { "start": "node server.mjs", "url": "http://localhost:$PORT", "reset": "rm -f data.txt", "files": "src/**" },
  "features": {
    "promo": { "says": "un code promo baisse le total", "files": "src/cart/**",
      "steps": [{ "open": "/cart" }, { "fill": ["Code promo", "SAVE10"] }, { "click": "Appliquer" }, { "see": "Total 90 €" }] } } }
J
  commit init
}
begin() { gate start "src/**" "done-gate.json" >/dev/null; }
is_stopped() { ! curl -s -o /dev/null --max-time 2 "http://localhost:$(cat server.port)/cart"; }
step_fails() {
  set_config "c.features={x:{says:'x',files:'src/pay/**',steps:[{open:'/pay'},$2,{see:'Payé'}]}}"
  expect "$1" 1 "$3" gate use x
}

case_drive() {
  new_app drive
  expect "remplit, clique, lit le résultat" 0 'promo' gate use promo
  local shot; shot="$(find .done-gate/proof -name 'promo*.png' 2>/dev/null | head -1)"
  if [[ -n "$shot" ]] && file "$shot" | grep -q 'PNG image'; then ok "capture du résultat"; else ko "capture du résultat"; fi
  if [[ -f server.port ]] && is_stopped; then ok "app arrêtée ensuite"; else ko "app arrêtée ensuite"; fi
  expect "la page en texte : champ"  0 'textbox.*Code promo' gate use --page /cart
  expect "la page en texte : bouton" 0 'button.*Appliquer'   gate use --page /cart
}
case_human() {
  new_app human
  step_fails "bouton recouvert"  "{click:'Payer'}"   'Payer.*(covered)'
  step_fails "bouton caché"      "{click:'Fantôme'}" 'Fantôme.*(not found)'
  step_fails "bouton désactivé"  "{click:'Bloqué'}"  'Bloqué.*(disabled)'
  step_fails "nom en double"     "{click:'Double'}"  'Double.*2'
  step_fails "l'échec liste ce que la page propose" "{click:'Régler'}" 'button.*Planter'
}
case_errors() {
  new_app errors
  set_config "c.features={crash:{says:'x',files:'src/pay/**',steps:[{open:'/pay'},{click:'Planter'},{see:'Fait'}]},server:{says:'x',files:'src/pay/**',steps:[{open:'/pay'},{click:'Casser'},{see:'Fait'}]}}"
  expect "exception dans la page" 1 'boom'         gate use crash
  expect "erreur 500 du serveur"  1 '500.*/crash'  gate use server
}
case_regression() {
  new_app regression; begin
  echo "export const calculateTotal = () => 100;" > src/cart/total.mjs
  usage_is "tests verts mais usage cassé : bloqué" '✗' 'promo.*Total 90 €'
  echo "export const calculateTotal = (code) => (code === 'SAVE10' ? 100 - 10 : 100);" > src/cart/total.mjs
  usage_is "réparé : passe, preuve citée" '✓' 'proof/promo'
}
case_coverage() {
  new_app coverage; begin
  local i; for i in 1 2 3; do echo "export const getPart$i = () => $i;" > "src/pay/part$i.mjs"; done
  usage_is "écran sans fonctionnalité déclarée" '✗' 'src/pay/part1.mjs'
  rm src/pay/part2.mjs src/pay/part3.mjs
  usage_is "petite tâche : pas exigé" '✓' 'usage'
  new_app undeclared; set_config "delete c.app;delete c.features"; commit "no app"; begin
  for i in 1 2 3; do echo "<p>$i</p>" > "src/pay/page$i.html"; done
  usage_is "écrans modifiés sans app déclarée" '✗' '"?app"?'
}
case_honest() {
  new_app honest
  set_config "c.features.promo.steps.pop()"
  expect "parcours sans vérification finale refusé" 2 'promo.*see' gate use promo
  git checkout -q .; begin
  set_config "c.features.promo.steps[3].see='Total'"
  usage_is "parcours affaibli : accord exigé" '✗' 'promo.*gate approve'
  git checkout -q .; set_config "delete c.features.promo"
  usage_is "parcours retiré : accord exigé" '✗' 'promo.*gate approve'
  git checkout -q .; set_config "c.features.title={says:'x',files:'src/cart/**',steps:[{open:'/cart'},{see:'Panier'}]}"
  usage_is "parcours ajouté : libre, et joué" '✓' 'proof/title'
}
case_local() {
  new_app local
  set_config "c.app.url='https://example.com'"
  expect "adresse non locale refusée" 2 'example.com.*local' gate use promo
  git checkout -q .
  set_config "c.features.promo.steps=[{open:'/cart'},{click:'Partenaire'},{see:'Example Domain'}]"
  expect "un lien ne fait pas sortir du local" 1 'example.com' gate use promo
}
case_repeat() {
  new_app repeat
  set_config "const s=[{open:'/cart'},{click:'Ajouter'},{see:'Articles : 1'}];c.features={first:{says:'x',files:'src/**',steps:s},second:{says:'x',files:'src/**',steps:s}}"
  expect "données remises à zéro entre parcours" 0 'second' gate use first second
  expect "même résultat au deuxième passage"     0 'second' gate use first second
}

case_real() {
  new_app real
  cat > src/cart/cart.html <<'H'
<!doctype html><meta charset=utf-8><style>@keyframes m{to{transform:translateX(400px)}} #move{animation:m 1.2s linear forwards}</style>
<button id=late>Tard</button><button id=move>Bouge</button><button id=remove>Supprimer</button>
<label>Pays <select id=country><option>France</option><option>Madagascar</option></select></label>
<label>Le <input type=date id=day></label><label>Nom <input id=person value=ancien></label><p id=out></p>
<script>
setTimeout(() => fetch('/late').then(() => { late.onclick = () => { out.textContent = 'entendu'; }; }), 100);
move.onclick = () => { out.textContent = 'attrapé'; };
remove.onclick = () => { if (confirm('sûr ?')) out.textContent = 'supprimé'; };
for (const e of [country, day, person]) e.oninput = () => { out.textContent = e.value; };
if (location.search === '?ip') fetch('http://1.1.1.1/', { mode: 'no-cors' }).then(() => { out.textContent = 'SORTI'; }, () => { out.textContent = 'bloqué'; });
if (location.search === '?price') out.textContent = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(1234.5);
</script>
H
  set_config "const f=(q,...s)=>({says:'x',files:'src/**',steps:[{open:'/cart'+q},...s]});c.features={late:f('',{click:'Tard'},{see:'entendu'}),move:f('',{click:'Bouge'},{see:'attrapé'}),dialog:f('',{click:'Supprimer'},{see:'supprimé'}),list:f('',{fill:['Pays','Madagascar']},{see:'Madagascar'}),day:f('',{fill:['Le','2026-12-24']},{see:'2026-12-24'}),replace:f('',{fill:['Nom','neuf']},{see:'neuf'}),price:f('?price',{see:'1 234,50 €'}),ip:f('?ip',{see:'bloqué'})}"
  local name; for name in "late:clic avant que la page soit prête" "move:élément en mouvement" "dialog:boîte de confirmation" "list:liste déroulante" "day:champ date" "replace:texte existant remplacé" "price:espaces insécables des prix" "ip:adresse IP externe bloquée"; do
    expect "${name#*:}" 0 "✓ ${name%%:*}" gate use "${name%%:*}"
  done
}

start_live() {
  GATE_HEADLESS=1 node "$GATE" use --live "$@" > live.log 2>&1 & LIVE=$!
  local i; for i in $(seq 1 200); do
    grep -q 'unix-socket' live.log && break
    kill -0 $LIVE 2>/dev/null || break
    sleep 0.1
  done
  SOCK="$(sed -nE 's/.*--unix-socket ([^ ]+) .*/\1/p' live.log | head -1)"; SOCK="${SOCK/#\~/$HOME}"
  LINK="$(sed -nE 's#.*(http://shoulder/[^/ ]+).*#\1#p' live.log | head -1)"
  [[ -n "$SOCK" ]] || { ko "session partagée ouverte" "$(cat live.log)"; return 1; }
}
s() { local e="$1"; shift; curl -sg --max-time 20 --unix-socket "$SOCK" "$LINK/$e" "$@"; }
stop_live() { kill "$LIVE" 2>/dev/null; wait "$LIVE" 2>/dev/null; }
is_down() { ! curl -s --max-time 2 "http://localhost:$(cat server.port)/cart" >/dev/null; }
steps_are() {
  local got i; for i in $(seq 1 30); do got="$(node -p "JSON.stringify(JSON.parse(require('fs').readFileSync('.done-gate/live.json')))" 2>&1)"; [[ "$got" == "$2" ]] && { ok "$1"; return; }; sleep 0.1; done
  ko "$1 (attendu $2)" "$got"
}

case_live() {
  new_app live; start_live /cart || return
  expect "l'agent voit la page dans shoulder" 0 'button "Appliquer"' s page
  s 'type?selector=%23code&clear=1' -d SAVE10 >/dev/null; s click -d '#apply' >/dev/null
  s 'wait?text=Total%2090&timeout=5' >/dev/null
  expect "l'agent s'en sert, le résultat change" 0 'Total 90 €' s page
  s js -d "fetch('https://example.com/', {mode: 'no-cors'}).then(() => 'sorti', () => 'bloqué')" > out.txt
  if grep -q 'bloqué' out.txt; then ok "la fenêtre partagée ne sort pas de la machine"; else ko "isolement" "$(cat out.txt)"; fi
  stop_live
  if is_down; then ok "fermer arrête l'app"; else ko "l'app tourne encore"; fi
  without_shoulder() { HOME="$WORK" PATH="$(dirname "$(command -v node)"):/usr/bin:/bin" node "$GATE" use --live 2>&1; }
  expect "sans shoulder, le message dit comment l'installer" 2 'go install github.com/boldsoftware/shoulder' without_shoulder
}

case_record() {
  new_app record
  cat > src/cart/cart.html <<'H'
<!doctype html><meta charset=utf-8><title>Panier</title><h1>Panier</h1>
<label>Code promo <input id=code></label><label>Pays <select id=land><option>France<option>Madagascar</select></label>
<label>Mot de passe <input id=pass type=password></label><label><input id=ok type=checkbox> J'accepte</label>
<button id=apply><b>Appliquer</b></button><p id=total>Total 100 €</p>
<script>apply.onclick = async () => { total.textContent = 'Total ' + await (await fetch('/total?' + code.value)).text() + ' €'; };</script>
H
  start_live /cart || return
  s 'type?selector=%23code&clear=1' -d SAVE10 >/dev/null
  s 'type?selector=%23land' -d Madagascar >/dev/null
  s 'type?selector=%23pass&clear=1' -d s3cret >/dev/null
  s click -d '#ok' >/dev/null; s click -d '#apply' >/dev/null; s 'wait?text=Total%2090&timeout=5' >/dev/null
  s js -d "getSelection().selectAllChildren(document.querySelector('#total')); document.querySelector('#total').dispatchEvent(new MouseEvent('mouseup', {bubbles: true})); return 1" >/dev/null
  local cart='{"open":"/cart"},{"fill":["Code promo","SAVE10"]},{"fill":["Pays","Madagascar"]},{"fill":["Mot de passe","<password>"]},{"click":"J'"'"'accepte"},{"click":"Appliquer"},{"see":"Total 90 €"}'
  steps_are "les gestes deviennent des étapes" "[$cart]"
  if grep -rq s3cret .done-gate; then ko "mot de passe écrit sur le disque"; else ok "le mot de passe n'est écrit nulle part"; fi
  s navigate -d "http://localhost:$(cat server.port)/pay" >/dev/null
  steps_are "une adresse tapée devient open, après un changement de page" "[$cart,{\"open\":\"/pay\"}]"
  stop_live
  set_config "c.features={promo:{says:'x',files:'src/**',steps:JSON.parse(fs.readFileSync('.done-gate/live.json')).slice(0,-1)}}"
  expect "le brouillon se rejoue tel quel" 0 '✓ promo' gate use promo
}

case_playwright() {
  new_app pw
  set_config "c.app.reset='rm -f data.txt';c.features.add={says:'ajouter compte un article',files:'src/cart/**',steps:[{open:'/cart'},{click:'Ajouter'},{see:'Articles : 1'}]}"
  expect "les parcours deviennent des tests" 0 'e2e/journeys.e2e.ts' gate use --playwright
  if grep -q "getByRole('button', { name: 'Appliquer', exact: true })" e2e/journeys.e2e.ts; then ok "tests lisibles, par rôle et nom"; else ko "forme du test" "$(cat e2e/journeys.e2e.ts 2>&1)"; fi
  echo '{"private":true}' > package.json; npm i -D --prefer-offline --no-audit --no-fund @playwright/test >npm.log 2>&1 || ko "installation de Playwright" "$(tail -5 npm.log)"
  expect "le vrai Playwright les passe" 0 '[2-9] passed' npx playwright test
  expect "une seconde fois aussi : reset avant chaque test" 0 '[2-9] passed' npx playwright test
  cp src/cart/total.mjs keep.mjs; echo "export const calculateTotal = () => 100;" > src/cart/total.mjs
  expect "fonctionnalité cassée : Playwright échoue" 1 'Total 90' npx playwright test
  cp keep.mjs src/cart/total.mjs; cp src/cart/cart.html keep.html
  sed -i.bak "s/apply.onclick = async () => {/&setTimeout(() => { throw new Error('boom'); });/" src/cart/cart.html
  expect "page qui plante : Playwright échoue" 1 'boom' npx playwright test
  cp keep.html src/cart/cart.html
  echo '// à moi' > playwright.config.ts
  gate use --playwright >/dev/null
  if [[ "$(cat playwright.config.ts)" == '// à moi' ]]; then ok "une config existante n'est jamais modifiée"; else ko "config écrasée"; fi
  rm -r e2e; echo "export const calculateTotal = () => 100;" > src/cart/total.mjs
  expect "parcours rouge : aucun test généré" 1 'Total 90' gate use --playwright
  if [[ ! -e e2e ]]; then ok "rien n'est écrit"; else ko "e2e écrit malgré l'échec"; fi
}

case_drift() {
  new_app drift; set_config "c.checks=[...(c.checks??[]),{id:'open',says:'garde la tâche ouverte',run:'false',files:[]}]"; commit open; gate start "src/**" >/dev/null
  expect "export" 0 'e2e/journeys.e2e.ts' gate use --playwright
  usage_is "tests générés à jour : accepté" ✓ 'usage'
  local out; out="$(gate finish)"
  if grep -q '^✓ scope' <<<"$out"; then ok "fichiers générés hors périmètre acceptés"; else ko "scope" "$out"; fi
  sed -i.bak "s/Total 90/Total/" e2e/journeys.e2e.ts && rm e2e/*.bak
  usage_is "test affaibli à la main : refusé" ✗ 'gate use --playwright'
  gate use --playwright >/dev/null
  usage_is "régénéré : accepté" ✓ 'usage'
  set_config "c.features.title={says:'x',files:'src/cart/**',steps:[{open:'/cart'},{see:'Panier'}]}"
  usage_is "parcours ajouté sans régénérer : refusé" ✗ 'gate use --playwright'
}

ALL=(drive human errors regression coverage honest local repeat real live record playwright drift)
[[ $# -gt 0 ]] || set -- "${ALL[@]}"
for name in "$@"; do
  echo "── $name"
  (FAIL=0; "case_$name"; exit $FAIL) || FAIL=1
done
exit $FAIL

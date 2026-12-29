#!/usr/bin/env bash
set -uo pipefail

TESTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$TESTS_DIR/.." && pwd)"
SKILL="$REPO/skills/arch"
ARCH=(node "$SKILL/scripts/arch.mjs")
GATE=(node "$REPO/skills/done-gate/scripts/gate.mjs")

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t

PASS=0
FAIL=0
report() {
  if [[ "$1" == "PASS" ]]; then printf "  ✅ %-50s %s\n" "$2" "$3"; PASS=$((PASS + 1))
  else printf "  ❌ %-50s %s\n" "$2" "$3"; FAIL=$((FAIL + 1)); fi
}
expect() {
  local name="$1" want="$2" got="$3" out="${4:-}" re="${5:-}"
  if [[ "$got" != "$want" ]]; then report FAIL "$name" "exit $got, wanted $want — $(tail -4 <<<"$out" | tr '\n' ' ')"; return; fi
  if [[ -n "$re" ]] && ! grep -Eq -- "$re" <<<"$out"; then report FAIL "$name" "output lacks /$re/ — $(tail -4 <<<"$out" | tr '\n' ' ')"; return; fi
  report PASS "$name" "exit $got"
}
has() { if grep -Eq -- "$3" <<<"$2"; then report PASS "$1" ""; else report FAIL "$1" "$(tail -6 <<<"$2" | tr '\n' ' ')"; fi; }
arch() { local out rc; out=$(cd "$P" && "${ARCH[@]}" "$@" 2>&1); rc=$?; OUT="$out"; RC=$rc; }
gate() { local out rc; out=$(cd "$P" && "${GATE[@]}" "$@" 2>&1); rc=$?; OUT="$out"; RC=$rc; }

make_project() {
  P="$WORK/$1"
  mkdir -p "$P/src/order" "$P/src/checkout"
  printf '{ "name": "demo", "private": true, "type": "module", "scripts": { "test": "node -e 0" } }\n' > "$P/package.json"
  cat > "$P/src/order/order.ts" <<'EOF'
export type OrderId = string & { readonly __brand: 'OrderId' };

export type Order = {
  readonly orderId: OrderId;
  readonly totalAmount: number;
  readonly orderStatus: 'pending' | 'paid' | 'cancelled';
};

export function calculateOrderTotal(itemList: readonly number[]): number {
  return itemList.reduce((sum, price) => sum + price, 0);
}
EOF
  cat > "$P/src/order/order-repository.ts" <<'EOF'
import type { Order, OrderId } from './order';

export function createOrderRepository() {
  return {
    fetchOrder: async (orderId: OrderId): Promise<Order | null> => {
      void orderId;
      return null;
    },
  };
}
EOF
  cat > "$P/src/order/index.ts" <<'EOF'
export { calculateOrderTotal, type Order, type OrderId } from './order';
export { createOrderRepository } from './order-repository';
EOF
  cat > "$P/src/checkout/checkout.ts" <<'EOF'
import { calculateOrderTotal } from '../order/index';

export function calculateCheckoutAmount(itemList: readonly number[]): number {
  return calculateOrderTotal(itemList);
}
EOF
  (cd "$P" && git init -q -b main && git add -A && git commit -qm init)
}

echo "── dogfooding & generated references ───────────────────────"
P="$REPO"; arch legacy-report skills/arch/scripts
rm -rf "$REPO/.arch"
expect "arch scripts obey every arch/* rule (0 findings)" 0 "$RC" "$OUT" "0 finding\(s\) in 0 file\(s\)"

P="$SKILL"; arch gen-references --check
expect "references/rules.md up to date" 0 "$RC" "$OUT"

echo "── doctor / env / start / route ────────────────────────────"
make_project base
arch doctor;                     expect "doctor checks node, git and sibling skills" 0 "$RC" "$OUT" "arch doctor: ok"
arch env --json;                 expect "env detects languages, roots and testRunner" 0 "$RC" "$OUT" '"testRunner": "npm test"'
arch start;                      expect "start without scope = exit 2" 2 "$RC" "$OUT"
arch start "src/**" --kind nope; expect "start with unknown kind = exit 2" 2 "$RC" "$OUT"
arch start "src/**" --kind refactor --files src/order/order.ts src/order/order-repository.ts
expect "merged start runs doctor+env+start+route" 0 "$RC" "$OUT" "baseline="
has "merged start prints Flat feature layout" "$OUT" "Flat feature layout"
has "merged start prints SOLID in functional style" "$OUT" "SOLID in functional style"
arch route src/order/order.ts; first="$OUT"
arch route src/order/order.ts
if [[ "$OUT" == "$first" ]] && ! grep -q "^read:" <<<"$OUT"; then report PASS "route is deterministic" ""; else report FAIL "route is deterministic" "$OUT"; fi
arch route src/order/order.ts --full; expect "route --full prints reference file paths" 0 "$RC" "$OUT" "references/structure.md"

echo "── structure rules: junk file, flat feature, entry, cycle ──"
printf 'export const formatPrice = (n: number) => String(n);\n' > "$P/src/order/utils.ts"
arch verify src/order/utils.ts;  expect "junk filename utils.ts blocks" 1 "$RC" "$OUT" "arch/no-junk-file"
rm "$P/src/order/utils.ts"

mkdir -p "$P/src/order/domain/services/internal"
printf 'export const calculateTax = (n: number) => n;\n' > "$P/src/order/domain/services/internal/tax.ts"
arch verify src/order/domain/services/internal/tax.ts
expect "deep folder tree inside feature blocks" 1 "$RC" "$OUT" "arch/flat-feature"
rm -rf "$P/src/order/domain"

cat > "$P/src/checkout/checkout.ts" <<'EOF'
import { calculateOrderTotal } from '../order/order';

export function calculateCheckoutAmount(itemList: readonly number[]): number {
  return calculateOrderTotal(itemList);
}
EOF
arch start --resume >/dev/null
arch verify src/checkout/checkout.ts
expect "bypassing target feature index.ts blocks" 1 "$RC" "$OUT" "arch/feature-entry"
git -C "$P" checkout -q -- src/checkout/checkout.ts

printf "import './cycle-b';\nexport const getFirst = () => 1;\n" > "$P/src/order/cycle-a.ts"
printf "import './cycle-a';\nexport const getSecond = () => 2;\n" > "$P/src/order/cycle-b.ts"
arch verify src/order/cycle-a.ts
expect "circular import blocks" 1 "$RC" "$OUT" "arch/no-cycle"
rm "$P/src/order/cycle-a.ts" "$P/src/order/cycle-b.ts"

echo "── magic strings around constants ──────────────────────────"
make_project constants
arch start "**" --kind refactor >/dev/null
repeated="export function listStates() { return ['pending', 'pending', 'pending']; }"
printf "const OPEN_MARK = '{';\n%s\n" "$repeated" > "$P/src/order/order-marks.ts"
arch verify src/order/order-marks.ts
has "a brace inside a constant string does not blind the scan" "$OUT" "Magic string \`pending\`"
printf "export const ORDER_STATE = {\n  draft: 'pending',\n  sent: 'pending',\n  held: 'pending',\n};\n" > "$P/src/order/order-states.ts"
arch verify src/order/order-states.ts
has "strings repeated inside a constant object are reported" "$OUT" "Magic string \`pending\`"

echo "── purity: Functional Core vs Imperative Shell ─────────────"
make_project purity
arch start "src/**" --kind refactor >/dev/null
cat > "$P/src/order/order-pricing.ts" <<'EOF'
import fs from 'node:fs';

export function calculateDiscount(payload: any): number {
  const raw = fs.readFileSync('rates.json', 'utf8');
  return Number(raw) + Date.now() + Number(payload);
}
EOF
arch verify src/order/order-pricing.ts
expect "core file with I/O, clock and any blocks" 1 "$RC" "$OUT" "arch/pure-core-no-io"
has "clock in core is a gate" "$OUT" "GATE arch/explicit-clock-random"
has "any in core is a gate" "$OUT" "GATE arch/no-any-outside-adapter"
rm "$P/src/order/order-pricing.ts"

cat > "$P/src/order/order-gateway.ts" <<'EOF'
export async function fetchRemoteRates(endpointUrl: string): Promise<unknown> {
  const response = await fetch(endpointUrl);
  return response.json();
}
EOF
arch verify src/order/order-gateway.ts
expect "adapter (*-gateway.ts) is allowed to perform I/O and parse unknown" 0 "$RC" "$OUT" "verify: PASS"

echo "── FP & SOLID patterns: TS, Python and Go ──────────────────"
make_project patterns
arch start "**" --kind refactor >/dev/null
cat > "$P/src/order/legacy-oop.ts" <<'EOF'
let sharedCounter = 0;

class BaseExporter {
  formatRow(row: string): string {
    return row;
  }
}

export class CsvExporter extends BaseExporter {
  formatRow(row: string): string {
    return row.trim();
  }
}

export interface FatOrderRepository {
  fetchById(orderId: string): Promise<string>;
  listAll(): Promise<string[]>;
  saveOrder(orderId: string): Promise<void>;
  deleteOrder(orderId: string): Promise<void>;
  archiveOrder(orderId: string): Promise<void>;
  restoreOrder(orderId: string): Promise<void>;
}

export function processOrder(items: string[], isUrgent: boolean, a: number, b: number, c: number): string {
  var label = 'none';
  items.push('extra');
  sharedCounter += a + b + c;
  if (isUrgent) {
    if (a > 0) {
      if (b > 0) {
        if (c > 0) {
          label = 'deep';
        }
      }
    }
  }
  if (a === 1) {
    return 'one';
  } else if (a === 2) {
    return 'two';
  } else if (a === 3) {
    return 'three';
  } else if (a === 4) {
    return 'four';
  }
  return label + String(sharedCounter);
}
EOF
arch verify src/order/legacy-oop.ts
expect "OOP & imperative smells fail verify" 1 "$RC" "$OUT" "verify: FAIL"
for rule_name in no-module-let no-class-inheritance no-stateless-class no-interface small-port-interface max-params no-boolean-flag-param no-var no-param-mutation no-deep-nesting dispatch-over-if-chain; do
  has "detects arch/$rule_name in TS" "$OUT" "arch/$rule_name"
done
rm "$P/src/order/legacy-oop.ts"

cat > "$P/src/order/spaghetti-imports.ts" <<'EOF'
import { something } from '../../../deep/module';

export function computeOrderTotal(amount: number): number {
  const first = 'pending_review';
  const second = 'pending_review';
  const third = 'pending_review';
  if (first === second && second === third) return amount + 420;
  return something ? amount : 0;
}
EOF
arch verify src/order/spaghetti-imports.ts
expect "deep relative import and magic values fail verify" 1 "$RC" "$OUT" "verify: FAIL"
has "detects arch/no-deep-relative-import in TS" "$OUT" "arch/no-deep-relative-import"
has "detects arch/no-magic-value in TS" "$OUT" "arch/no-magic-value"
rm "$P/src/order/spaghetti-imports.ts"

cat > "$P/src/order/grouped-constants.ts" <<'EOF'
export const ORDER_STATUS = {
  Pending: 'pending_review',
  Paid: 'paid_complete',
} as const;

export const ORDER_LIMITS = {
  FeeInCents: 420,
} as const;

export type OrderStatus = (typeof ORDER_STATUS)[keyof typeof ORDER_STATUS];

export function calculateOrderWithFee(amount: number, status: OrderStatus): number {
  if (status === ORDER_STATUS.Pending) return amount + ORDER_LIMITS.FeeInCents;
  return amount;
}
EOF
arch verify src/order/grouped-constants.ts
expect "grouped enums and constants pass verify" 0 "$RC" "$OUT" "verify: PASS"
rm "$P/src/order/grouped-constants.ts"

cat > "$P/src/order/relay.ts" <<'EOF'
export * from './order';
export { calculateOrderTotal } from './order';
EOF
arch verify src/order/relay.ts
expect "cascading re-exports in non-entry file fail verify" 1 "$RC" "$OUT" "arch/no-import-cascade"
rm "$P/src/order/relay.ts"

cat > "$P/src/order/cross-index.ts" <<'EOF'
export { formatMoney } from '../checkout/index';
EOF
mv "$P/src/order/cross-index.ts" "$P/src/order/index.ts"
arch verify src/order/index.ts
expect "cross-folder re-export cascade in index.ts fails verify" 1 "$RC" "$OUT" "arch/no-import-cascade"
printf "export { calculateOrderTotal } from './order';\n" > "$P/src/order/index.ts"
arch verify src/order/index.ts
expect "direct sibling re-export in index.ts passes verify" 0 "$RC" "$OUT" "verify: PASS"

mkdir -p "$P/src/billing"
cat > "$P/src/billing/quote.py" <<'EOF'
import requests


class BasePricer:
    def calculate_price(self, amount: int) -> int:
        return amount


class VipPricer(BasePricer):
    def calculate_price(self, amount: int) -> int:
        return amount - 10


def calculate_quote(items: list[int], apply_tax: bool) -> int:
    items.append(0)
    if len(items) == 1:
        return 1
    elif len(items) == 2:
        return 2
    elif len(items) == 3:
        return 3
    elif len(items) == 4:
        return requests.get("http://localhost").status_code
    return sum(items) if apply_tax else 0
EOF
arch verify src/billing/quote.py
expect "Python core detects IO, inheritance, stateless class, flag, mutation, elif chain" 1 "$RC" "$OUT" "verify: FAIL"
for rule_name in pure-core-no-io no-class-inheritance no-stateless-class no-boolean-flag-param no-param-mutation dispatch-over-if-chain; do
  has "detects arch/$rule_name in Python" "$OUT" "arch/$rule_name"
done

cat > "$P/src/billing/quote.py" <<'EOF'
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

Tier = Literal["standard", "vip"]


@dataclass(frozen=True, slots=True)
class QuoteResult:
    net_amount: int


DISCOUNT_BY_TIER: dict[Tier, Callable[[int], int]] = {
    "standard": lambda amount: 0,
    "vip": lambda amount: round(amount * 0.1),
}


def calculate_quote(gross_amount: int, tier: Tier) -> QuoteResult:
    return QuoteResult(net_amount=gross_amount - DISCOUNT_BY_TIER[tier](gross_amount))
EOF
arch start --resume >/dev/null
arch verify src/billing/quote.py
expect "clean FP Python with frozen dataclass and dispatch dict passes" 0 "$RC" "$OUT" "verify: PASS"

printf 'module example.test/shop\n\ngo 1.26\n' > "$P/go.mod"
mkdir -p "$P/internal/pricing"
cat > "$P/internal/pricing/pricing.go" <<'EOF'
package pricing

import "net/http"

var globalRate = 10

type FatGateway interface {
	FetchOne() error
	FetchTwo() error
	FetchThree() error
	FetchFour() error
	FetchFive() error
	FetchSix() error
}

func CalculatePrice(amount int, includeTax bool) int {
	_ = http.DefaultClient
	return amount + globalRate
}
EOF
arch verify internal/pricing/pricing.go
expect "Go core detects IO, global var, fat interface and bool flag" 1 "$RC" "$OUT" "verify: FAIL"
for rule_name in pure-core-no-io no-module-let small-port-interface no-boolean-flag-param; do
  has "detects arch/$rule_name in Go" "$OUT" "arch/$rule_name"
done
rm -rf "$P/internal" "$P/go.mod"

echo "── baseline, 3-pass limit, sync, finish and done-gate ──────"
make_project lifecycle
printf 'export class LegacyService {\n  executeOrder(): number { return 1; }\n}\n' > "$P/src/order/legacy-service.ts"
(cd "$P" && git add -A && git commit -qm legacy)
arch start "src/**" --kind refactor >/dev/null
arch verify src/order/legacy-service.ts
expect "pre-existing OOP finding does not block" 0 "$RC" "$OUT" "pre-existing"

printf 'export var badVar = 1;\n' > "$P/src/order/fresh.ts"
arch verify src/order/fresh.ts >/dev/null
arch verify src/order/fresh.ts >/dev/null
arch verify src/order/fresh.ts
expect "3rd failing pass prints STOP" 1 "$RC" "$OUT" "STOP"
arch start --resume;             expect "resume resets pass counter" 0 "$RC" "$OUT" "resume #1"

cat > "$P/src/order/fresh.ts" <<'EOF'
export function calculateNetOrder(grossAmount: number, discountRate: number): number {
  return Math.round(grossAmount * (1 - discountRate));
}
EOF
arch verify src/order/fresh.ts;  expect "clean FP replacement passes verify" 0 "$RC" "$OUT" "verify: PASS"
arch sync --write;               expect "sync drafts .done-gate/architecture.json" 0 "$RC" "$OUT" "\.done-gate/architecture\.json"
grep -q '"entry": "src/order/index.ts"' "$P/.done-gate/architecture.json" \
  && report PASS "synced draft records feature public entry" "" || report FAIL "synced draft records feature public entry" ""
rm -rf "$P/.done-gate"

arch finish;                     expect "finish without suite step fails" 1 "$RC" "$OUT" "suite: never run"
arch step suite -- true;         expect "step records suite" 0 "$RC" "$OUT" "recorded"
arch finish;                     expect "finish passes when all gates and naming pass" 0 "$RC" "$OUT" "finish: PASS"
[[ ! -f "$P/.arch/report.md" ]] \
  && report PASS "report.md erased once finish passes" "" || report FAIL "report.md erased once finish passes" ""

make_project strictgate
cat > "$P/done-gate.json" <<'EOF'
{
  "checks": [
    { "id": "suite", "says": "tests pass", "run": "true", "files": [] }
  ],
  "architecture": {
    "source": "src/**",
    "strict": true,
    "comments": "ban",
    "modules": {
      "order": { "files": "src/order/**", "uses": [], "entry": "src/order/index.ts" },
      "checkout": { "files": "src/checkout/**", "uses": ["order"] }
    }
  }
}
EOF
(cd "$P" && git add -A && git commit -qm strict)
gate start "src/**"
expect "done-gate starts arch specialist when strict: true" 0 "$RC" "$OUT" "task started"
printf 'export class OneMethodService {\n  processOrder(): number { return 1; }\n}\n' > "$P/src/order/order-pricing.ts"
gate finish
expect "done-gate finish fails when arch specialist is unverified" 1 "$RC" "$OUT" "✗ arch"
printf 'export const DISCOUNT_RATE = { Vip: 0.1 } as const;\nexport const calculateOrderDiscount = (amount: number): number => Math.round(amount * DISCOUNT_RATE.Vip);\n' > "$P/src/order/order-pricing.ts"
arch verify src/order/order-pricing.ts >/dev/null
gate finish
expect "done-gate finish passes once pure FP module is verified" 0 "$RC" "$OUT" "finish: PASS"

make_project hookidle
out=$(cd "$P" && echo '{"tool_input":{"file_path":"src/order/order.ts"}}' | "${ARCH[@]}" hook post-tool-use 2>&1); rc=$?
expect "hook is silent without an open task" 0 "$rc" "$out"

echo ""
echo "═══════════════════════════════════════════════════════════"
echo "  $PASS pass, $FAIL fail"
echo "═══════════════════════════════════════════════════════════"
exit $((FAIL > 0 ? 1 : 0))

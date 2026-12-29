# Patterns — SOLID through Functional Programming

## SOLID in functional style

Every SOLID principle becomes simpler and stricter when expressed with pure
functions and immutable data instead of class hierarchies:

- **Single Responsibility (S)**: one function does one action at one level of abstraction (`arch/function-size` ≤ 60 lines) and one file owns one cohesive concept (`arch/file-size` ≤ 300 non-blank lines). Never pass a boolean flag to make one function behave like two (`arch/no-boolean-flag-param`); never name or write `fetchAndSave*`.
- **Open / Closed (O)**: extend behavior by passing a **Strategy function** or adding an entry to a **lookup dispatch table** (`arch/dispatch-over-if-chain`), never by subclassing (`arch/no-class-inheritance`) or editing a 6-branch `if / else if` ladder.
- **Liskov Substitution (L)**: avoid implementation inheritance altogether (`arch/no-class-inheritance`). Model variants with **discriminated unions** (TS), **frozen dataclasses + Literal unions** (Python), or **small consumer interfaces** (Go) where every case is handled exhaustively.
- **Interface Segregation (I)**: callers depend only on the exact capability they invoke (`arch/small-port-interface` ≤ 5 methods, ideally 1 function type; `arch/max-params` ≤ 4 parameters). A function needing only `fetchOrder` never receives a 12-method `DatabaseContext`.
- **Dependency Inversion (D)**: Functional Core imports zero infrastructure (`arch/pure-core-no-io`). Dependencies point inward: adapters and `index` depend on domain types, and `index` injects concrete adapters into factory closures (`create<UseCase>(ports)`), eliminating single-method `Service` classes (`arch/no-stateless-class`).

## KISS, DRY, YAGNI & core practices

- **KISS**: choose the simplest data flow, flat feature layout and direct 1-hop imports (`arch/flat-feature`, `arch/no-deep-nesting`, `arch/no-deep-relative-import`, `arch/no-import-cascade`).
- **DRY (Rule of Three)**: eliminate repeated magic values with grouped enums / `as const` objects (`arch/no-magic-value`); keep two similar blocks local until a third independent caller justifies moving them to `shared/`.
- **YAGNI / grounded FP**: avoid abstractions as much as possible — write direct, concrete, readable functions instead of wrappers, managers, helpers or clever indirections. The only encouraged abstraction is **strict `type` definitions and type aliases** (branded IDs, unions, generics). No speculative options or feature-flag booleans (`arch/no-boolean-flag-param`, `arch/no-stateless-class`, `arch/no-class-inheritance`, `arch/no-interface`).
- **Fail fast & Negative Space Programming**: in **TypeScript**, use [assertcheck](https://thonymg.github.io/assertcheck/) (`assertcheck-new` / `assertcheck-existing`, [skills](https://thonymg.github.io/assertcheck/skills/)) as the baseline: **guards first → logic → postconditions**, with invariant `msg` strings and zero silent `?.`, `??` or `if (!x) return` in the logic block. In **other languages** (Python, Go, etc.), apply the same Negative Space Programming principle natively: declare what must never happen with explicit preconditions at entry, keep the logic free of silent fallbacks or swallowed errors, and assert postconditions before returning.
- **Immutability & purity**: keep core functions referentially transparent with zero mutation (`arch/no-param-mutation`, `arch/no-module-let`, `arch/explicit-clock-random`).
- **Law of Demeter**: talk only to your own sibling modules or another feature's single public `index` entry (`arch/feature-entry`, `arch/small-port-interface`).

## Pattern replacements

### Strategy & Open/Closed — function parameter or dispatch table

Instead of `BaseDiscount` / `VipDiscount` / `SeasonalDiscount` subclasses or a
boolean `isVip` flag, pass a pure strategy or index a lookup table:

```ts
export const CustomerTier = {
  Standard: 'standard',
  Vip: 'vip',
  Partner: 'partner',
} as const;
export type CustomerTier = (typeof CustomerTier)[keyof typeof CustomerTier];

export const DISCOUNT_RATE = {
  NONE: 0,
  VIP: 0.1,
  PARTNER: 0.15,
} as const;

export type CalculateDiscount = (amountInCents: number) => number;

const DISCOUNT_BY_TIER: Record<CustomerTier, CalculateDiscount> = {
  [CustomerTier.Standard]: () => DISCOUNT_RATE.NONE,
  [CustomerTier.Vip]: (amountInCents) => Math.round(amountInCents * DISCOUNT_RATE.VIP),
  [CustomerTier.Partner]: (amountInCents) => Math.round(amountInCents * DISCOUNT_RATE.PARTNER),
};

export function calculateNetTotal(amountInCents: number, tier: CustomerTier): number {
  return amountInCents - DISCOUNT_BY_TIER[tier](amountInCents);
}
```

Python dispatch table + frozen domain record:

```python
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

OrderTier = Literal["standard", "vip", "partner"]
DiscountFn = Callable[[int], int]


@dataclass(frozen=True, slots=True)
class OrderQuote:
    gross_amount: int
    discount_amount: int
    net_amount: int


DISCOUNT_BY_TIER: dict[OrderTier, DiscountFn] = {
    "standard": lambda amount: 0,
    "vip": lambda amount: round(amount * 0.10),
    "partner": lambda amount: round(amount * 0.15),
}


def calculate_order_quote(gross_amount: int, tier: OrderTier) -> OrderQuote:
    discount_amount = DISCOUNT_BY_TIER[tier](gross_amount)
    return OrderQuote(
        gross_amount=gross_amount,
        discount_amount=discount_amount,
        net_amount=gross_amount - discount_amount,
    )
```

Go consumer-owned narrow port + factory closure:

```go
package order

import "context"

type OrderId string

type Order struct {
	ID          OrderId
	TotalAmount int
}

type FetchOrderFunc func(ctx context.Context, orderId OrderId) (Order, error)

func NewFetchOrderTotal(fetchOrder FetchOrderFunc) func(ctx context.Context, orderId OrderId) (int, error) {
	return func(ctx context.Context, orderId OrderId) (int, error) {
		currentOrder, err := fetchOrder(ctx, orderId)
		if err != nil {
			return 0, err
		}
		return currentOrder.TotalAmount, nil
	}
}
```

### Pipeline & Guard Clauses — flatten control flow

Keep nesting ≤ 3 (`arch/no-deep-nesting`). Exit invalid states at the top with
guard clauses, then compose named pure steps:

```ts
export function calculateInvoiceTotal(itemList: readonly { readonly price: number; readonly quantity: number }[]): number {
  if (itemList.length === 0) return 0;
  return itemList
    .filter((item) => item.quantity > 0)
    .map((item) => item.price * item.quantity)
    .reduce((sum, lineTotal) => sum + lineTotal, 0);
}
```

### Parse, don't validate — boundary adapter

Contain `unknown` / raw dicts inside the adapter; return a typed value or an
explicit error so Functional Core never re-checks raw shapes:

```ts
export type CreateOrderInput = {
  readonly customerId: string;
  readonly quantity: number;
};

export function parseCreateOrderInput(payload: unknown): CreateOrderInput | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.customerId !== 'string' || record.customerId.length === 0) return null;
  if (typeof record.quantity !== 'number' || !Number.isInteger(record.quantity) || record.quantity <= 0) return null;
  return { customerId: record.customerId, quantity: record.quantity };
}
```

## Refactoring existing OOP or tangled code

Refactor in small behavior-preserving steps, keeping tests green after each move:

1. **Extract pure core from mixed I/O**: find calculations and `if` branches interleaved with DB/HTTP calls (`arch/pure-core-no-io`); move them into pure functions taking plain data and returning decisions/values.
2. **Dissolve 1-method classes and inheritance**: turn `class XService { constructor(deps) {} run(input) {} }` into `createX(deps) => (input) => ...` (`arch/no-stateless-class`), and replace `extends` hierarchies with injected strategy functions (`arch/no-class-inheritance`).
3. **Flatten branches and flags**: split boolean-flag functions into two named functions (`arch/no-boolean-flag-param`), turn 4+ `else if` ladders into lookup tables (`arch/dispatch-over-if-chain`), and replace parameter mutations with new return values (`arch/no-param-mutation`).
4. **Lock the seam**: move internal helpers behind `src/<feature>/index.*`, run `$ARCH verify`, run `$ARCH step suite`, and run `$ARCH sync --write` so the boundary cannot regress.

# Structure — flat features, pure core, thin shell

## Flat feature layout

Start small and stay flat. Folder structure mirrors domain capabilities, not
technical layers:

1. **One small capability (≤ 150 lines)**: a single feature folder with `index.ts` and `order.ts` (plus `order.test.ts`).
2. **Standard feature (2 to 7 files)**: one flat folder `src/<feature>/` containing:
   - `index.*` — public entry and composition root; the only file other features may import (`arch/feature-entry`).
   - `<entity>.*`, `<entity>-<capability>.*` — Functional Core: immutable domain types, state transitions, calculations, validations.
   - `<entity>-repository.*`, `<entity>-gateway.*`, `<entity>-client.*`, `<entity>-adapter.*`, `<entity>-store.*` — Imperative Shell adapters.
   - `<entity>.test.*` — colocated unit and property tests.
3. **Large feature (> 7 source files)**: split at most one level inside the feature (`src/<feature>/core/` and `src/<feature>/adapters/`), keeping `src/<feature>/index.*` as the single entry. Deeper folder trees fail `arch/flat-feature`.

Rules that keep the tree navigable:

- Never create `utils`, `helpers`, `common` or `misc` files (`arch/no-junk-file`). Name the file for the concept (`money-format.ts`, `retry-policy.ts`).
- Put shared code in `src/shared/` only on the third independent consumer (rule of three). `shared` depends on no feature (`uses: []`).
- Never allow a dependency cycle between files or features (`arch/no-cycle`). If feature A and feature B both need a type or pure rule, move that pure rule to a third domain module or `shared/`.
- Keep imports as simple as possible: order imports in 3 flat groups (external packages → `shared` / target feature `index` → sibling files), never climb more than 2 parent levels (`arch/no-deep-relative-import`), and never cascade re-exports (`arch/no-import-cascade`: no `export *`, no re-exporting from another folder, no relay re-exports outside `index.*`).
- Group constants, magic numbers and magic strings into named enums or `as const` objects paired with union types (`arch/no-magic-value`).

## Functional core and imperative shell

Separate **deciding** from **doing**:

- **Functional Core** (every non-adapter, non-entry module):
  - Pure functions over immutable data: same inputs always return the same output.
  - Zero I/O imports or calls (`arch/pure-core-no-io`), zero wall-clock or random calls (`arch/explicit-clock-random`), zero `any` (`arch/no-any-outside-adapter`), zero parameter mutation (`arch/no-param-mutation`), zero mutable module globals (`arch/no-module-let`).
  - Needs current time, an ID or dynamic configuration? Take `currentTimestamp`, `generateOrderId` or `pricingConfig` as an explicit parameter.
  - Tested directly with plain values — zero mocks, zero network, zero database.
- **Imperative Shell** (adapters, routes, controllers, CLI, `index` entry):
  - Parses raw external input (`unknown`, JSON, SQL row, form body) once at the boundary into narrow domain types (*parse, don't validate*).
  - Runs a linear sequence: **fetch → compute (pure core) → persist/respond**.
  - Contains minimal branching: business `if` statements belong in the pure core, not in the adapter.

```ts
export type OrderId = string & { readonly __brand: 'OrderId' };
export const OrderStatus = {
  Pending: 'pending',
  Paid: 'paid',
  Cancelled: 'cancelled',
} as const;
export type OrderStatus = (typeof OrderStatus)[keyof typeof OrderStatus];

export type OrderItem = {
  readonly productId: string;
  readonly unitPriceInCents: number;
  readonly quantity: number;
};

export type Order = {
  readonly orderId: OrderId;
  readonly orderStatus: OrderStatus;
  readonly itemList: readonly OrderItem[];
  readonly updatedTimestamp: string;
};

export type Result<TValue, TError extends string> =
  | { readonly ok: true; readonly value: TValue }
  | { readonly ok: false; readonly errorCode: TError };

export type CancelOrderResult = Result<Order, 'order_not_found' | 'order_already_paid'>;

export function cancelPendingOrder(order: Order | null, currentTimestamp: string): CancelOrderResult {
  if (!order) return { ok: false, errorCode: 'order_not_found' };
  if (order.orderStatus === OrderStatus.Paid) return { ok: false, errorCode: 'order_already_paid' };
  return {
    ok: true,
    value: { ...order, orderStatus: OrderStatus.Cancelled, updatedTimestamp: currentTimestamp },
  };
}
```

And the thin shell factory wired in `index.ts`:

```ts
import { cancelPendingOrder, type CancelOrderResult, type Order, type OrderId } from './order';

export type CancelOrderPorts = {
  readonly fetchOrder: (orderId: OrderId) => Promise<Order | null>;
  readonly saveOrder: (order: Order) => Promise<void>;
  readonly getTimestamp: () => string;
};

export function createCancelOrder(ports: CancelOrderPorts) {
  return async (orderId: OrderId): Promise<CancelOrderResult> => {
    const currentOrder = await ports.fetchOrder(orderId);
    const result = cancelPendingOrder(currentOrder, ports.getTimestamp());
    if (result.ok) await ports.saveOrder(result.value);
    return result;
  };
}
```

## Scaffolding contracts

When asked for an empty architecture or module scaffold (`--kind scaffold`):

1. Define immutable domain `type` aliases (never `interface`), generics, branded IDs and discriminated result/error unions in `<feature>/<entity>.*`.
2. Define narrow port function types (or 1–3 method `Protocol` / Go consumer `interface`) next to the shell factory that consumes them.
3. Keep stubs compiling and obviously empty — no fake business rules, no comments, no `archi-*.md` file:
   - Pure functions awaiting implementation throw `new Error('not_implemented')` / `raise NotImplementedError` / `return Order{}, ErrNotImplemented` so contract tests start red.
   - Test/in-memory stub factories use `create<Entity>Stub()` (`create` is an approved `naming-convention` prefix).
4. Run `arch sync --write` so the scaffold's module boundaries and public `entry` doors live in `done-gate.json`, enforced on every future task.

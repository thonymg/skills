# Language-Specific Rules

All rules use ONLY approved prefixes and suffixes from the master vocabulary in SKILL.md.

---

## JavaScript / TypeScript

| Element | Convention | Approved Pattern | Example |
|:--------|:-----------|:-----------------|:--------|
| Variables | camelCase | `[Entity/Attribute Suffix]` | `userName`, `orderStatus`, `totalAmount` |
| Booleans | camelCase | `[Verify Prefix] + [Entity/Attribute]` | `isActive`, `hasPermission`, `canEdit` |
| Functions | camelCase | `[Action Prefix] + [Entity Suffix]` | `getUserById()`, `calculateTotal()` |
| Classes | PascalCase | `[Entity] + [Infra Suffix]` | `UserService`, `OrderRepository` |
| Interfaces (TS) | PascalCase | `[Entity] + [Infra Suffix]` | `UserRepository`, `PaymentGateway` |
| Types (TS) | PascalCase | `[Entity] + [Attribute Suffix]` | `OrderStatus`, `UserRole` |
| Enums (TS) | PascalCase + SCREAMING values | `[Entity] + Enum` | `enum OrderStatusEnum { PENDING, ACTIVE }` |
| Constants | SCREAMING_SNAKE_CASE | `[ENTITY]_[ATTRIBUTE]` | `MAX_RETRY_COUNT`, `API_BASE_URL` |
| React components | PascalCase | `[Entity] + [UI Suffix]` | `UserCard`, `OrderListPage` |
| React hooks | camelCase | `use + [Entity Suffix]` | `useAuth`, `useCart`, `useOrderList` |
| Event handlers | camelCase | `handle + [Entity] + [UI/Attribute]` | `handleSubmitButton`, `handleEmailChange` |
| Files (utils/services) | kebab-case | `[entity]-[infra-suffix].ts` | `user-service.ts`, `order-mapper.ts` |
| Files (components) | PascalCase | `[Entity][UISuffix].tsx` | `UserCard.tsx`, `OrderListPage.tsx` |

### TypeScript Specifics
```typescript
type UserId = string
type OrderStatus = 'pending' | 'active'

interface UserRepository { }
interface PaymentGateway { }

function getById<TEntity>(id: string): TEntity
function mapList<TInput, TOutput>(list: TInput[]): TOutput[]

interface CreateOrderDTO {
  userId: string
  items: Item[]
  totalAmount: number
}

interface UpdateUserNameDTO {
  userId: string
  userName: string
}
```

---

## Svelte

| Element | Convention | Approved Pattern | Example |
|:--------|:-----------|:-----------------|:--------|
| Component files | PascalCase or kebab-case | `[Entity][UISuffix].svelte` / `[entity]-[ui-suffix].svelte` | `UserCard.svelte`, `order-list.svelte` |
| SvelteKit route files | framework exempt (`+` / `[`) | `+page.svelte`, `+layout.svelte`, `[id].svelte` | `+page.svelte`, `[id].svelte` |
| `<script>` identifiers | camelCase / PascalCase / SCREAMING_SNAKE_CASE | Same as TypeScript / JavaScript | `fetchOrderList()`, `orderStatus`, `MAX_RETRY_COUNT` |
| `$props()` bindings | camelCase | `[Entity/Attribute Suffix]` | `let { userId, orderStatus } = $props()` |
| `{#snippet}` names | camelCase | `[entity][UISuffix]` | `{#snippet orderItem(order)}` |

### Svelte Specifics
```svelte
<script lang="ts">
  const MAX_RETRY_COUNT = 3
  let {
    userId,
    orderStatus,
    onSelect: handleOrderSelect,
  } = $props()

  function fetchOrderList() { }
</script>

{#snippet orderItem(order)}
  <span>{order.orderStatus}</span>
{/snippet}
```

---

## Python

| Element | Convention | Approved Pattern | Example |
|:--------|:-----------|:-----------------|:--------|
| Variables | snake_case | `[entity/attribute_suffix]` | `user_name`, `order_status`, `total_amount` |
| Booleans | snake_case | `[verify_prefix]_[entity/attribute]` | `is_active`, `has_permission`, `can_edit` |
| Functions | snake_case | `[action_prefix]_[entity_suffix]` | `get_user_by_id()`, `calculate_total()` |
| Classes | PascalCase | `[Entity] + [InfraSuffix]` | `UserService`, `OrderRepository` |
| Private methods | _snake_case | `_[action_prefix]_[entity]` | `_validate_input()`, `_fetch_user()` |
| Very private | __snake_case | `__[action_prefix]_[entity]` | `__hash_password()` |
| Constants | SCREAMING_SNAKE_CASE | `[ENTITY]_[ATTRIBUTE]` | `MAX_RETRY_COUNT = 3` |
| Modules/files | snake_case | `[entity]_[infra_suffix].py` | `user_service.py`, `order_repository.py` |
| Packages | snake_case | `[entity]_[domain]/` | `user_management/`, `order_processing/` |

### Python Specifics
```python
from typing import Optional, List
from dataclasses import dataclass

def get_user(user_id: str) -> Optional[User]: ...
def fetch_order_list() -> List[Order]: ...
def is_email_valid(email: str) -> bool: ...

@dataclass
class UserDTO:
    user_id: str
    user_name: str
    is_active: bool = True
    total_order_count: int = 0

from enum import Enum
class OrderStatusEnum(Enum):
    PENDING = "pending"
    ACTIVE = "active"
    CANCELLED = "cancelled"
```

---

## Ruby / Ruby on Rails

| Element | Convention | Approved Pattern | Example |
|:--------|:-----------|:-----------------|:--------|
| Variables | snake_case | `[entity/attribute_suffix]` | `user_name`, `order_status` |
| Booleans (predicates) | snake_case + `?` | `[entity/attribute]?` | `active?`, `paid?` — replaces the `is_`/`has_` prefix |
| Methods | snake_case | `[action_prefix]_[entity_suffix]` | `fetch_order_list`, `calculate_total` |
| Bang methods | snake_case + `!` | `[action_prefix]_[entity]!` | `save_order!` (raises on failure) |
| Classes / Modules | PascalCase | `[Entity] + [InfraSuffix]` | `OrderService`, `PaymentGateway` |
| Constants | SCREAMING_SNAKE_CASE | `[ENTITY]_[ATTRIBUTE]` | `MAX_RETRY_COUNT = 3` |
| Files | snake_case = class name | `[entity]_[infra_suffix].rb` | `order_service.rb` |
| Symbols / hash keys | snake_case | `[entity/attribute]` | `:order_status`, `user_id:` |

### Rails specifics

| Element | Convention | Example |
|:--------|:-----------|:--------|
| Model | singular PascalCase entity | `Order` → `app/models/order.rb` |
| Table | plural snake_case | `orders`, `order_items` |
| Controller | plural entity + `Controller` | `OrdersController` → `orders_controller.rb` |
| REST actions | fixed set, exempt from prefix rule | `index`, `show`, `new`, `edit`, `create`, `update`, `destroy` |
| Job | `[Action][Entity]Job` (framework exception: verb-first allowed) | `ProcessPaymentJob` |
| Mailer | `[Entity]Mailer`, methods = prefix rules | `OrderMailer#send_confirmation` |
| Migration | class verb-first + timestamped snake file (framework exception) | `CreateOrders` → `20240101120000_create_orders.rb` |
| Policy (Pundit) | `[Entity]Policy`, predicates end in `?` | `OrderPolicy#update?` |
| Service | `[Action][Entity]Service` or `[Entity]Service` | `ProcessOrderPaymentService` |
| Routes / params | snake_case | `resources :order_items` |
| Boolean columns | bare attribute + predicate reads | column `active`, code `user.active?` |

### Ruby Specifics

```ruby
def active?
  status == "active"
end

def save_order!
  raise OrderError unless save_order
end

class ProcessOrderPaymentService
  def call(order_id:)
  end
end
```

---

## Go

| Element | Convention | Approved Pattern | Example |
|:--------|:-----------|:-----------------|:--------|
| Package-level identifiers (`func`, methods, `type`, `var`, `const`) | MixedCaps (`camelCase` unexported, `PascalCase` exported) | `[Prefix] + [Entity]` / `[Entity] + [Infra/Attr Suffix]` | `FetchUser()`, `calculateOrderTotal()`, `OrderService`, `orderStatus` |
| Constructors | MixedCaps with `New` / `new` prefix | `New[Entity][InfraSuffix]` | `NewOrderService()`, `NewUserRepository()` |
| Panic-on-error helpers | MixedCaps with `Must` / `must` prefix | `Must[Action][Entity]` | `MustParseConfig()`, `MustBuildQuery()` |
| Constants | MixedCaps (no `SCREAMING_SNAKE_CASE` in Go) | `[Entity][Attribute]` | `MaxRetryCount`, `defaultTimeoutInSeconds` |
| Files | snake_case (timestamped migrations exempt) | `[entity]_[infra_suffix].go` | `order_service.go`, `20240101_create_orders.go` |

### Go Specifics

Standard Go entry points, test/benchmark/fuzz functions, and stdlib interface methods are exempt from prefix checks (`main`, `init`, `Test*`, `Benchmark*`, `Example*`, `Fuzz*`, `String`, `GoString`, `Format`, `Error`, `Unwrap`, `Is`, `As`, `MarshalJSON`, `UnmarshalJSON`, `MarshalText`, `UnmarshalText`, `MarshalBinary`, `UnmarshalBinary`, `Scan`, `Value`, `ServeHTTP`, `Len`, `Less`, `Swap`, `Read`, `Write`, `Close`, `Seek`, `ReadFrom`, `WriteTo`, `Lock`, `Unlock`).

```go
type OrderService struct{}

const defaultTimeoutInSeconds = 30

func NewOrderService() *OrderService { return &OrderService{} }
func (s *OrderService) FetchOrder(orderId string) error { return nil }
func (s *OrderService) ServeHTTP(w http.ResponseWriter, r *http.Request) {}
```

---

## Java / Kotlin

| Element | Convention | Approved Pattern | Example |
|:--------|:-----------|:-----------------|:--------|
| Variables | camelCase | `[Entity/Attribute Suffix]` | `userName`, `orderStatus` |
| Booleans | camelCase | `[Verify Prefix] + [Entity/Attribute]` | `isActive`, `hasPermission` |
| Methods | camelCase | `[Action Prefix] + [Entity Suffix]` | `getUserById()`, `processPayment()` |
| Classes | PascalCase | `[Entity] + [Infra Suffix]` | `UserService`, `OrderRepository` |
| Interfaces | PascalCase | `[Entity] + [Infra Suffix]` | `UserRepository`, `PaymentGateway` |
| Enums | PascalCase + SCREAMING values | `[Entity] + [Enum]` | `enum OrderStatusEnum { PENDING, ACTIVE }` |
| Constants | SCREAMING_SNAKE_CASE | `[ENTITY]_[ATTRIBUTE]` | `MAX_RETRY_COUNT = 3` |
| Packages | all lowercase | domain hierarchy | `com.myapp.user.service` |
| Files | = class name | `[Entity][InfraSuffix].java` | `UserService.java`, `OrderRepository.java` |

### Kotlin Specifics
```kotlin
data class UserDTO(
    val userId: String,
    val userName: String,
    val isActive: Boolean = true,
    val totalOrderCount: Int = 0
)

sealed class OrderResult {
    data class Success(val order: Order) : OrderResult()
    data class Error(val errorMessage: String) : OrderResult()
    object Loading : OrderResult()
}

fun String.toSlug(): String = this.lowercase().replace(" ", "-")
fun User.isAdminUser(): Boolean = this.role == UserRoleEnum.ADMIN
fun Order.calculateTotal(): Double = items.sumOf { it.totalAmount }
```

---

## Dart / Flutter

| Element | Convention | Approved Pattern | Example |
|:--------|:-----------|:-----------------|:--------|
| Variables | camelCase | `[Entity/Attribute Suffix]` | `userName`, `orderStatus` |
| Booleans | camelCase | `[Verify Prefix] + [Entity/Attribute]` | `isActive`, `hasPermission` |
| Methods | camelCase | `[Action Prefix] + [Entity Suffix]` | `getUserById()`, `processPayment()` |
| Classes/Widgets | PascalCase | `[Entity] + [UI or Infra Suffix]` | `UserCard`, `OrderRepository` |
| Constants | camelCase (Dart convention) | `[entity][AttributeSuffix]` | `maxRetryCount`, `apiBaseUrl` |
| Files | snake_case | `[entity]_[suffix].dart` | `user_service.dart`, `order_card.dart` |
| Private variables | _ prefix + camelCase | `_[Entity/Attribute]` | `_isLoading`, `_sessionToken` |

### Flutter State Management
```dart
abstract class OrderEvent {}
class FetchOrderListEvent extends OrderEvent { }
class UpdateOrderStatusEvent extends OrderEvent {
  final String orderId;
  final OrderStatus orderStatus;
}

abstract class OrderState {}
class OrderLoadingState extends OrderState { }
class OrderLoadedState extends OrderState {
  final List<Order> orderList;
}
class OrderErrorState extends OrderState {
  final String errorMessage;
}

class UserCubit extends Cubit<UserState> { }
class CartCubit extends Cubit<CartState> { }

class CartNotifier extends ChangeNotifier { }
class UserNotifier extends ChangeNotifier { }
```

---

## SQL

| Element | Convention | Approved Pattern | Example |
|:--------|:-----------|:-----------------|:--------|
| Tables | snake_case, plural | `[entity_suffix]s` | `users`, `orders`, `order_items` |
| Primary keys | `id` or `[entity]_id` | `id`, `user_id`, `order_id` | — |
| Foreign keys | `[referenced_entity]_id` | `user_id`, `order_id` | — |
| Boolean columns | `[verify_prefix]_[attribute]` | `is_active`, `has_paid` | — |
| Timestamps | standard suffixes | `created_timestamp`, `updated_timestamp`, `deleted_timestamp` | — |
| Indexes | `idx_[table]_[columns]` | `idx_users_email` | — |
| FK constraints | `fk_[table]_[column]` | `fk_orders_user_id` | — |
| Unique constraints | `uq_[table]_[column]` | `uq_users_email` | — |
| Primary keys | `pk_[table]_[column]` | `pk_users_id` | — |
| Views | `vw_[entity]_[attribute]` | `vw_active_users`, `vw_order_summary` | — |
| Stored procedures | `sp_[action_prefix]_[entity]` | `sp_get_user_orders`, `sp_calculate_total` | — |

---

## CSS / SCSS

| Element | Convention | Approved Pattern | Example |
|:--------|:-----------|:-----------------|:--------|
| Classes | kebab-case | `[entity]-[ui-suffix]` | `.user-card`, `.order-list` |
| BEM Block | kebab-case | `[entity]-[ui-suffix]` | `.user-card` |
| BEM Element | `__` separator | `.[block]__[attribute]` | `.user-card__avatar` |
| BEM Modifier | `--` separator | `.[block]--[status]` | `.user-card--active` |
| CSS Variables | `--kebab-case` | `--[attribute]-[type]` | `--primary-color`, `--font-size-lg` |
| SCSS Variables | `$kebab-case` | `$[attribute]-[type]` | `$primary-color`, `$border-radius-md` |
| SCSS Mixins | kebab-case | `[action]-[entity/attribute]` | `@mixin flex-center`, `@mixin truncate-text` |

```scss
$primary-color: #3B82F6;
$border-radius-md: 8px;

.user-card {
  border-radius: $border-radius-md;

  &__avatar {
    width: 48px;
  }

  &__user-name {
    color: $primary-color;
  }

  &__order-count {
    font-weight: bold;
  }

  &--active {
    border: 2px solid $primary-color;
  }

  &--loading {
    opacity: 0.5;
  }
}
```

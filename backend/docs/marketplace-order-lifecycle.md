# Marketplace cart and order lifecycle

## Ownership and checkout shape

Each authenticated user has one persistent cart. It may contain active products from multiple verified NGOs. Checkout creates one customer `MarketplaceOrder` and one `SellerOrder` per seller NGO. Seller records contain only that seller's own item snapshots. The customer's seller-facing identity is limited to the customer's display name; email and phone are not selected.

The server uses live product price, seller, active state, and inventory at checkout. Client price and totals are never accepted. Order lines preserve product and organization names, currency, unit price, quantity, and line total at checkout, so later product edits do not change order history.

## Inventory accounting

`Product.inventory` is physical on-hand quantity. `Product.reservedInventory` is stock held for un-paid orders. Available stock is `inventory - reservedInventory`; the database enforces `0 <= reservedInventory <= inventory`. Checkout locks product rows in stable ID order and applies conditional reservation increments inside the same transaction that creates the order. Any failed reservation rolls back all order and reservation writes.

This phase has no paid or committed quantity. Cancellation and expiry release the reserved quantity exactly once, while physical inventory stays unchanged. When payment is integrated, the paid transition must atomically decrement both on-hand and reserved quantities (committing the sale); failed payment must release reservations. No API in this phase can mark an order paid or fulfill it.

Reservations expire 30 minutes after checkout. An application worker scans expired orders, and customer/seller API reads also process expiration in bounded batches. Release is guarded by the parent order's `AWAITING_PAYMENT` state and updates inventory and order state in one transaction. A seller cancellation cancels the entire unpaid parent checkout so all seller reservations are released consistently.

## States and audit history

Parent orders transition from `AWAITING_PAYMENT` to `CANCELLED` or `EXPIRED`; payment status remains `PENDING`. Seller orders transition from `AWAITING_PAYMENT` to `CANCELLED`. Fulfillment states such as packed, shipped, or completed are deliberately unavailable until payment processing exists. Every checkout, cancellation, and expiry writes an order event with actor, state transition, reason, and time. Checkout requests use a user-scoped UUID idempotency key.

## Operational requirements

Apply the additive migration before deploying the order API. Run real HTTP integration tests only when `backend/.env.test` identifies `127.0.0.1:5432/sevana_isolated_test`; the test asserts the connected PostgreSQL identity before inserting synthetic fixtures. Never use the application default database URL for test migration or data writes.

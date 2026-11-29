# Phase 2.8.1 — Cashfree sandbox integration

Updated 29 November 2026. This is a sandbox integration, not provider certification or production payment approval.

## Implemented

- The existing local simulator remains available as `cashfreeSandboxAdapter.js` for deterministic tests.
- `cashfreeAdapter.js` is a separate HTTP adapter pinned to `https://sandbox.cashfree.com/pg`, Cashfree API version `2026-01-01`, and dedicated `CASHFREE_SANDBOX_*` credentials. It requires `PAYMENTS_ENABLED=true`, `PAYMENT_PROVIDER=CASHFREE`, `PAYMENT_PROVIDER_MODE=sandbox`, and a non-production runtime. There is no production URL fallback.
- Marketplace checkout creates a provider order using the immutable commission snapshots and provider-confirmed seller references. NGO net amounts become Easy Split `order_splits`; platform commission remains the calculated residual. Donations use a separate workflow and have no marketplace split.
- Signed, raw-body webhooks remain the only confirmation path for payment and refund state. Browser checkout return is not treated as payment evidence. Refund requests are durably idempotent, split per seller, and remain processing until a signed provider event confirms the outcome.
- Organization payment readiness stores only legal intake and opaque vault references. Seller checkout is blocked unless provider onboarding, KYC, bank verification and settlement eligibility are confirmed. Admin payment operations are behind database-backed platform-admin authorization.
- `20261204100000_cashfree_provider_readiness` adds readiness enums/table and payment-attempt references. It was applied additively to the isolated test database only; no reset or `db push` was used.

## Verification boundary

The real Express HTTP integration suite uses synthetic users, NGOs, products, orders and provider responses. It intercepts the adapter HTTP transport; it does not contact Cashfree. Sandbox credentials/account access are unavailable in this test run, so actual Cashfree checkout, refund behavior and provider webhook delivery have not been certified. No live or external financial operation was initiated.

The test suite verifies database identity from `backend/.env.test` before fixture writes and refuses any target other than `127.0.0.1:5432/sevana_isolated_test`. It also checks the test database OID differs from `sevana_community`, and checks the applied migration history. Synthetic fixtures are retained in the isolated database for future testing.

## Provider API details

Cashfree sandbox API authentication uses `x-client-id`, `x-client-secret`, `x-api-version` and a UUID `x-idempotency-key` on mutations. The HTTP adapter validates order/refund response references, amount and currency; bounds request timeouts and retries; fixes the origin; rejects redirects; and exposes only safe error codes. Easy Split settlement lookup and reconciliation deliberately remain unavailable until the provider account contract and response model are confirmed.

Official references: [Create Order](https://www.cashfree.com/docs/api-reference/payments/latest/orders/create-order), [Create Refund](https://www.cashfree.com/docs/api-reference/payments/latest/refunds/create-refund), [Easy Split overview](https://www.cashfree.com/docs/api-reference/payments/latest/split/easy-split-overview), [Web checkout SDK](https://www.cashfree.com/devstudio/preview/pg/embed/webCheckout).

## Activation blockers

Before any production activation, obtain provider and legal approval for Sevana's contracting entity, donation and marketplace model, NGO legal forms, KYC/bank procedures, Easy Split vendor setup and partial refund rules. Confirm settlement and reconciliation APIs and reconcile provider fees separately from the immutable commission ledger. No secure document vault or automated provider onboarding integration is implemented. Do not treat locally stored readiness values as evidence of actual provider approval.

Configure only the dedicated sandbox keys in a separate environment, never in frontend code or the default production configuration. The tested HTTP transport was mocked with synthetic credentials, and no actual Cashfree sandbox credentials were read or used.

## Phase 2.8.2 official documentation review — 29 November 2026

The current public Cashfree references were reviewed on this date. The Payment API reference labels `2026-01-01` as its default version. It specifies `x-client-id`, `x-client-secret`, `x-api-version`, and UUID `x-idempotency-key`; Create Order returns `payment_session_id`, and documents `order_splits` as available only when Easy Split is enabled on the account. The pinned adapter version and order split field match those public docs. Checkout uses Cashfree's JavaScript SDK in `sandbox` mode with the returned payment session.

Cashfree's Dev Studio describes authenticating webhooks with signatures before processing. The current verifier computes HMAC-SHA256 over the timestamp concatenated with the exact raw request bytes and compares the Base64 signature. The Express webhook route preserves a raw JSON buffer. The public docs and Dev Studio provide webhook verification tooling, but delivery endpoint configuration, webhook secret mapping, event subscriptions/retries, and delivery behavior for this merchant account remain unverified.

The public Easy Split reference documents Create Vendor, static and post-payment splits, split/settlement lookup by order, vendor settlement/reconciliation, and sandbox-only endpoints to enable and inspect Easy Split. The Create Vendor reference requires vendor identity/contact, KYC details, and bank or UPI destination data; it says sandbox vendors made with its test details may become active automatically after roughly ten minutes. Public refund documentation exposes `refund_splits` and says sandbox refund outcomes can be selected through the `refund_note` values `SUCCESS`, `FAILED`, `PENDING`, or `ACTIVE`. These public descriptions do not prove this merchant's Easy Split capability, approved vendor records, refund split semantics, or status lifecycle. No provider-side onboarding or account-configuration endpoint was called.

The public Sandbox rate-limit defaults reviewed are 30 requests/minute for Create Order, 30 for Get Payments, 30 for Initiate Refund, and 20 for Get Settlements; provider dashboard settings may differ and are authoritative for this account. Public references also document 429 responses and rate-limit headers. Cashfree documents the Easy Split order detail endpoint `GET /pg/easy-split/orders/{order_id}`, including provider/vendor settlement details. The adapter intentionally keeps settlement retrieval and reconciliation unavailable until the merchant account contract, exact response schema, enabled features, and an actual sandbox response can be verified.

### Phase 2.8.2 certification result: incomplete

Credential-presence checks were limited to the ignored `backend/.env` and `backend/.env.test` and process environment; only boolean presence was inspected. No `CASHFREE_SANDBOX_CLIENT_ID`, `CASHFREE_SANDBOX_CLIENT_SECRET`, or `CASHFREE_SANDBOX_WEBHOOK_SECRET` was present. No sandbox merchant connection, webhook URL, or provider-approved test vendor references were available. Consequently, no Cashfree request was sent, no provider order/session or checkout was created, no Cashfree webhook was received, no refund was initiated, and no settlement/reconciliation request was run. Existing integration-test vendor references are synthetic and are not provider-approved test vendors.

The admin payment panel now labels the application path (`CASHFREE_SANDBOX_HTTP` versus not connected), explicitly reports sandbox connectivity as `NOT_CHECKED`, `MISSING_CREDENTIALS`, or blocked/not selected, and identifies the simulator as deterministic-tests-only. Configured keys are not treated as a successful connection. This report remains an implementation/documentation review only; Phase 2.8.2 is **not sandbox-certified**.

Account-specific items still required are sandbox credentials in ignored dedicated configuration, the webhook signing-secret mapping and a reachable configured webhook URL, Easy Split activation/status for the exact merchant, provider-approved test vendor account(s), and written confirmation of the account's vendor KYC/bank and split/refund/settlement capabilities.

Official references reviewed: [Create Order](https://www.cashfree.com/docs/api-reference/payments/latest/orders/create-order), [Web Checkout SDK](https://www.cashfree.com/devstudio/preview/pg/embed/webCheckout), [Webhook verification](https://www.cashfree.com/devstudio/preview/pg/tools/webhookVerification), [Create Refund](https://www.cashfree.com/docs/api-reference/payments/latest/refunds/create-refund), [Easy Split overview](https://www.cashfree.com/docs/api-reference/payments/latest/split/easy-split-overview), [Create Vendor](https://www.cashfree.com/docs/api-reference/payments/latest/easy-split/create-vendor), [Get Split and Settlement Details by Order ID](https://www.cashfree.com/docs/api-reference/payments/latest/easy-split/get-split-and-settlement-details-by-orderid), [Easy Split sandbox status](https://www.cashfree.com/docs/api-reference/payments/latest/simulation/fetch-easy-split-sandbox-status), [Sandbox test data](https://www.cashfree.com/docs/api-reference/payments/data-to-test-integration), [API rate limits](https://www.cashfree.com/docs/api-reference/payments/rate-limits).

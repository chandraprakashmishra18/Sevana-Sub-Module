# Phase 2.8 — provider evaluation and sandbox boundary

Updated 29 November 2026. This is an engineering evaluation, not legal, tax, eligibility or pricing approval.

## Recommendation: Cashfree Easy Split as the first sandbox candidate

Cashfree's official Easy Split overview describes vendor onboarding, order-level static splits, split-after-payment, vendor settlement detail, refunds, on-demand transfers and vendor reconciliation. Its marketplace product page describes multiple vendors on one order and vendor adjustments for refunds, including after settlement. That maps directly to Sevana's independently selling NGOs, one customer order containing multiple sellers, and seller-level refunds. This is a technical fit only: there are no credentials, account approval, NGO eligibility confirmation or sandbox API certification in this repository session.

Razorpay Route is also a viable candidate: its official Route page describes multiple seller transfers, settlement control, reversals and webhook events; its reporting documentation covers transfer/reversal and settlement reports. The available refund material needs particular care for partial refunds across multiple linked accounts; transfer reversal, customer refund, and transfer settlement are distinct ledger facts.

| Sevana requirement | Cashfree Easy Split | Razorpay Route | Sevana decision/gate |
|---|---|---|---|
| Multiple independent NGO sellers, one order | Explicitly supports assigning multiple vendors and vendor amounts to one order. | Explicitly supports multiple linked accounts/transfers on one payment/order. | Verify practical vendor/account limits and supported NGO legal forms in writing. |
| 10% configurable Sevana commission | Vendor shares can be assigned as amounts; remainder is merchant share. | Sevana can define transfer amounts and retain residual amount. | Preserve the local immutable 10% snapshot; compare every outbound split total against it. |
| Per-NGO settlements and reconciliation | Vendor settlement detail, settlement lookups and vendor reconciliation documented. | Linked-account settlement reports and transfer/reversal reports documented. | Confirm export/API coverage, timing, holds, reserve and settlement identifiers. |
| Full and partial refunds | Product material describes split refund allocation and post-settlement adjustments. | Refunds and transfer reversals are available; partial refund across several linked accounts requires deliberate per-transfer allocation. | Confirm recovery when vendor balance is insufficient and failed/late refund behavior. |
| Separate donations | Easy Split requires its Cashfree PG collection flow. | Route is a marketplace transfer product on top of Razorpay payments. | Obtain explicit approval for donation collection and marketplace goods on same Sevana entity/account. Keep donation workflow and ledgers separate and charge no marketplace commission on donations. |
| NGO onboarding/KYC | Vendor creation/update and optional bank verification are described; actual KYC status and requirements are account-specific. | Linked-account onboarding and provider checks are account-specific. | Do not create/enable sellers until provider confirms legal form, KYC complete and settlement eligible. |
| Public pricing signal | Cashfree product page currently advertises Easy Split add-on pricing at 0.2–0.25% plus standard collection charges. | Route page advertises transfer add-on pricing (currently 0.1% promotional versus 0.25% standard on the page) plus payment-gateway pricing. | Marketing rates are not a Sevana quote. Obtain complete signed fees incl GST, MDR, refunds, reversals, chargebacks and settlement. |

Official documentation consulted:

- Cashfree [Easy Split API overview](https://www.cashfree.com/docs/api-reference/payments/latest/split/easy-split-overview), [Easy Split product, pricing and refund allocation](https://www.cashfree.com/easy-split/split-payment-gateway/), [vendor account verification](https://www.cashfree.com/blog/vendor-account-verification-easy-split/), [PG sandbox simulation](https://www.cashfree.com/docs/api-reference/payments/previous/v2023-08-01/simulation/simulate-payment).
- Razorpay [Route product and pricing](https://razorpay.com/route/), [Route transfer settlement report](https://axisbank-docs.razorpay.com/route/reporting/), [refund API overview](https://hdfcbank-collectnow-docs.razorpay.com/api/refunds/), [webhook guidance](https://hdfcbank-collectnow-docs.razorpay.com/webhooks/).

## Written provider, risk, and counsel confirmations before activation

1. Acceptance of Sevana's actual contracting entity, operating model, charitable/nonprofit status, marketplace activity, and each NGO legal form; whether each NGO must contract separately.
2. Merchant of record, customer-facing seller/issuer, fund flow, provider/Sevana responsibilities, and written legal/compliance approval for collection/split structure under current Indian payment aggregator requirements.
3. Whether donation solicitation/collection and sale of goods may coexist in the same provider account/product; treatment of restricted, foreign, or FCRA-related donations; permitted domestic payment rails/currencies.
4. Required organization registration evidence, PAN/GST (where applicable), representative/beneficial-owner checks, bank proof, consent, data retention and KYC refresh requirements; exact status webhook/report semantics.
5. Vendor/link-account count and amount limits, seller-country constraints, activation timelines, supported settlement cycles, holds, reserves, negative balances and recovery methods.
6. Written itemized fees and tax treatment for PG/MDR, Easy Split/Route transfers, settlements, refunds, reversals, chargebacks, instant settlement and failed transfers.
7. Multi-seller partial refund allocation rules before and after settlement; whether vendor balances are debited, future settlement netted, or a separate recovery is required; outcomes for insufficient vendor balance and refund failure.
8. Webhook signature versioning, retry window, event IDs, ordering, duplicate delivery, settlement and reversal event types, API polling/reconciliation limits, report retention and escalation SLA.
9. Whether the 10% commission, refund commission reversal, and order-specific allocation approach are supported contractually; treatment of gateway fees separate from commission.
10. Approved sandbox accounts, test vendors/NGO profiles, and a provider-owned test procedure; production activation must remain a distinct change after certification.

## Adapter status and safety boundary

`src/services/cashfreeSandboxAdapter.js` is a local simulator behind explicit opt-ins: payments enabled, Cashfree selected, sandbox mode, simulator flag, non-production `NODE_ENV`, and a synthetic/test webhook secret. It emits only synthetic identifiers and signed Cashfree-shaped events. It has no HTTP client and does not call either Cashfree sandbox or production. It cannot create a real Cashfree checkout, initiate refunds, transfer funds, query settlements, or reconcile provider data. Its `apiOrigin` identifies the documented sandbox base for later implementation; the simulator never requests that URL. Live payment processing remains disabled unless the existing explicit payment flag is changed, and no such configuration was changed here.

The existing webhook processor remains the only path for changing payment state; it validates raw-body signatures and performs idempotent transactional updates. Do not accept a browser redirect as payment confirmation. Before adapting actual API operations, persist provider IDs as provider references separate from Sevana IDs and route every verified event through `processVerifiedWebhook` and the existing commission/refund/settlement ledgers. Do not bypass audit events or report a settlement/refund as complete before provider evidence is reconciled.

## Remaining implementation specifications

### NGO seller readiness (not yet backed by database or API)

Add a platform-admin-only readiness record keyed by organization, with legal identity and registration evidence status; PAN/bank/KYC document references kept in an approved encrypted document vault (never raw PAN, bank numbers or uploads in logs/public responses); authorized representative identity/reference and consent; provider vendor/account reference; provider onboarding/KYC status; bank verification; settlement eligibility and review timestamps/actor. Provider approval must be provider-confirmed. A local record marked `READY` must not itself authorize a settlement: gate every seller checkout split on provider-confirmed status and account capability. Audit every field/status change. No document vault currently exists, so secure upload/storage is a prerequisite to accepting documents.

### Platform-admin operations console (not yet implemented)

Under DB-revalidated platform-admin authorization, add paginated read-only views for provider configuration mode (redacted; never secrets), onboarding status, payment status/provider references, webhook event digest/status, refund status, seller settlement status, and reconciliation exceptions. Add audited, reason-required actions only for supported local operations. Provider status cannot be manually asserted as completed. Never return raw webhook bodies, signatures, PAN, bank details or document URLs.

### Workflow gates

- Marketplace checkout must create the local order and seller-order snapshots first, calculate each seller's net and the exact platform commission using the existing immutable snapshots, then create a provider payment attempt with a stable provider idempotency/reference. No provider split may exceed the captured total or silently recalculate the commission.
- Donations require a separate intent and recipient/campaign snapshot, no marketplace commission, separate reporting and the same verified-webhook state machine. Do not promise tax deductibility without independently verified recipient approval.
- Refund operations need durable idempotency, provider evidence, per-seller allocation, commission reversal, and separate provider fee accounting; a failed provider refund must not be marked successful locally.
- Reconciliation must persist provider settlement/split references and discrepancies as exceptions, preserve source timestamps and amounts, and never manufacture settlement completion.

## Verification boundary for this run

The configured `.env.test` identifies `127.0.0.1:5432/sevana_isolated_test`, but a live Prisma identity query failed because PostgreSQL at `127.0.0.1:5432` was unreachable. Therefore no migrations or database writes were attempted. No provider sandbox credentials were available or used. Unit/contract tests can verify the simulator only; real provider sandbox, HTTP/database order-to-payment flow, donation flow, seller splits, refunds and settlement reconciliation remain uncertified.

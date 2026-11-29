# Marketplace commission and refund accounting

## Rate and order snapshots

`MarketplaceCommissionConfig` is the persistent singleton `MARKETPLACE` setting. The additive migration seeds `10.00` percent. Platform admin reads and changes pass through the existing database-backed `/api/admin` guard. A change and its before/after values, administrator, reason, and timestamp are written atomically to `AdminAuditLog`. New orders read the current rate inside the checkout transaction. Legacy orders keep null commission fields because their historical rate is unknown.

Eligible basis is the exact eligible product subtotal (`MarketplaceOrderItem.lineTotal`). Shipping, taxes, and provider fees are outside the current basis. Amounts use integer cents and the percentage uses hundredths of a percent; each seller's commission is rounded independently to the nearest cent, half up. The order commission is the sum of those seller snapshots. `SellerOrder.sellerTotal` remains gross; `commissionAmount` and `netProceeds` are immutable snapshots. A future configuration change affects only new orders.

## Refund allocations and reversals

The provider-neutral refund ledger reserves an intent before any future provider call. It checks the captured payment's remaining refundable amount and each seller's remaining eligible gross before writing an intent. Marketplace refund intents must allocate their eligible product amount to seller orders on the same marketplace order, and allocation totals must equal the refund amount. The current API intentionally does not initiate provider refunds.

A signed successful refund webhook marks the refund record successful, then applies one reversal per seller allocation. Reversal rows link uniquely to both the allocation and refund record. Cumulative commission reversal is rounded from the cumulative refunded seller subtotal against the immutable commission snapshot, so multiple partial refunds reconcile exactly to the original commission at full refund. Cumulative eligible refunds cannot exceed seller gross. Duplicate provider events and duplicate allocation application do not create duplicate reversals.

For settlement entries still `NOT_STARTED`, a confirmed refund reduces the unstarted settlement amount by the seller net proceeds reversal. If settlement already started, the service records a reconciliation exception for provider adjustment; it does not falsify provider settlement state. Missing or inconsistent seller allocations and legacy orders without commission snapshots are also sent to reconciliation review. A provider fee is never guessed or folded into commission.

## Seller visibility and operational limits

The seller order endpoint is scoped by the authenticated organization context. It returns gross eligible sales, current commission after reversals, eligible refunds, net proceeds before provider charges, provider fees as unknown, and settlement entries. A settlement marked `SETTLED` without a provider settlement reference is shown as unverified. Net proceeds are an accounting figure, not a statement that funds were received.

Payment collection, provider refund calls, vendor transfers, and reconciliation integrations remain disabled pending provider selection, onboarding, and sandbox certification.

const { toCents, centsText, proportionalCommissionReversal } = require("./marketplaceCommission");

async function recordCommissionReconciliation(tx, refund, payment, code) {
  await tx.paymentReconciliationRecord.upsert({
    where: { provider_externalReference: { provider: payment.provider || "INTERNAL", externalReference: `commission-refund:${refund.id}` } },
    create: { provider: payment.provider || "INTERNAL", externalReference: `commission-refund:${refund.id}`, recordType: "COMMISSION_REFUND", localReference: refund.id,
      amount: refund.amount, currency: refund.currency, status: "MISMATCH", discrepancyCode: code },
    update: { status: "MISMATCH", discrepancyCode: code },
  });
}

async function applyConfirmedCommissionRefund(tx, refundRecordId) {
  const refund = await tx.refundRecord.findUnique({ where: { id: refundRecordId }, include: { paymentTransaction: true } });
  if (!refund || refund.paymentTransaction.workflow !== "MARKETPLACE" || !refund.paymentTransaction.marketplaceOrderId) return { applied: 0, skipped: true };
  const payment = refund.paymentTransaction;
  const orderId = payment.marketplaceOrderId;
  if (refund.sellerOrderId) {
    const seller = await tx.sellerOrder.findFirst({ where: { id: refund.sellerOrderId, orderId }, select: { id: true } });
    if (!seller) {
      await recordCommissionReconciliation(tx, refund, payment, "REFUND_SELLER_MISMATCH");
      return { applied: 0, requiresReview: true };
    }
    await tx.refundCommissionAllocation.upsert({
      where: { refundRecordId_sellerOrderId: { refundRecordId: refund.id, sellerOrderId: seller.id } },
      create: { refundRecordId: refund.id, sellerOrderId: seller.id, eligibleRefundAmount: refund.amount, currency: refund.currency }, update: {},
    });
  }
  const allocations = await tx.refundCommissionAllocation.findMany({ where: { refundRecordId: refund.id }, include: { sellerOrder: true, commissionReversal: true } });
  if (!allocations.length || allocations.some((allocation) => allocation.sellerOrder.orderId !== orderId || allocation.currency !== refund.currency || allocation.sellerOrder.currency !== refund.currency) ||
      allocations.reduce((sum, allocation) => sum + toCents(allocation.eligibleRefundAmount), 0n) !== toCents(refund.amount)) {
    await recordCommissionReconciliation(tx, refund, payment, "REFUND_ALLOCATION_REQUIRED_OR_MISMATCHED");
    return { applied: 0, requiresReview: true };
  }

  const plans = [];
  for (const allocation of allocations) {
    if (allocation.commissionReversal) continue;
    const seller = allocation.sellerOrder;
    if (seller.commissionAmount == null || seller.netProceeds == null) {
      await recordCommissionReconciliation(tx, refund, payment, "LEGACY_ORDER_HAS_NO_COMMISSION_SNAPSHOT");
      return { applied: 0, requiresReview: true };
    }
    const prior = await tx.commissionRefundReversal.findMany({ where: { sellerOrderId: seller.id }, select: { eligibleRefundAmount: true, commissionAmount: true } });
    const priorEligible = prior.reduce((sum, row) => sum + toCents(row.eligibleRefundAmount), 0n);
    const priorCommission = prior.reduce((sum, row) => sum + toCents(row.commissionAmount), 0n);
    const refundEligible = toCents(allocation.eligibleRefundAmount);
    const sellerGross = toCents(seller.sellerTotal);
    const cumulativeEligible = priorEligible + refundEligible;
    if (cumulativeEligible > sellerGross) {
      await recordCommissionReconciliation(tx, refund, payment, "CUMULATIVE_REFUND_EXCEEDS_SELLER_GROSS");
      return { applied: 0, requiresReview: true };
    }
    const cumulativeCommission = proportionalCommissionReversal(toCents(seller.commissionAmount), cumulativeEligible, sellerGross);
    const commissionReversal = cumulativeCommission - priorCommission;
    if (commissionReversal < 0n || commissionReversal > refundEligible) {
      await recordCommissionReconciliation(tx, refund, payment, "COMMISSION_REVERSAL_OUT_OF_RANGE");
      return { applied: 0, requiresReview: true };
    }
    plans.push({ allocation, seller, refundEligible, commissionReversal, sellerNetReversal: refundEligible - commissionReversal });
  }

  // Validate the complete refund allocation before applying any seller reversal, keeping multi-seller refunds atomic.
  let applied = 0;
  for (const plan of plans) {
    const { allocation, seller, refundEligible, commissionReversal, sellerNetReversal } = plan;
    await tx.commissionRefundReversal.create({ data: {
      refundRecordId: refund.id, allocationId: allocation.id, sellerOrderId: seller.id,
      eligibleRefundAmount: centsText(refundEligible), commissionAmount: centsText(commissionReversal),
      sellerNetProceedsAmount: centsText(sellerNetReversal), currency: allocation.currency,
    } });
    const sellerNetReversedRows = await tx.commissionRefundReversal.findMany({ where: { sellerOrderId: seller.id }, select: { sellerNetProceedsAmount: true } });
    const sellerNetReversed = sellerNetReversedRows.reduce((sum, row) => sum + toCents(row.sellerNetProceedsAmount), 0n);
    const remainingSellerProceeds = toCents(seller.netProceeds) - sellerNetReversed;
    if (remainingSellerProceeds < 0n) throw new Error("Commission refund reversal exceeded snapshotted seller proceeds.");
    await tx.sellerSettlement.updateMany({
      where: { sellerOrderId: seller.id, paymentTransactionId: payment.id, status: "NOT_STARTED" },
      data: { amount: centsText(remainingSellerProceeds) },
    });
    const alreadyStarted = await tx.sellerSettlement.findMany({ where: { sellerOrderId: seller.id, paymentTransactionId: payment.id, status: { not: "NOT_STARTED" } }, select: { id: true } });
    if (alreadyStarted.length) await recordCommissionReconciliation(tx, refund, payment, "REFUND_AFTER_SETTLEMENT_REQUIRES_PROVIDER_ADJUSTMENT");
    applied += 1;
  }
  return { applied, requiresReview: false, sellerOrderIds: allocations.map((allocation) => allocation.sellerOrderId) };
}

module.exports = { applyConfirmedCommissionRefund };

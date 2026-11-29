const crypto = require("node:crypto");
const prisma = require("../config/prisma");
const { toCents } = require("./marketplaceCommission");

class RefundIntentError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

async function createRefundIntent({ paymentTransactionId, idempotencyKey = crypto.randomUUID(), amount, currency, allocations = [], db = prisma }) {
  return db.$transaction(async (tx) => {
    const existing = await tx.refundRecord.findUnique({ where: { paymentTransactionId_idempotencyKey: { paymentTransactionId, idempotencyKey } }, include: { commissionAllocations: true } });
    if (existing) {
      const sameAllocations = allocations.length === existing.commissionAllocations.length && allocations.every((allocation) => existing.commissionAllocations.some((row) => row.sellerOrderId === allocation.sellerOrderId && toCents(row.eligibleRefundAmount) === toCents(allocation.eligibleRefundAmount)));
      if (toCents(existing.amount) !== toCents(amount) || existing.currency !== currency || !sameAllocations) throw new RefundIntentError("IDEMPOTENCY_KEY_REUSED", "Refund idempotency key was already used with different details.");
      return { refund: existing, replayed: true };
    }
    const payment = await tx.paymentTransaction.findUnique({ where: { id: paymentTransactionId }, include: { marketplaceOrder: true } });
    if (!payment) throw new RefundIntentError("PAYMENT_NOT_FOUND", "Payment record not found.");
    if (!["SUCCESSFUL", "PARTIALLY_REFUNDED"].includes(payment.status)) throw new RefundIntentError("PAYMENT_NOT_REFUNDABLE", "Only captured payments can be refunded.");
    if (currency !== payment.currency) throw new RefundIntentError("CURRENCY_MISMATCH", "Refund currency must match the captured payment.");
    const requestedCents = toCents(amount);
    if (requestedCents <= 0n) throw new RefundIntentError("INVALID_REFUND_AMOUNT", "Refund amount must be greater than zero.");

    const existingRefunds = await tx.refundRecord.findMany({ where: { paymentTransactionId, status: { in: ["REQUESTED", "PROCESSING", "SUCCESSFUL"] } }, select: { amount: true } });
    const reservedRefundCents = existingRefunds.reduce((sum, row) => sum + toCents(row.amount), 0n);
    if (reservedRefundCents + requestedCents > toCents(payment.amount)) throw new RefundIntentError("REFUND_LIMIT_EXCEEDED", "Cumulative refunds cannot exceed the captured payment amount.");

    if (payment.workflow === "MARKETPLACE") {
      if (!payment.marketplaceOrderId || !allocations.length || allocations.reduce((sum, row) => sum + toCents(row.eligibleRefundAmount), 0n) !== requestedCents) {
        throw new RefundIntentError("REFUND_ALLOCATION_REQUIRED", "Marketplace refunds require seller allocations equal to the refund amount.");
      }
      const seen = new Set();
      for (const allocation of allocations) {
        if (seen.has(allocation.sellerOrderId)) throw new RefundIntentError("DUPLICATE_SELLER_ALLOCATION", "A seller can appear only once per refund.");
        seen.add(allocation.sellerOrderId);
        const seller = await tx.sellerOrder.findFirst({ where: { id: allocation.sellerOrderId, orderId: payment.marketplaceOrderId }, select: { id: true, sellerTotal: true, currency: true } });
        if (!seller || seller.currency !== currency) throw new RefundIntentError("REFUND_SELLER_MISMATCH", "Refund allocations must reference sellers on this order and currency.");
        const priorAllocations = await tx.refundCommissionAllocation.findMany({ where: { sellerOrderId: seller.id, refundRecord: { is: { status: { in: ["REQUESTED", "PROCESSING", "SUCCESSFUL"] } } } }, select: { eligibleRefundAmount: true } });
        const allocated = priorAllocations.reduce((sum, row) => sum + toCents(row.eligibleRefundAmount), 0n) + toCents(allocation.eligibleRefundAmount);
        if (allocated > toCents(seller.sellerTotal)) throw new RefundIntentError("SELLER_REFUND_LIMIT_EXCEEDED", "Cumulative refunds cannot exceed the seller's eligible product subtotal.");
      }
    } else if (allocations.length) {
      throw new RefundIntentError("DONATION_REFUND_ALLOCATION_INVALID", "Donation refunds cannot contain marketplace seller allocations.");
    }

    const refund = await tx.refundRecord.create({ data: {
      paymentTransactionId, idempotencyKey, amount, currency, status: "REQUESTED",
      ...(payment.workflow === "MARKETPLACE" ? { commissionAllocations: { create: allocations.map((allocation) => ({ sellerOrderId: allocation.sellerOrderId, eligibleRefundAmount: allocation.eligibleRefundAmount, currency })) } } : {}),
    }, include: { commissionAllocations: true } });
    return { refund, replayed: false };
  }, { isolationLevel: "Serializable", maxWait: 10000, timeout: 20000 });
}

module.exports = { RefundIntentError, createRefundIntent };

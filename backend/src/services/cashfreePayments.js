const crypto = require("node:crypto");
const prisma = require("../config/prisma");
const { createCashfreeSandboxAdapter } = require("./cashfreeAdapter");

class CashfreeWorkflowError extends Error {
  constructor(code, status, message) { super(message); this.code = code; this.status = status; }
}
function cents(value) { const [whole, fraction = ""] = String(value?.toFixed ? value.toFixed(2) : value).split("."); return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0")); }
function cashfreeOrderId(prefix, uuid) { return `${prefix}_${uuid.replaceAll("-", "")}`; }

async function preparePayment({ workflow, targetId, userId, db }) {
  return db.$transaction(async (tx) => {
    const target = workflow === "MARKETPLACE"
      ? await tx.marketplaceOrder.findFirst({ where: { id: targetId, userId }, include: { sellerOrders: { include: { items: { select: { productId: true, quantity: true } }, organization: { select: { verificationStatus: true, paymentReadiness: { select: { provider: true, providerVendorReference: true, onboardingStatus: true, kycStatus: true, bankVerificationStatus: true, settlementEligible: true, providerConfirmedAt: true } } } } } } } })
      : await tx.donation.findFirst({ where: { id: targetId, donorUserId: userId }, include: { organization: { select: { verificationStatus: true } }, campaign: { select: { id: true, organizationId: true, status: true } } } });
    if (!target) throw new CashfreeWorkflowError("PAYMENT_TARGET_NOT_FOUND", 404, "Payment target not found.");
    let amount; let currency; let splits = []; let expiresAt = null;
    if (workflow === "MARKETPLACE") {
      if (!["AWAITING_PAYMENT", "PAYMENT_PROCESSING"].includes(target.status) || target.paymentStatus === "SUCCESSFUL") throw new CashfreeWorkflowError("ORDER_NOT_PAYABLE", 409, "Order is not awaiting payment.");
      if (!(target.reservationExpiresAt > new Date())) throw new CashfreeWorkflowError("RESERVATION_EXPIRED", 409, "The inventory reservation has expired. Create a new checkout.");
      if (target.currency !== "INR" || !target.sellerOrders.length) throw new CashfreeWorkflowError("ORDER_PAYMENT_UNSUPPORTED", 409, "This order cannot be paid through Cashfree.");
      const reserved = new Map();
      for (const seller of target.sellerOrders) for (const item of seller.items) reserved.set(item.productId, (reserved.get(item.productId) || 0) + item.quantity);
      const stock = await tx.product.findMany({ where: { id: { in: [...reserved.keys()] } }, select: { id: true, isActive: true, inventory: true, reservedInventory: true, organization: { select: { verificationStatus: true } } } });
      if (stock.length !== reserved.size || stock.some((product) => !product.isActive || product.organization.verificationStatus !== "VERIFIED" || product.reservedInventory < reserved.get(product.id) || product.inventory < product.reservedInventory)) {
        throw new CashfreeWorkflowError("INVENTORY_RESERVATION_INVALID", 409, "The order inventory reservation is no longer valid. Create a new checkout.");
      }
      for (const seller of target.sellerOrders) {
        const readiness = seller.organization.paymentReadiness;
        if (seller.status !== "AWAITING_PAYMENT" || seller.organization.verificationStatus !== "VERIFIED" || !readiness || readiness.provider !== "CASHFREE" || !readiness.providerVendorReference || readiness.onboardingStatus !== "APPROVED" || readiness.kycStatus !== "VERIFIED" || readiness.bankVerificationStatus !== "VERIFIED" || !readiness.settlementEligible || !readiness.providerConfirmedAt) {
          throw new CashfreeWorkflowError("SELLER_NOT_PROVIDER_APPROVED", 409, "Every seller must have provider-confirmed Cashfree onboarding and settlement eligibility.");
        }
        splits.push({ vendor: readiness.providerVendorReference, amount: seller.netProceeds.toFixed(2) });
      }
      const splitCents = splits.reduce((sum, split) => sum + cents(split.amount), 0n);
      if (splitCents + cents(target.commissionAmount || 0) !== cents(target.totalAmount) || splits.some((split) => cents(split.amount) <= 0n)) {
        throw new CashfreeWorkflowError("ORDER_ALLOCATION_MISMATCH", 409, "Seller splits do not match the stored order and commission snapshots.");
      }
      amount = target.totalAmount.toFixed(2); currency = target.currency; expiresAt = target.reservationExpiresAt;
    } else {
      if (!["PENDING", "PROCESSING"].includes(target.status) || !target.amount || !target.organizationId || target.organization?.verificationStatus !== "VERIFIED" || (target.campaignId && (target.campaign?.organizationId !== target.organizationId || target.campaign?.status !== "ACTIVE"))) {
        throw new CashfreeWorkflowError("DONATION_NOT_PAYABLE", 409, "Donation recipient or campaign is not eligible for payment.");
      }
      if (target.currency !== "INR") throw new CashfreeWorkflowError("DONATION_CURRENCY_UNSUPPORTED", 409, "Donation currency is not supported.");
      amount = target.amount.toFixed(2); currency = target.currency;
    }

    const idempotencyKey = target.id;
    const current = await tx.paymentTransaction.findUnique({ where: { workflow_idempotencyKey: { workflow, idempotencyKey } }, include: { attempts: { orderBy: { attemptNumber: "asc" }, take: 1 } } });
    if (current && current.status === "SUCCESSFUL") throw new CashfreeWorkflowError("PAYMENT_ALREADY_SUCCESSFUL", 409, "This payment has already succeeded.");
    let payment = current;
    if (!payment) payment = await tx.paymentTransaction.create({ data: { workflow, idempotencyKey, provider: "CASHFREE", amount, currency, status: "PENDING", ...(workflow === "MARKETPLACE" ? { marketplaceOrderId: target.id } : { donationId: target.id }) } });
    let attempt = payment.attempts?.[0] || await tx.paymentAttempt.findFirst({ where: { paymentTransactionId: payment.id }, orderBy: { attemptNumber: "asc" } });
    if (!attempt) attempt = await tx.paymentAttempt.create({ data: { paymentTransactionId: payment.id, attemptNumber: 1, idempotencyKey: crypto.randomUUID(), status: "CREATED" } });
    const providerOrderId = payment.providerOrderId || cashfreeOrderId(workflow === "MARKETPLACE" ? "svm" : "svd", target.id);
    if (!payment.providerOrderId) await tx.paymentTransaction.update({ where: { id: payment.id }, data: { provider: "CASHFREE", providerOrderId } });
    if (!attempt.providerOrderId) await tx.paymentAttempt.update({ where: { id: attempt.id }, data: { providerOrderId } });
    return { paymentId: payment.id, attemptId: attempt.id, idempotencyKey: attempt.idempotencyKey, providerOrderId, amount, currency, splits, expiresAt, target, workflow };
  }, { isolationLevel: "Serializable", maxWait: 10000, timeout: 20000 });
}

async function createCashfreePaymentSession({ workflow, targetId, userId, db = prisma, adapter = createCashfreeSandboxAdapter() }) {
  if (!new Set(["DONATION", "MARKETPLACE"]).has(workflow)) throw new TypeError("Unsupported payment workflow.");
  const prepared = await preparePayment({ workflow, targetId, userId, db });
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, phone: true } });
  if (!user?.phone) throw new CashfreeWorkflowError("CUSTOMER_PHONE_REQUIRED", 422, "Add a verified phone number before starting Cashfree checkout.");
  const customer = { customer_id: user.id.replaceAll("-", ""), customer_phone: user.phone };
  const session = await adapter.createPaymentSession({
    orderId: prepared.providerOrderId, amount: prepared.amount, currency: prepared.currency, customer,
    idempotencyKey: prepared.idempotencyKey, splits: prepared.splits,
    ...(prepared.expiresAt ? { orderExpiryTime: prepared.expiresAt.toISOString() } : {}),
    ...(process.env.PAYMENT_RETURN_URL ? { returnUrl: process.env.PAYMENT_RETURN_URL } : {}),
    ...(process.env.PAYMENT_WEBHOOK_NOTIFY_URL ? { notifyUrl: process.env.PAYMENT_WEBHOOK_NOTIFY_URL } : {}),
  });
  await db.$transaction(async (tx) => {
    await tx.paymentAttempt.update({ where: { id: prepared.attemptId }, data: { status: "PENDING", providerOrderId: session.providerOrderId, providerOrderReference: session.providerOrderReference, checkoutSessionId: session.paymentSessionId } });
    await tx.paymentAuditEvent.create({ data: { paymentTransactionId: prepared.paymentId, action: "CASHFREE_SANDBOX_ORDER_CREATED", fromStatus: "PENDING", toStatus: "PENDING", reasonCode: "PROVIDER_ORDER_CREATED" } });
    if (workflow === "MARKETPLACE") {
      const current = await tx.marketplaceOrder.findUnique({ where: { id: targetId }, select: { status: true } });
      if (current?.status === "AWAITING_PAYMENT") {
        await tx.marketplaceOrder.update({ where: { id: targetId }, data: { paymentStatus: "PROCESSING" } });
        await tx.marketplaceOrderEvent.create({ data: { orderId: targetId, actorUserId: userId, action: "CASHFREE_SANDBOX_SESSION_CREATED", fromStatus: current.status, toStatus: current.status, reason: "Provider order created; final status awaits a verified webhook." } });
      }
    } else {
      await tx.donation.updateMany({ where: { id: targetId, donorUserId: userId, status: "PENDING" }, data: { status: "PROCESSING" } });
    }
  });
  return { paymentId: prepared.paymentId, provider: "CASHFREE", providerOrderId: session.providerOrderId, paymentSessionId: session.paymentSessionId, amount: session.amount.toFixed(2), currency: session.currency, status: "PENDING", mode: "sandbox" };
}

module.exports = { CashfreeWorkflowError, createCashfreePaymentSession, preparePayment, cashfreeOrderId };

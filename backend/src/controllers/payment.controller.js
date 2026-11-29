const { processVerifiedWebhook, ProviderDisabledError, ProviderUnavailableError } = require("../services/paymentService");
const { configuredAdapter, paymentsEnabled } = require("../services/paymentProviders");
const { createCashfreePaymentSession, CashfreeWorkflowError } = require("../services/cashfreePayments");
const { createCashfreeSandboxAdapter } = require("../services/cashfreeAdapter");
const { createRefundIntent, RefundIntentError } = require("../services/refundLedger");
const prisma = require("../config/prisma");
const { z } = require("zod");

const refundRequestSchema = z.object({
  idempotencyKey: z.string().uuid(),
  amount: z.string().regex(/^\d+(?:\.\d{1,2})?$/),
  currency: z.string().length(3).regex(/^[A-Z]{3}$/),
  reason: z.string().trim().min(3).max(500),
  allocations: z.array(z.object({ sellerOrderId: z.string().uuid(), eligibleRefundAmount: z.string().regex(/^\d+(?:\.\d{1,2})?$/) }).strict()).max(100).default([]),
}).strict();

async function createSession(req, res, workflow) {
  try {
    if (String(process.env.PAYMENT_PROVIDER || "").toUpperCase() !== "CASHFREE" || process.env.PAYMENT_PROVIDER_MODE !== "sandbox") {
      return res.status(503).json({ success: false, message: "Cashfree sandbox checkout is not configured. No payment was created." });
    }
    const data = await createCashfreePaymentSession({ workflow, targetId: req.params.id, userId: req.user.id, adapter: createCashfreeSandboxAdapter() });
    return res.status(201).json({ success: true, data });
  } catch (error) {
    if (error instanceof CashfreeWorkflowError) return res.status(error.status).json({ success: false, message: error.message, code: error.code });
    if (error instanceof ProviderDisabledError) return res.status(503).json({ success: false, message: "Online payments are not enabled. No payment was created." });
    if (error instanceof ProviderUnavailableError) return res.status(503).json({ success: false, message: "No approved payment provider is configured. No payment was created." });
    console.error("Create payment session failed.", error?.code || "provider_request_failed");
    return res.status(503).json({ success: false, message: "Unable to create a payment session." });
  }
}
async function donationSession(req, res) { return createSession(req, res, "DONATION"); }
async function marketplaceSession(req, res) { return createSession(req, res, "MARKETPLACE"); }

async function webhook(req, res) {
  if (!paymentsEnabled()) return res.status(503).json({ success: false, message: "Payment webhook processing is disabled." });
  if (!Buffer.isBuffer(req.body)) return res.status(415).json({ success: false, message: "Raw JSON request body required." });
  const provider = String(req.params.provider || "").toUpperCase();
  if (!new Set(["RAZORPAY", "CASHFREE"]).has(provider)) return res.status(404).json({ success: false, message: "Webhook provider not found." });
  try {
    const adapter = configuredAdapter(provider);
    const result = await processVerifiedWebhook({ provider, rawBody: req.body, headers: req.headers, adapter });
    if (!result.accepted) return res.status(result.reason === "INVALID_SIGNATURE" ? 401 : 400).json({ success: false, message: "Webhook could not be verified or parsed." });
    return res.status(200).json({ success: true, data: { duplicate: Boolean(result.duplicate), unmatched: Boolean(result.unmatched) } });
  } catch (error) {
    if (error instanceof ProviderDisabledError || error instanceof ProviderUnavailableError) return res.status(503).json({ success: false, message: "Payment provider webhook is not configured." });
    console.error("Payment webhook processing failed.", error?.code || "unknown");
    return res.status(503).json({ success: false, message: "Payment event was not processed; provider retry is required." });
  }
}

async function mine(req, res) {
  const prisma = require("../config/prisma");
  try {
    const rows = await prisma.paymentTransaction.findMany({ where: { OR: [{ donation: { donorUserId: req.user.id } }, { marketplaceOrder: { userId: req.user.id } }] }, select: { id: true, workflow: true, status: true, amount: true, currency: true, createdAt: true, donation: { select: { id: true, campaignId: true, organizationId: true } }, marketplaceOrder: { select: { id: true, status: true } }, refunds: { select: { amount: true, currency: true, status: true, createdAt: true } } }, orderBy: { createdAt: "desc" }, take: 100 });
    return res.json({ success: true, data: rows.map((row) => ({ ...row, amount: row.amount.toFixed(2) })) });
  } catch (error) { console.error("List payment statuses failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to retrieve payment status." }); }
}

async function requestRefund(req, res) {
  if (!paymentsEnabled()) return res.status(503).json({ success: false, message: "Refund processing is disabled. No refund was created." });
  if (process.env.PAYMENT_PROVIDER_MODE !== "sandbox" || String(process.env.PAYMENT_PROVIDER || "").toUpperCase() !== "CASHFREE") return res.status(503).json({ success: false, message: "Only the explicitly configured Cashfree sandbox can process refunds." });
  const parsed = refundRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ success: false, message: "Refund request is invalid." });
  const paymentId = z.string().uuid().safeParse(req.params.paymentId);
  if (!paymentId.success) return res.status(404).json({ success: false, message: "Payment not found." });
  try {
    const { refund, replayed } = await createRefundIntent({ paymentTransactionId: paymentId.data, ...parsed.data, db: prisma });
    if (refund.status === "SUCCESSFUL") return res.json({ success: true, data: { refundId: refund.id, status: "SUCCESSFUL", replayed: true } });
    const row = await prisma.refundRecord.findUnique({
      where: { id: refund.id },
      include: {
        paymentTransaction: { select: { provider: true, providerOrderId: true, currency: true, workflow: true } },
        commissionAllocations: {
          include: {
            sellerOrder: {
              include: {
                organization: {
                  select: {
                    paymentReadiness: {
                      select: { provider: true, providerVendorReference: true, onboardingStatus: true, kycStatus: true, bankVerificationStatus: true, settlementEligible: true, providerConfirmedAt: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!row?.paymentTransaction?.providerOrderId || row.paymentTransaction.provider !== "CASHFREE" || row.paymentTransaction.currency !== parsed.data.currency) return res.status(409).json({ success: false, message: "Payment provider reference or currency does not match the refund." });
    let refundSplits;
    if (row.paymentTransaction.workflow === "MARKETPLACE") {
      if (!row.commissionAllocations.length) return res.status(409).json({ success: false, message: "Marketplace refunds require seller allocations." });
      refundSplits = row.commissionAllocations.map(({ eligibleRefundAmount, sellerOrder }) => {
        const readiness = sellerOrder.organization.paymentReadiness;
        if (!readiness || readiness.provider !== "CASHFREE" || !readiness.providerVendorReference || readiness.onboardingStatus !== "APPROVED" || readiness.kycStatus !== "VERIFIED" || readiness.bankVerificationStatus !== "VERIFIED" || !readiness.settlementEligible || !readiness.providerConfirmedAt) {
          throw new CashfreeWorkflowError("SELLER_NOT_PROVIDER_APPROVED", 409, "Refund splits require provider-confirmed seller onboarding.");
        }
        return { vendor: readiness.providerVendorReference, amount: eligibleRefundAmount.toFixed(2) };
      });
    } else if (row.commissionAllocations.length) return res.status(409).json({ success: false, message: "Donation refunds cannot include marketplace seller allocations." });
    const providerRefundId = `ref${parsed.data.idempotencyKey.replaceAll("-", "")}`;
    const adapter = createCashfreeSandboxAdapter();
    const providerResult = await adapter.initiateRefund({ providerOrderId: row.paymentTransaction.providerOrderId, refundId: providerRefundId, amount: parsed.data.amount,
      currency: parsed.data.currency, idempotencyKey: parsed.data.idempotencyKey, note: parsed.data.reason.slice(0, 100), ...(refundSplits ? { refundSplits } : {}) });
    await prisma.$transaction(async (tx) => {
      await tx.refundRecord.update({ where: { id: refund.id }, data: { providerRefundId: providerResult.providerRefundId, status: "PROCESSING", reason: parsed.data.reason } });
      await tx.paymentAuditEvent.create({ data: { paymentTransactionId: paymentId.data, actorUserId: req.user.id, action: "CASHFREE_REFUND_SUBMITTED", fromStatus: "REQUESTED", toStatus: "PROCESSING", reasonCode: providerResult.status } });
    });
    return res.status(202).json({ success: true, data: { refundId: refund.id, status: "PROCESSING", providerStatus: providerResult.status, replayed } });
  } catch (error) {
    if (error instanceof RefundIntentError) return res.status(({ PAYMENT_NOT_FOUND: 404, PAYMENT_NOT_REFUNDABLE: 409, CURRENCY_MISMATCH: 400, INVALID_REFUND_AMOUNT: 400, REFUND_LIMIT_EXCEEDED: 409, REFUND_ALLOCATION_REQUIRED: 400, DUPLICATE_SELLER_ALLOCATION: 400, REFUND_SELLER_MISMATCH: 400, SELLER_REFUND_LIMIT_EXCEEDED: 409, DONATION_REFUND_ALLOCATION_INVALID: 400, IDEMPOTENCY_KEY_REUSED: 409 })[error.code] || 400).json({ success: false, message: error.message, code: error.code });
    if (error instanceof CashfreeWorkflowError) return res.status(error.status).json({ success: false, message: error.message, code: error.code });
    if (error instanceof ProviderUnavailableError || error instanceof ProviderDisabledError) return res.status(503).json({ success: false, message: "Cashfree sandbox refund is not configured. No provider refund was initiated." });
    console.error("Cashfree refund request failed.", error?.code || "provider_request_failed");
    return res.status(503).json({ success: false, message: "Refund status is not confirmed. Retry with the same idempotency key or await provider confirmation." });
  }
}

module.exports = { donationSession, marketplaceSession, webhook, mine, requestRefund };

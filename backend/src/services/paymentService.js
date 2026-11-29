const crypto = require("node:crypto");
const prisma = require("../config/prisma");
const { ProviderDisabledError, ProviderUnavailableError, configuredAdapter, digest } = require("./paymentProviders");
const { canTransition, nextPaymentStatus, DONATION_TRANSITIONS, MARKETPLACE_ORDER_TRANSITIONS } = require("./paymentStates");
const { applyConfirmedCommissionRefund } = require("./commissionRefunds");

function createPaymentSession() {
  // Deliberately fails before database writes or network calls until a provider is explicitly approved and integrated.
  const adapter = configuredAdapter();
  return adapter.createPaymentSession();
}

function money(value) { return typeof value?.toFixed === "function" ? value.toFixed(2) : Number(value).toFixed(2); }
function statusToDonation(status) {
  if (status === "PROCESSING") return "PROCESSING";
  if (["SUCCESSFUL", "FAILED", "CANCELLED", "REFUNDED"].includes(status)) return status;
  return null;
}
function eventReferences(event) {
  const OR = [];
  if (event.providerPaymentId) OR.push({ providerPaymentId: event.providerPaymentId });
  if (event.providerOrderId) OR.push({ providerOrderId: event.providerOrderId });
  return OR;
}

async function releaseMarketplaceReservations(tx, orderId, actorUserId = null) {
  const lines = await tx.marketplaceOrderItem.findMany({ where: { sellerOrder: { orderId } }, select: { productId: true, quantity: true } });
  const quantities = new Map();
  for (const line of lines) quantities.set(line.productId, (quantities.get(line.productId) || 0) + line.quantity);
  for (const [productId, quantity] of quantities) {
    const released = await tx.product.updateMany({ where: { id: productId, reservedInventory: { gte: quantity } }, data: { reservedInventory: { decrement: quantity } } });
    if (released.count !== 1) throw new Error("Reservation integrity check failed during payment failure release.");
  }
  await tx.sellerOrder.updateMany({ where: { orderId, status: "AWAITING_PAYMENT" }, data: { status: "CANCELLED" } });
  await tx.marketplaceOrderEvent.create({ data: { orderId, actorUserId, action: "PAYMENT_FAILED_RESERVATION_RELEASED", fromStatus: "AWAITING_PAYMENT", toStatus: "PAYMENT_FAILED", reason: "Verified provider failure event." } });
}

async function processVerifiedWebhook({ provider, rawBody, headers, adapter, db = prisma }) {
  if (!Buffer.isBuffer(rawBody) || !adapter || !adapter.verifyWebhookSignature(rawBody, headers)) return { accepted: false, reason: "INVALID_SIGNATURE" };
  let event;
  try { event = adapter.parseWebhook(rawBody, headers); } catch { return { accepted: false, reason: "INVALID_PAYLOAD" }; }
  if (!event.eventId || !event.eventType || !event.status || !["PROCESSING", "SUCCESSFUL", "FAILED", "REFUNDED", "PARTIALLY_REFUNDED", "REFUND_FAILED"].includes(event.status)) return { accepted: false, reason: "UNSUPPORTED_EVENT" };
  const payloadHash = digest(rawBody);
  try {
    return await db.$transaction(async (tx) => {
      const priorEvent = await tx.paymentWebhookEvent.findUnique({ where: { provider_providerEventId: { provider, providerEventId: event.eventId } }, select: { id: true } });
      if (priorEvent) return { accepted: true, duplicate: true };
      const row = await tx.paymentWebhookEvent.create({ data: { provider, providerEventId: event.eventId, eventType: event.eventType, payloadHash, signatureVerified: true, status: "RECEIVED" } });
      const references = eventReferences(event);
      const payment = references.length ? await tx.paymentTransaction.findFirst({ where: { provider, OR: references }, orderBy: { createdAt: "desc" } }) : null;
      if (!payment) {
        await tx.paymentWebhookEvent.update({ where: { id: row.id }, data: { status: "UNMATCHED", errorCode: "PAYMENT_REFERENCE_NOT_FOUND", processedAt: new Date() } });
        return { accepted: true, unmatched: true };
      }
      if ((event.amount != null && money(payment.amount) !== money(event.amount)) || (event.currency && payment.currency !== event.currency)) {
        await tx.paymentWebhookEvent.update({ where: { id: row.id }, data: { paymentTransactionId: payment.id, status: "FAILED", errorCode: "AMOUNT_OR_CURRENCY_MISMATCH", processedAt: new Date() } });
        return { accepted: true, rejected: "AMOUNT_OR_CURRENCY_MISMATCH" };
      }

      if (event.status === "REFUND_FAILED") {
        const refund = await tx.refundRecord.findFirst({ where: { paymentTransactionId: payment.id, status: { in: ["REQUESTED", "PROCESSING"] } }, orderBy: { createdAt: "desc" } });
        if (refund) await tx.refundRecord.update({ where: { id: refund.id }, data: { status: "FAILED", providerRefundId: refund.providerRefundId || event.providerRefundId || undefined } });
        await tx.paymentWebhookEvent.update({ where: { id: row.id }, data: { paymentTransactionId: payment.id, status: "PROCESSED", processedAt: new Date() } });
        await tx.paymentAuditEvent.create({ data: { paymentTransactionId: payment.id, action: "REFUND_FAILED", fromStatus: payment.status, toStatus: payment.status, reasonCode: "VERIFIED_WEBHOOK" } });
        return { accepted: true, paymentStatus: payment.status, refundFailed: true };
      }

      let refundRecordUpdated = false;
      let confirmedRefundRecordId = null;
      let commissionRefundResult = null;
      if (["REFUNDED", "PARTIALLY_REFUNDED"].includes(event.status)) {
        if (event.refundAmount == null || Number(event.refundAmount) <= 0 || Number(event.refundAmount) > Number(payment.amount)) {
          await tx.paymentWebhookEvent.update({ where: { id: row.id }, data: { paymentTransactionId: payment.id, status: "FAILED", errorCode: "INVALID_REFUND_AMOUNT", processedAt: new Date() } });
          return { accepted: true, rejected: "INVALID_REFUND_AMOUNT" };
        }
        const matchingRefund = event.providerRefundId
          ? await tx.refundRecord.findFirst({ where: { paymentTransactionId: payment.id, providerRefundId: event.providerRefundId } })
          : null;
        const pendingRefund = matchingRefund || await tx.refundRecord.findFirst({
          where: { paymentTransactionId: payment.id, status: { in: ["REQUESTED", "PROCESSING"] } },
          orderBy: { createdAt: "desc" },
        });
        if (pendingRefund && money(pendingRefund.amount) !== money(event.refundAmount)) {
          await tx.paymentWebhookEvent.update({ where: { id: row.id }, data: { paymentTransactionId: payment.id, status: "FAILED", errorCode: "REFUND_AMOUNT_MISMATCH", processedAt: new Date() } });
          return { accepted: true, rejected: "REFUND_AMOUNT_MISMATCH" };
        }
        if (pendingRefund) {
          refundRecordUpdated = pendingRefund.status !== "SUCCESSFUL";
          await tx.refundRecord.update({ where: { id: pendingRefund.id }, data: { status: "SUCCESSFUL", providerRefundId: pendingRefund.providerRefundId || event.providerRefundId || undefined } });
          confirmedRefundRecordId = pendingRefund.id;
        } else if (!matchingRefund) {
          const createdRefund = await tx.refundRecord.create({ data: { paymentTransactionId: payment.id, idempotencyKey: crypto.randomUUID(), providerRefundId: event.providerRefundId || null, amount: event.refundAmount, currency: payment.currency, status: "SUCCESSFUL" } });
          confirmedRefundRecordId = createdRefund.id;
          refundRecordUpdated = true;
        } else {
          confirmedRefundRecordId = matchingRefund.id;
        }
        const successfulRefunds = await tx.refundRecord.findMany({ where: { paymentTransactionId: payment.id, status: "SUCCESSFUL" }, select: { amount: true } });
        const refundedCents = successfulRefunds.reduce((sum, refund) => sum + BigInt(money(refund.amount).replace(".", "")), 0n);
        const paymentCents = BigInt(money(payment.amount).replace(".", ""));
        if (refundedCents > paymentCents) {
          await tx.paymentWebhookEvent.update({ where: { id: row.id }, data: { paymentTransactionId: payment.id, status: "FAILED", errorCode: "REFUNDS_EXCEED_PAYMENT", processedAt: new Date() } });
          return { accepted: true, rejected: "REFUNDS_EXCEED_PAYMENT" };
        }
        event.status = refundedCents === paymentCents ? "REFUNDED" : "PARTIALLY_REFUNDED";
        if (confirmedRefundRecordId) commissionRefundResult = await applyConfirmedCommissionRefund(tx, confirmedRefundRecordId);
      }

      const nextStatus = nextPaymentStatus(payment.status, event.status);
      await tx.paymentWebhookEvent.update({ where: { id: row.id }, data: { paymentTransactionId: payment.id } });
      if (nextStatus === payment.status) {
        await tx.paymentWebhookEvent.update({ where: { id: row.id }, data: { status: "PROCESSED", processedAt: new Date() } });
        return { accepted: true, ignoredOutOfOrder: !refundRecordUpdated, refundRecorded: refundRecordUpdated, paymentStatus: payment.status };
      }
      const updated = await tx.paymentTransaction.update({ where: { id: payment.id }, data: { status: nextStatus, providerPaymentId: payment.providerPaymentId || event.providerPaymentId || undefined, providerOrderId: payment.providerOrderId || event.providerOrderId || undefined } });
      const latestAttempt = await tx.paymentAttempt.findFirst({ where: { paymentTransactionId: payment.id }, orderBy: { attemptNumber: "desc" } });
      if (latestAttempt) {
        const attemptStatus = nextStatus === "SUCCESSFUL" || nextStatus === "PARTIALLY_REFUNDED" || nextStatus === "REFUNDED" ? "SUCCESSFUL"
          : nextStatus === "FAILED" || nextStatus === "CANCELLED" ? "FAILED" : "PROCESSING";
        await tx.paymentAttempt.update({ where: { id: latestAttempt.id }, data: {
          status: attemptStatus,
          providerPaymentId: event.providerPaymentId || undefined,
          providerOrderId: event.providerOrderId || undefined,
        } });
      }
      await tx.paymentAuditEvent.create({ data: { paymentTransactionId: payment.id, action: `PROVIDER_${event.status}`, fromStatus: payment.status, toStatus: nextStatus, reasonCode: "VERIFIED_WEBHOOK" } });

      if (payment.workflow === "DONATION" && payment.donationId) {
        const donationStatus = statusToDonation(nextStatus);
        if (donationStatus) {
          const donation = await tx.donation.findUnique({ where: { id: payment.donationId }, select: { status: true } });
          if (donation && canTransition(DONATION_TRANSITIONS, donation.status, donationStatus)) await tx.donation.update({ where: { id: payment.donationId }, data: { status: donationStatus } });
        }
      }

      if (payment.workflow === "MARKETPLACE" && payment.marketplaceOrderId) {
        const order = await tx.marketplaceOrder.findUnique({ where: { id: payment.marketplaceOrderId }, select: { id: true, status: true, totalAmount: true, currency: true, reservationExpiresAt: true } });
        if (order && nextStatus === "SUCCESSFUL") {
          const reservationIsCurrent = ["AWAITING_PAYMENT", "PAYMENT_PROCESSING", "PAYMENT_FAILED"].includes(order.status) && order.reservationExpiresAt > new Date();
          const lines = await tx.marketplaceOrderItem.findMany({ where: { sellerOrder: { orderId: order.id } }, select: { productId: true, quantity: true } });
          const required = new Map();
          for (const line of lines) required.set(line.productId, (required.get(line.productId) || 0) + line.quantity);
          let reservationExists = reservationIsCurrent && lines.length > 0;
          for (const [productId, quantity] of required) {
            const stock = await tx.product.findUnique({ where: { id: productId }, select: { reservedInventory: true } });
            if (!stock || stock.reservedInventory < quantity) reservationExists = false;
          }
          if (reservationExists && canTransition(MARKETPLACE_ORDER_TRANSITIONS, order.status, "PAID")) {
            await tx.marketplaceOrder.update({ where: { id: order.id }, data: { status: "PAID", paymentStatus: "SUCCESSFUL" } });
            const sellerOrders = await tx.sellerOrder.findMany({ where: { orderId: order.id, status: { not: "CANCELLED" } }, select: { id: true, sellerTotal: true, netProceeds: true, currency: true } });
            for (const seller of sellerOrders) {
              await tx.sellerOrder.update({ where: { id: seller.id }, data: { status: "PAID" } });
              await tx.sellerSettlement.upsert({ where: { sellerOrderId_paymentTransactionId: { sellerOrderId: seller.id, paymentTransactionId: updated.id } }, create: { sellerOrderId: seller.id, paymentTransactionId: updated.id, amount: seller.netProceeds || seller.sellerTotal, currency: seller.currency, status: "NOT_STARTED" }, update: {} });
            }
            await tx.marketplaceOrderEvent.create({ data: { orderId: order.id, action: "PAYMENT_VERIFIED", fromStatus: order.status, toStatus: "PAID", reason: "Verified provider webhook; seller settlement remains pending." } });
          } else if (order.status !== "PAYMENT_REVIEW" && canTransition(MARKETPLACE_ORDER_TRANSITIONS, order.status, "PAYMENT_REVIEW")) {
            await tx.marketplaceOrder.update({ where: { id: order.id }, data: { status: "PAYMENT_REVIEW", paymentStatus: "SUCCESSFUL" } });
            const reviewKey = crypto.randomUUID();
            await tx.refundRecord.create({ data: { paymentTransactionId: updated.id, idempotencyKey: reviewKey, amount: order.totalAmount, currency: order.currency, status: "REQUIRES_REVIEW", reason: "Verified payment arrived after reservation expiry or release; order not fulfilled." } });
            await tx.marketplaceOrderEvent.create({ data: { orderId: order.id, action: "LATE_PAYMENT_REQUIRES_REVIEW", fromStatus: order.status, toStatus: "PAYMENT_REVIEW", reason: "Payment verified after stock reservation was no longer guaranteed." } });
          }
        } else if (order && nextStatus === "FAILED" && canTransition(MARKETPLACE_ORDER_TRANSITIONS, order.status, "PAYMENT_FAILED")) {
          await releaseMarketplaceReservations(tx, order.id);
          await tx.marketplaceOrder.update({ where: { id: order.id }, data: { status: "PAYMENT_FAILED", paymentStatus: "FAILED" } });
        } else if (order && nextStatus === "PROCESSING") {
          await tx.marketplaceOrder.update({ where: { id: order.id }, data: { paymentStatus: "PROCESSING" } });
        } else if (order && nextStatus === "REFUNDED" && canTransition(MARKETPLACE_ORDER_TRANSITIONS, order.status, "REFUNDED")) {
          await tx.marketplaceOrder.update({ where: { id: order.id }, data: { status: "REFUNDED", paymentStatus: "REFUNDED" } });
          await tx.sellerOrder.updateMany({ where: { orderId: order.id, status: { not: "CANCELLED" } }, data: { status: "REFUNDED" } });
        } else if (order && nextStatus === "PARTIALLY_REFUNDED" && canTransition(MARKETPLACE_ORDER_TRANSITIONS, order.status, "PARTIALLY_REFUNDED")) {
          await tx.marketplaceOrder.update({ where: { id: order.id }, data: { status: "PARTIALLY_REFUNDED", paymentStatus: "PARTIALLY_REFUNDED" } });
          if (commissionRefundResult?.sellerOrderIds?.length) await tx.sellerOrder.updateMany({ where: { orderId: order.id, id: { in: commissionRefundResult.sellerOrderIds }, status: "PAID" }, data: { status: "PARTIALLY_REFUNDED" } });
        }
      }
      await tx.paymentWebhookEvent.update({ where: { id: row.id }, data: { status: "PROCESSED", processedAt: new Date() } });
      return { accepted: true, paymentStatus: nextStatus };
    }, { isolationLevel: "Serializable", maxWait: 10000, timeout: 20000 });
  } catch (error) {
    if (error?.code === "P2002") {
      const duplicate = await db.paymentWebhookEvent.findUnique({ where: { provider_providerEventId: { provider, providerEventId: event.eventId } }, select: { id: true } });
      if (duplicate) return { accepted: true, duplicate: true };
    }
    throw error;
  }
}

module.exports = { createPaymentSession, processVerifiedWebhook, releaseMarketplaceReservations, ProviderDisabledError, ProviderUnavailableError };

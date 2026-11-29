const crypto = require("node:crypto");

class ProviderDisabledError extends Error {
  constructor() { super("Online payments are not enabled."); this.code = "PAYMENTS_DISABLED"; }
}
class ProviderUnavailableError extends Error {
  constructor(code = "PROVIDER_ADAPTER_UNAVAILABLE") { super("The configured payment provider is not available."); this.code = code; }
}

function paymentsEnabled(env = process.env) { return env.PAYMENTS_ENABLED === "true"; }

function safeEqualHex(expectedHex, supplied) {
  if (typeof supplied !== "string" || !/^[a-f0-9]{64}$/i.test(supplied)) return false;
  const actual = Buffer.from(supplied, "hex"); const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function safeEqualBase64(expected, supplied) {
  if (typeof supplied !== "string" || !/^[a-zA-Z0-9+/]+={0,2}$/.test(supplied)) return false;
  const actual = Buffer.from(supplied, "base64");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function verifyRazorpaySignature(rawBody, signature, secret) {
  if (!Buffer.isBuffer(rawBody) || !secret) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return safeEqualHex(expected, signature);
}
function verifyCashfreeSignature(rawBody, signature, timestamp, secret) {
  if (!Buffer.isBuffer(rawBody) || !secret || typeof timestamp !== "string" || !/^\d{10,16}$/.test(timestamp)) return false;
  const expected = crypto.createHmac("sha256", secret).update(Buffer.concat([Buffer.from(timestamp), rawBody])).digest();
  return safeEqualBase64(expected, signature);
}

function digest(rawBody) { return crypto.createHash("sha256").update(rawBody).digest("hex"); }
function eventStatus(status) {
  const value = String(status || "").toUpperCase();
  if (["CAPTURED", "SUCCESS", "SUCCESSFUL", "PAID"].includes(value)) return "SUCCESSFUL";
  if (["FAILED", "FAILURE", "DECLINED", "USER_DROPPED"].includes(value)) return "FAILED";
  if (["REFUNDED"].includes(value)) return "REFUNDED";
  if (["PARTIALLY_REFUNDED"].includes(value)) return "PARTIALLY_REFUNDED";
  if (["AUTHORIZED", "PENDING", "PROCESSING"].includes(value)) return "PROCESSING";
  return null;
}

function createWebhookAdapter(provider, secret) {
  const name = String(provider || "").toUpperCase();
  return {
    provider: name,
    verifyWebhookSignature(rawBody, headers) {
      if (name === "RAZORPAY") return verifyRazorpaySignature(rawBody, headers["x-razorpay-signature"], secret);
      if (name === "CASHFREE") return verifyCashfreeSignature(rawBody, headers["x-webhook-signature"], headers["x-webhook-timestamp"], secret);
      return false;
    },
    parseWebhook(rawBody, headers) {
      const payload = JSON.parse(rawBody.toString("utf8"));
      if (name === "RAZORPAY") {
        const payment = payload.payload?.payment?.entity;
        const refund = payload.payload?.refund?.entity;
        const eventType = String(payload.event || "unknown");
        const refundEvent = eventType.startsWith("refund.");
        return { eventId: headers["x-razorpay-event-id"] || digest(rawBody), eventType,
          providerOrderId: payment?.order_id || refund?.payment_id || null,
          providerPaymentId: payment?.id || refund?.payment_id || null,
          status: refundEvent ? (eventType.endsWith("failed") ? "REFUND_FAILED" : (Number(refund?.amount || 0) >= Number(payment?.amount || 0) ? "REFUNDED" : "PARTIALLY_REFUNDED")) : eventStatus(payment?.status),
          amount: payment?.amount == null ? null : String((Number(payment.amount) / 100).toFixed(2)),
          currency: payment?.currency || null, refundAmount: refund?.amount == null ? null : String((Number(refund.amount) / 100).toFixed(2)),
          providerRefundId: refund?.id || null, rawEventId: headers["x-razorpay-event-id"] || null };
      }
      if (name === "CASHFREE") {
        const data = payload.data || {}; const payment = data.payment || {}; const refund = data.refund || {};
        const eventType = String(payload.type || "unknown");
        const refundEvent = eventType.toUpperCase().includes("REFUND");
        return { eventId: payload.event_id || digest(rawBody), eventType,
          providerOrderId: payment.order_id || refund.order_id || null,
          providerPaymentId: payment.cf_payment_id ? String(payment.cf_payment_id) : (refund.cf_payment_id ? String(refund.cf_payment_id) : null),
          status: refundEvent ? ((["FAILED", "REJECTED", "CANCELLED"].includes(String(refund.refund_status || refund.status || "").toUpperCase())) ? "REFUND_FAILED" : (["SUCCESS", "SUCCESSFUL", "PROCESSED"].includes(String(refund.refund_status || refund.status || "").toUpperCase()) ? (Number(refund.refund_amount || 0) >= Number(payment.payment_amount || refund.refund_amount || 0) ? "REFUNDED" : "PARTIALLY_REFUNDED") : null)) : eventStatus(payment.payment_status),
          amount: payment.payment_amount == null ? null : String(Number(payment.payment_amount).toFixed(2)),
          currency: payment.payment_currency || null, refundAmount: refund.refund_amount == null ? null : String(Number(refund.refund_amount).toFixed(2)),
          providerRefundId: refund.cf_refund_id || refund.refund_id || null, rawEventId: payload.event_id || null };
      }
      throw new ProviderUnavailableError("PROVIDER_ADAPTER_UNAVAILABLE");
    },
    async createPaymentSession() { throw new ProviderUnavailableError(); },
    async fetchPaymentStatus() { throw new ProviderUnavailableError(); },
    async initiateRefund() { throw new ProviderUnavailableError(); },
    async retrieveSettlement() { throw new ProviderUnavailableError(); },
    async reconcile() { throw new ProviderUnavailableError(); },
  };
}

function configuredAdapter(provider, env = process.env) {
  if (!paymentsEnabled(env)) throw new ProviderDisabledError();
  const name = String(provider || env.PAYMENT_PROVIDER || "").toUpperCase();
  const secret = name === "RAZORPAY" ? env.PAYMENT_WEBHOOK_SECRET_RAZORPAY : name === "CASHFREE"
    ? (env.PAYMENT_PROVIDER_MODE === "sandbox" ? env.CASHFREE_SANDBOX_WEBHOOK_SECRET : env.PAYMENT_WEBHOOK_SECRET_CASHFREE)
    : null;
  if (!secret) throw new ProviderUnavailableError();
  return createWebhookAdapter(name, secret);
}

module.exports = { ProviderDisabledError, ProviderUnavailableError, paymentsEnabled, verifyRazorpaySignature, verifyCashfreeSignature, createWebhookAdapter, configuredAdapter, digest };

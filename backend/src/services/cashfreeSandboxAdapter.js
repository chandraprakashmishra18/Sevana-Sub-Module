const crypto = require("node:crypto");
const { ProviderDisabledError, ProviderUnavailableError, createWebhookAdapter } = require("./paymentProviders");

const SANDBOX_API_ORIGIN = "https://sandbox.cashfree.com/pg";

function getCashfreeSandboxAdapter(env = process.env) {
  if (env.PAYMENTS_ENABLED !== "true") throw new ProviderDisabledError();
  if (String(env.PAYMENT_PROVIDER || "").toUpperCase() !== "CASHFREE" || env.PAYMENT_PROVIDER_MODE !== "sandbox" || env.PAYMENT_SANDBOX_SIMULATOR !== "true") {
    throw new ProviderUnavailableError("SANDBOX_CONFIGURATION_INVALID");
  }
  if (env.NODE_ENV === "production") throw new ProviderUnavailableError("SANDBOX_FORBIDDEN_IN_PRODUCTION");
  const secret = env.PAYMENT_SANDBOX_WEBHOOK_SECRET;
  if (typeof secret !== "string" || secret.length < 16) throw new ProviderUnavailableError("SANDBOX_SECRET_MISSING");
  const webhook = createWebhookAdapter("CASHFREE", secret);

  return {
    provider: "CASHFREE",
    mode: "sandbox-simulator",
    apiOrigin: SANDBOX_API_ORIGIN,
    ...webhook,
    async createPaymentSession({ amount, currency = "INR", internalReference } = {}) {
      if (!Number.isFinite(Number(amount)) || Number(amount) <= 0 || !/^[A-Z]{3}$/.test(currency) || typeof internalReference !== "string" || !internalReference) {
        throw new TypeError("A positive amount, ISO currency and internal reference are required.");
      }
      const nonce = crypto.randomUUID().replaceAll("-", "");
      return {
        provider: "CASHFREE",
        mode: "sandbox-simulator",
        providerOrderId: `sev_test_${nonce}`,
        paymentSessionId: `session_test_${nonce}`,
        internalReference,
        amount: Number(amount).toFixed(2),
        currency,
        checkoutUrl: null,
        simulated: true,
      };
    },
    async fetchPaymentStatus({ providerOrderId } = {}) {
      if (typeof providerOrderId !== "string" || !providerOrderId.startsWith("sev_test_")) throw new TypeError("A simulator order reference is required.");
      return { provider: "CASHFREE", providerOrderId, status: "PENDING", simulated: true };
    },
    async initiateRefund() { throw new ProviderUnavailableError("SANDBOX_REFUNDS_REQUIRE_PROVIDER_CONTRACT"); },
    async retrieveSettlement() { throw new ProviderUnavailableError("SANDBOX_SETTLEMENTS_REQUIRE_PROVIDER_CONTRACT"); },
    async reconcile() { throw new ProviderUnavailableError("SANDBOX_RECONCILIATION_REQUIRES_PROVIDER_CONTRACT"); },
    createSimulatedWebhook({ eventId = crypto.randomUUID(), orderId, paymentId = `pay_test_${crypto.randomUUID()}`, amount, currency = "INR", status = "SUCCESS" } = {}) {
      if (!new Set(["SUCCESS", "FAILED", "PENDING"]).has(status) || typeof orderId !== "string" || !orderId.startsWith("sev_test_") || !Number.isFinite(Number(amount)) || Number(amount) <= 0) {
        throw new TypeError("A valid simulator order, amount and supported payment status are required.");
      }
      const timestamp = String(Math.floor(Date.now() / 1000));
      const rawBody = Buffer.from(JSON.stringify({
        type: status === "SUCCESS" ? "PAYMENT_SUCCESS_WEBHOOK" : status === "FAILED" ? "PAYMENT_FAILED_WEBHOOK" : "PAYMENT_PENDING_WEBHOOK",
        event_id: eventId,
        data: { order: { order_id: orderId }, payment: { cf_payment_id: paymentId, order_id: orderId, payment_status: status, payment_amount: Number(amount).toFixed(2), payment_currency: currency } },
      }));
      const signature = crypto.createHmac("sha256", secret).update(Buffer.concat([Buffer.from(timestamp), rawBody])).digest("base64");
      return { rawBody, headers: { "x-webhook-signature": signature, "x-webhook-timestamp": timestamp }, simulated: true };
    },
  };
}

module.exports = { getCashfreeSandboxAdapter, SANDBOX_API_ORIGIN };

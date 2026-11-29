const { ProviderDisabledError, ProviderUnavailableError, createWebhookAdapter } = require("./paymentProviders");

const CASHFREE_SANDBOX_ORIGIN = "https://sandbox.cashfree.com/pg";
const CASHFREE_API_VERSION = "2026-01-01";
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

class CashfreeApiError extends Error {
  constructor(code, status = null) {
    super("Cashfree sandbox request failed.");
    this.name = "CashfreeApiError";
    this.code = code;
    this.status = status;
  }
}

function isUuid(value) { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function toCents(value) {
  const str = typeof value === "number" ? value.toFixed(2) : String(value);
  if (!/^\d+(?:\.\d{1,2})?$/.test(str)) throw new TypeError("Amount must be a positive decimal with at most two places.");
  const [whole, fraction = ""] = str.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

function cashfreeSandboxConfig(env = process.env) {
  if (env.PAYMENTS_ENABLED !== "true") throw new ProviderDisabledError();
  if (env.NODE_ENV === "production") throw new ProviderUnavailableError("SANDBOX_FORBIDDEN_IN_PRODUCTION");
  if (String(env.PAYMENT_PROVIDER || "").toUpperCase() !== "CASHFREE" || env.PAYMENT_PROVIDER_MODE !== "sandbox") throw new ProviderUnavailableError("SANDBOX_CONFIGURATION_INVALID");
  const clientId = env.CASHFREE_SANDBOX_CLIENT_ID;
  const clientSecret = env.CASHFREE_SANDBOX_CLIENT_SECRET;
  const webhookSecret = env.CASHFREE_SANDBOX_WEBHOOK_SECRET;
  if (typeof clientId !== "string" || !clientId.trim() || typeof clientSecret !== "string" || !clientSecret.trim() || typeof webhookSecret !== "string" || webhookSecret.length < 16) throw new ProviderUnavailableError("SANDBOX_CREDENTIALS_MISSING");
  return { clientId, clientSecret, webhookSecret };
}

function makeIdempotencyKey(value) {
  if (isUuid(value)) return value;
  throw new TypeError("Cashfree requests require a stable UUID idempotency key.");
}

function createCashfreeSandboxAdapter({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 10000, maxRetries = 1 } = {}) {
  const { clientId, clientSecret, webhookSecret } = cashfreeSandboxConfig(env);
  if (typeof fetchImpl !== "function") throw new ProviderUnavailableError("FETCH_UNAVAILABLE");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000 || !Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 2) {
    throw new TypeError("Cashfree timeout or retry setting is outside the allowed range.");
  }
  const webhook = createWebhookAdapter("CASHFREE", webhookSecret);

  async function request(path, { method = "GET", body, idempotencyKey } = {}) {
    if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("..") || path.includes("\\") || path.includes("?")) throw new TypeError("Invalid Cashfree API path.");
    const url = new URL(`${CASHFREE_SANDBOX_ORIGIN}${path}`);
    if (url.origin !== "https://sandbox.cashfree.com" || !url.pathname.startsWith("/pg/")) throw new TypeError("Cashfree sandbox origin enforcement failed.");
    const safeMethod = String(method).toUpperCase();
    const key = idempotencyKey == null ? null : makeIdempotencyKey(idempotencyKey);
    if (safeMethod !== "GET" && !key) throw new TypeError("Mutating Cashfree requests require an idempotency key.");
    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      try {
        const response = await fetchImpl(url, {
          method: safeMethod,
          headers: {
            "content-type": "application/json",
            "x-api-version": CASHFREE_API_VERSION,
            "x-client-id": clientId,
            "x-client-secret": clientSecret,
            ...(key ? { "x-idempotency-key": key } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: abort.signal,
          redirect: "error",
        });
        const raw = await response.text();
        let data;
        try { data = raw ? JSON.parse(raw) : null; } catch { throw new CashfreeApiError("INVALID_PROVIDER_RESPONSE", response.status); }
        if (!response.ok) {
          const error = new CashfreeApiError(RETRYABLE_STATUS.has(response.status) ? "PROVIDER_TEMPORARY_FAILURE" : "PROVIDER_REJECTED_REQUEST", response.status);
          if (RETRYABLE_STATUS.has(response.status) && attempt < maxRetries) { lastError = error; continue; }
          throw error;
        }
        if (!data || typeof data !== "object") throw new CashfreeApiError("INVALID_PROVIDER_RESPONSE", response.status);
        return data;
      } catch (error) {
        if (error instanceof CashfreeApiError) {
          if (error.code === "PROVIDER_TEMPORARY_FAILURE" && attempt < maxRetries) { lastError = error; continue; }
          throw error;
        }
        lastError = error;
        if (attempt >= maxRetries) throw new CashfreeApiError(error?.name === "AbortError" ? "PROVIDER_TIMEOUT" : "PROVIDER_NETWORK_ERROR");
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError || new CashfreeApiError("PROVIDER_NETWORK_ERROR");
  }

  return {
    provider: "CASHFREE",
    mode: "sandbox",
    apiOrigin: CASHFREE_SANDBOX_ORIGIN,
    verifyWebhookSignature: webhook.verifyWebhookSignature,
    parseWebhook: webhook.parseWebhook,
    async createPaymentSession({ orderId, amount, currency = "INR", customer, idempotencyKey, returnUrl, notifyUrl, orderExpiryTime, splits = [] } = {}) {
      const cents = toCents(amount);
      if (cents < 100n || !/^[A-Z]{3}$/.test(currency) || typeof orderId !== "string" || !/^[A-Za-z0-9_-]{3,45}$/.test(orderId)) throw new TypeError("A valid provider order reference, supported currency, and amount of at least 1 are required.");
      const key = makeIdempotencyKey(idempotencyKey);
      if (!customer || typeof customer.customer_id !== "string" || !customer.customer_id || typeof customer.customer_phone !== "string" || !customer.customer_phone) throw new TypeError("Cashfree requires customer ID and phone for order creation.");
      let splitTotal = 0n;
      const orderSplits = splits.map((split) => {
        if (typeof split.vendor !== "string" || !split.vendor || split.vendor.length > 64) throw new TypeError("Every seller split requires a Cashfree vendor reference.");
        const amountCents = toCents(split.amount);
        if (amountCents <= 0n) throw new TypeError("Seller split amounts must be positive.");
        splitTotal += amountCents;
        return { vendor: split.vendor, amount: Number(amountCents) / 100 };
      });
      if (splitTotal > cents) throw new TypeError("Seller splits cannot exceed the customer order amount.");
      const orderMeta = {};
      for (const [keyName, value] of [["return_url", returnUrl], ["notify_url", notifyUrl]]) {
        if (value === undefined) continue;
        const parsed = new URL(value);
        if (parsed.protocol !== "https:" && !(env.NODE_ENV !== "production" && parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname))) throw new TypeError("Cashfree callback URLs must use HTTPS.");
        orderMeta[keyName] = parsed.toString();
      }
      let expiry;
      if (orderExpiryTime !== undefined) {
        const date = new Date(orderExpiryTime);
        if (Number.isNaN(date.getTime()) || date <= new Date()) throw new TypeError("Cashfree order expiry must be a future timestamp.");
        expiry = date.toISOString();
      }
      const response = await request("/orders", { method: "POST", idempotencyKey: key, body: {
        order_id: orderId,
        order_amount: Number(cents) / 100,
        order_currency: currency,
        customer_details: customer,
        ...(Object.keys(orderMeta).length ? { order_meta: orderMeta } : {}),
        ...(expiry ? { order_expiry_time: expiry } : {}),
        ...(orderSplits.length ? { order_splits: orderSplits } : {}),
        order_note: `Sevana ${orderId}`,
      } });
      if (response.order_id !== orderId || typeof response.payment_session_id !== "string" || !response.payment_session_id || !Number.isFinite(Number(response.order_amount)) || toCents(response.order_amount) !== cents || response.order_currency !== currency) {
        throw new CashfreeApiError("PROVIDER_RESPONSE_MISMATCH");
      }
      if (response.order_status !== "ACTIVE" && response.order_status !== "PAID") throw new CashfreeApiError("PROVIDER_ORDER_NOT_ACTIVE");
      return { provider: "CASHFREE", providerOrderId: response.order_id, providerOrderReference: response.cf_order_id || null,
        paymentSessionId: response.payment_session_id, amount: Number(cents) / 100, currency, status: response.order_status,
        checkoutUrl: null, simulated: false };
    },
    async fetchPaymentStatus({ providerOrderId } = {}) {
      if (typeof providerOrderId !== "string" || !/^[A-Za-z0-9_-]{3,45}$/.test(providerOrderId)) throw new TypeError("A valid Cashfree order ID is required.");
      const data = await request(`/orders/${encodeURIComponent(providerOrderId)}/payments`);
      if (!Array.isArray(data)) throw new CashfreeApiError("INVALID_PROVIDER_RESPONSE");
      return data.map((payment) => {
        if (!payment || String(payment.order_id || "") !== providerOrderId || !payment.cf_payment_id || !Number.isFinite(Number(payment.payment_amount)) || !/^[A-Z]{3}$/.test(payment.payment_currency || "")) throw new CashfreeApiError("PROVIDER_RESPONSE_MISMATCH");
        return { provider: "CASHFREE", providerOrderId, providerPaymentId: String(payment.cf_payment_id), amount: Number(payment.payment_amount), currency: payment.payment_currency, status: String(payment.payment_status || "UNKNOWN").toUpperCase() };
      });
    },
    async initiateRefund({ providerOrderId, refundId, amount, currency = "INR", idempotencyKey, note = "Sevana refund", refundSplits } = {}) {
      if (typeof providerOrderId !== "string" || !/^[A-Za-z0-9_-]{3,45}$/.test(providerOrderId) || typeof refundId !== "string" || !/^[A-Za-z0-9]{3,40}$/.test(refundId)) throw new TypeError("Valid provider order and refund references are required.");
      const cents = toCents(amount);
      if (cents <= 0n || !/^[A-Z]{3}$/.test(currency) || note.length < 3 || note.length > 100) throw new TypeError("Refund amount, currency or note is invalid.");
      const body = { refund_id: refundId, refund_amount: Number(cents) / 100, refund_note: note, refund_speed: "STANDARD" };
      if (refundSplits !== undefined) {
        if (!Array.isArray(refundSplits)) throw new TypeError("Refund split allocation must be an array.");
        let splitTotal = 0n;
        body.refund_splits = refundSplits.map((row) => {
          if (typeof row.vendor !== "string" || !row.vendor) throw new TypeError("Each refund split requires a Cashfree vendor reference.");
          const part = toCents(row.amount); splitTotal += part;
          return { vendor: row.vendor, amount: Number(part) / 100 };
        });
        if (splitTotal !== cents) throw new TypeError("Refund splits must equal the refund amount exactly.");
      }
      const result = await request(`/orders/${encodeURIComponent(providerOrderId)}/refunds`, { method: "POST", idempotencyKey, body });
      const refund = Array.isArray(result) ? result.find((row) => row?.refund_id === refundId) : result;
      if (!refund || refund.order_id !== providerOrderId || refund.refund_id !== refundId || toCents(refund.refund_amount) !== cents || refund.refund_currency !== currency || !refund.refund_status || (refund.cf_refund_id != null && typeof refund.cf_refund_id !== "string")) throw new CashfreeApiError("PROVIDER_RESPONSE_MISMATCH");
      return { provider: "CASHFREE", providerOrderId, providerRefundId: String(refund.cf_refund_id || refundId), refundId, amount: Number(cents) / 100, currency, status: String(refund.refund_status).toUpperCase(), providerSettlementReference: refund.refund_arn || null };
    },
    async retrieveSettlement() { throw new ProviderUnavailableError("EASY_SPLIT_SETTLEMENT_LOOKUP_REQUIRES_ACCOUNT_CONTRACT"); },
    async reconcile() { throw new ProviderUnavailableError("EASY_SPLIT_RECONCILIATION_REQUIRES_ACCOUNT_CONTRACT"); },
  };
}

module.exports = { createCashfreeSandboxAdapter, cashfreeSandboxConfig, CashfreeApiError, CASHFREE_SANDBOX_ORIGIN, CASHFREE_API_VERSION };

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createCashfreeSandboxAdapter, CashfreeApiError, CASHFREE_SANDBOX_ORIGIN, CASHFREE_API_VERSION } = require("../src/services/cashfreeAdapter");

const env = {
  PAYMENTS_ENABLED: "true", PAYMENT_PROVIDER: "CASHFREE", PAYMENT_PROVIDER_MODE: "sandbox", NODE_ENV: "test",
  CASHFREE_SANDBOX_CLIENT_ID: "synthetic-client-id", CASHFREE_SANDBOX_CLIENT_SECRET: "synthetic-client-secret",
  CASHFREE_SANDBOX_WEBHOOK_SECRET: "synthetic-webhook-secret-not-a-real-key",
};
const uuid = "ca62dede-6605-4cdc-b00c-3ef76c51d88a";

test("Cashfree adapter requires explicit sandbox selection and dedicated credentials", () => {
  assert.throws(() => createCashfreeSandboxAdapter({ env: { ...env, PAYMENT_PROVIDER_MODE: "live" }, fetchImpl: async () => {} }), { code: "SANDBOX_CONFIGURATION_INVALID" });
  assert.throws(() => createCashfreeSandboxAdapter({ env: { ...env, CASHFREE_SANDBOX_CLIENT_SECRET: "" }, fetchImpl: async () => {} }), { code: "SANDBOX_CREDENTIALS_MISSING" });
  assert.throws(() => createCashfreeSandboxAdapter({ env: { ...env, NODE_ENV: "production" }, fetchImpl: async () => {} }), { code: "SANDBOX_FORBIDDEN_IN_PRODUCTION" });
});

test("Cashfree payment order posts validated data only to the fixed sandbox origin", async () => {
  let observed;
  const adapter = createCashfreeSandboxAdapter({ env, fetchImpl: async (url, options) => {
    observed = { url: String(url), options };
    return new Response(JSON.stringify({ order_id: "sv_order_123", cf_order_id: "cf_order_synthetic", payment_session_id: "session_synthetic", order_amount: 100, order_currency: "INR", order_status: "ACTIVE" }), { status: 200 });
  } });
  const session = await adapter.createPaymentSession({ orderId: "sv_order_123", amount: "100.00", currency: "INR", customer: { customer_id: "synthetic-user", customer_phone: "9999999999" }, idempotencyKey: uuid, splits: [{ vendor: "synthetic_vendor_a", amount: "90.00" }] });
  assert.equal(observed.url, `${CASHFREE_SANDBOX_ORIGIN}/orders`);
  assert.equal(observed.options.headers["x-client-id"], env.CASHFREE_SANDBOX_CLIENT_ID);
  assert.equal(observed.options.headers["x-client-secret"], env.CASHFREE_SANDBOX_CLIENT_SECRET);
  assert.equal(observed.options.headers["x-api-version"], CASHFREE_API_VERSION);
  assert.equal(observed.options.headers["x-idempotency-key"], uuid);
  assert.deepEqual(JSON.parse(observed.options.body).order_splits, [{ vendor: "synthetic_vendor_a", amount: 90 }]);
  assert.equal(session.paymentSessionId, "session_synthetic");
  assert.equal(session.providerOrderReference, "cf_order_synthetic");
  assert.equal(session.simulated, false);
});

test("provider amount and currency mismatches are rejected", async () => {
  const adapter = createCashfreeSandboxAdapter({ env, fetchImpl: async () => new Response(JSON.stringify({ order_id: "sv_order_123", payment_session_id: "session_synthetic", order_amount: 99, order_currency: "INR", order_status: "ACTIVE" }), { status: 200 }) });
  await assert.rejects(adapter.createPaymentSession({ orderId: "sv_order_123", amount: 100, currency: "INR", customer: { customer_id: "u1", customer_phone: "9999999999" }, idempotencyKey: uuid }), { code: "PROVIDER_RESPONSE_MISMATCH" });
});

test("transient create-order retry reuses the same idempotency key and redacts provider errors", async () => {
  const calls = [];
  const adapter = createCashfreeSandboxAdapter({ env, maxRetries: 1, fetchImpl: async (_url, options) => {
    calls.push(options.headers["x-idempotency-key"]);
    if (calls.length === 1) return new Response(JSON.stringify({ message: env.CASHFREE_SANDBOX_CLIENT_SECRET }), { status: 503 });
    return new Response(JSON.stringify({ order_id: "sv_order_123", payment_session_id: "session_synthetic", order_amount: 10, order_currency: "INR", order_status: "ACTIVE" }), { status: 200 });
  } });
  await adapter.createPaymentSession({ orderId: "sv_order_123", amount: 10, currency: "INR", customer: { customer_id: "u1", customer_phone: "9999999999" }, idempotencyKey: uuid });
  assert.deepEqual(calls, [uuid, uuid]);
  const failed = createCashfreeSandboxAdapter({ env, maxRetries: 0, fetchImpl: async () => new Response(JSON.stringify({ message: env.CASHFREE_SANDBOX_CLIENT_SECRET }), { status: 401 }) });
  await assert.rejects(failed.createPaymentSession({ orderId: "sv_order_123", amount: 10, currency: "INR", customer: { customer_id: "u1", customer_phone: "9999999999" }, idempotencyKey: uuid }), (error) => {
    assert.ok(error instanceof CashfreeApiError);
    assert.equal(error.code, "PROVIDER_REJECTED_REQUEST");
    assert.equal(error.message.includes(env.CASHFREE_SANDBOX_CLIENT_SECRET), false);
    return true;
  });
});

test("Cashfree refund is idempotent and requires seller refund splits to match total", async () => {
  let requestBody;
  const adapter = createCashfreeSandboxAdapter({ env, fetchImpl: async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return new Response(JSON.stringify({ refund_id: requestBody.refund_id, cf_refund_id: "cf_refund_synthetic", order_id: "sv_order_123", refund_amount: 20, refund_currency: "INR", refund_status: "PENDING" }), { status: 200 });
  } });
  await assert.rejects(adapter.initiateRefund({ providerOrderId: "sv_order_123", refundId: "refund123", amount: 20, idempotencyKey: uuid, refundSplits: [{ vendor: "vendor_a", amount: 19 }] }), TypeError);
  const refund = await adapter.initiateRefund({ providerOrderId: "sv_order_123", refundId: "refund123", amount: 20, idempotencyKey: uuid, refundSplits: [{ vendor: "vendor_a", amount: 20 }] });
  assert.equal(refund.providerRefundId, "cf_refund_synthetic");
  assert.equal(refund.status, "PENDING");
});

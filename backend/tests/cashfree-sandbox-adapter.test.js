const assert = require("node:assert/strict");
const { test } = require("node:test");
const { ProviderDisabledError, ProviderUnavailableError } = require("../src/services/paymentProviders");
const { getCashfreeSandboxAdapter, SANDBOX_API_ORIGIN } = require("../src/services/cashfreeSandboxAdapter");

const validEnv = () => ({
  PAYMENTS_ENABLED: "true",
  PAYMENT_PROVIDER: "CASHFREE",
  PAYMENT_PROVIDER_MODE: "sandbox",
  PAYMENT_SANDBOX_SIMULATOR: "true",
  PAYMENT_SANDBOX_WEBHOOK_SECRET: "synthetic-sandbox-webhook-secret-only",
  NODE_ENV: "test",
});

test("Cashfree simulator fails closed when disabled, misconfigured, or in production", () => {
  assert.throws(() => getCashfreeSandboxAdapter({ ...validEnv(), PAYMENTS_ENABLED: "false" }), ProviderDisabledError);
  assert.throws(() => getCashfreeSandboxAdapter({ ...validEnv(), PAYMENT_PROVIDER_MODE: "production" }), ProviderUnavailableError);
  assert.throws(() => getCashfreeSandboxAdapter({ ...validEnv(), PAYMENT_PROVIDER: "RAZORPAY" }), ProviderUnavailableError);
  assert.throws(() => getCashfreeSandboxAdapter({ ...validEnv(), NODE_ENV: "production" }), ProviderUnavailableError);
  assert.throws(() => getCashfreeSandboxAdapter({ ...validEnv(), PAYMENT_SANDBOX_WEBHOOK_SECRET: "" }), ProviderUnavailableError);
});

test("simulator creates a clearly synthetic session and never returns live checkout credentials", async () => {
  const adapter = getCashfreeSandboxAdapter(validEnv());
  const session = await adapter.createPaymentSession({ amount: "125.50", currency: "INR", internalReference: "synthetic-order-1" });
  assert.equal(adapter.mode, "sandbox-simulator");
  assert.equal(adapter.apiOrigin, SANDBOX_API_ORIGIN);
  assert.equal(session.simulated, true);
  assert.equal(session.checkoutUrl, null);
  assert.equal(session.amount, "125.50");
  assert.equal(session.internalReference, "synthetic-order-1");
  assert.match(session.providerOrderId, /^sev_test_[a-f0-9]{32}$/);
  assert.equal(JSON.stringify(session).includes("synthetic-sandbox-webhook-secret-only"), false);
  await assert.rejects(adapter.createPaymentSession({ amount: 0, internalReference: "bad" }), TypeError);
});

test("simulated events satisfy the Cashfree webhook contract and reject altered bytes", () => {
  const adapter = getCashfreeSandboxAdapter(validEnv());
  const notice = adapter.createSimulatedWebhook({ eventId: "evt_synthetic_1", orderId: "sev_test_00000000000000000000000000000000", amount: 125.5 });
  assert.equal(adapter.verifyWebhookSignature(notice.rawBody, notice.headers), true);
  const event = adapter.parseWebhook(notice.rawBody, notice.headers);
  assert.equal(event.eventId, "evt_synthetic_1");
  assert.equal(event.providerOrderId, "sev_test_00000000000000000000000000000000");
  assert.equal(event.status, "SUCCESSFUL");
  assert.equal(event.amount, "125.50");
  assert.equal(adapter.verifyWebhookSignature(Buffer.concat([notice.rawBody, Buffer.from(" ")]), notice.headers), false);
  assert.throws(() => adapter.createSimulatedWebhook({ orderId: "live-order-123", amount: 1 }), TypeError);
});

test("unimplemented provider side effects stay unavailable in simulator", async () => {
  const adapter = getCashfreeSandboxAdapter(validEnv());
  await assert.rejects(adapter.initiateRefund(), { code: "SANDBOX_REFUNDS_REQUIRE_PROVIDER_CONTRACT" });
  await assert.rejects(adapter.retrieveSettlement(), { code: "SANDBOX_SETTLEMENTS_REQUIRE_PROVIDER_CONTRACT" });
  await assert.rejects(adapter.reconcile(), { code: "SANDBOX_RECONCILIATION_REQUIRES_PROVIDER_CONTRACT" });
});

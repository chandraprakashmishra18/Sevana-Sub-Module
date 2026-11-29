const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { test } = require("node:test");
const providers = require("../src/services/paymentProviders");
const paymentService = require("../src/services/paymentService");
const states = require("../src/services/paymentStates");

test("provider configuration is disabled by default and payment creation makes no network call", async () => {
  const previous = process.env.PAYMENTS_ENABLED;
  process.env.PAYMENTS_ENABLED = "false";
  try {
    assert.equal(providers.paymentsEnabled({}), false);
    assert.throws(() => paymentService.createPaymentSession(), { code: "PAYMENTS_DISABLED" });
    assert.throws(() => providers.configuredAdapter("RAZORPAY", {}), { code: "PAYMENTS_DISABLED" });
  } finally {
    if (previous === undefined) delete process.env.PAYMENTS_ENABLED;
    else process.env.PAYMENTS_ENABLED = previous;
  }
});

test("Razorpay raw-body signatures accept only the exact signed bytes", () => {
  const secret = "synthetic-razorpay-webhook-secret";
  const raw = Buffer.from('{"event":"payment.captured","payload":{"amount":1}}');
  const valid = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(providers.verifyRazorpaySignature(raw, valid, secret), true);
  assert.equal(providers.verifyRazorpaySignature(Buffer.from(`${raw} `), valid, secret), false);
  assert.equal(providers.verifyRazorpaySignature(raw, "00", secret), false);
  assert.equal(providers.verifyRazorpaySignature(raw, valid, ""), false);
});

test("Cashfree signature binds timestamp and exact raw body", () => {
  const secret = "synthetic-cashfree-webhook-secret";
  const timestamp = "1796000000";
  const raw = Buffer.from('{"type":"PAYMENT_SUCCESS_WEBHOOK"}');
  const signature = crypto.createHmac("sha256", secret).update(Buffer.concat([Buffer.from(timestamp), raw])).digest("base64");
  assert.equal(providers.verifyCashfreeSignature(raw, signature, timestamp, secret), true);
  assert.equal(providers.verifyCashfreeSignature(raw, signature, `${timestamp}0`, secret), false);
  assert.equal(providers.verifyCashfreeSignature(raw, signature, "not-a-timestamp", secret), false);
});

test("payment transitions allow later verified capture but never regress captured state", () => {
  assert.equal(states.nextPaymentStatus("PENDING", "SUCCESSFUL"), "SUCCESSFUL");
  assert.equal(states.nextPaymentStatus("FAILED", "SUCCESSFUL"), "SUCCESSFUL");
  assert.equal(states.nextPaymentStatus("SUCCESSFUL", "FAILED"), "SUCCESSFUL");
  assert.equal(states.canTransition(states.MARKETPLACE_ORDER_TRANSITIONS, "EXPIRED", "PAID"), false);
  assert.equal(states.canTransition(states.MARKETPLACE_ORDER_TRANSITIONS, "EXPIRED", "PAYMENT_REVIEW"), true);
  assert.equal(states.canTransition(states.DONATION_TRANSITIONS, "SUCCESSFUL", "FAILED"), false);
});

test("invalid webhook signatures cause no persistence calls", async () => {
  let transactionCalled = false;
  const db = { $transaction: async () => { transactionCalled = true; } };
  const result = await paymentService.processVerifiedWebhook({ provider: "TEST", rawBody: Buffer.from("{}"), headers: {}, adapter: { verifyWebhookSignature: () => false }, db });
  assert.deepEqual(result, { accepted: false, reason: "INVALID_SIGNATURE" });
  assert.equal(transactionCalled, false);
});

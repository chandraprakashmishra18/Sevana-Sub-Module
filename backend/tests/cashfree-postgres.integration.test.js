const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const dotenv = require("dotenv");

const backendDir = path.resolve(__dirname, "..");
const envPath = path.join(backendDir, ".env.test");
if (!fs.existsSync(envPath)) throw new Error("Missing backend/.env.test; refusing payment integration writes.");
const testEnv = dotenv.parse(fs.readFileSync(envPath, "utf8"));
const url = new URL(testEnv.DATABASE_URL || "");
if (url.hostname !== "127.0.0.1" || url.port !== "5432" || decodeURIComponent(url.pathname.slice(1)) !== "sevana_isolated_test") {
  throw new Error("Refusing Cashfree integration: backend/.env.test must target 127.0.0.1:5432/sevana_isolated_test.");
}

process.env.DATABASE_URL = testEnv.DATABASE_URL;
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = crypto.randomBytes(48).toString("hex");
process.env.PAYMENTS_ENABLED = "true";
process.env.PAYMENT_PROVIDER = "CASHFREE";
process.env.PAYMENT_PROVIDER_MODE = "sandbox";
process.env.CASHFREE_SANDBOX_CLIENT_ID = "synthetic-cashfree-client-id";
process.env.CASHFREE_SANDBOX_CLIENT_SECRET = "synthetic-cashfree-client-secret";
process.env.CASHFREE_SANDBOX_WEBHOOK_SECRET = "synthetic-cashfree-webhook-secret";

const { PrismaClient } = require("@prisma/client");
const jwt = require("jsonwebtoken");
const app = require("../src/app");
const prisma = new PrismaClient();
const originalFetch = globalThis.fetch;
let server;
let apiBase;
const providerOrders = [];
const refundIdempotencyKeys = [];

function signedWebhook({ eventId, orderId, paymentId, amount, status = "SUCCESS" }) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const rawBody = Buffer.from(JSON.stringify({ type: status === "SUCCESS" ? "PAYMENT_SUCCESS_WEBHOOK" : "PAYMENT_FAILED_WEBHOOK", event_id: eventId,
    data: { payment: { cf_payment_id: paymentId, order_id: orderId, payment_status: status, payment_amount: Number(amount).toFixed(2), payment_currency: "INR" } } }));
  const signature = crypto.createHmac("sha256", process.env.CASHFREE_SANDBOX_WEBHOOK_SECRET).update(Buffer.concat([Buffer.from(timestamp), rawBody])).digest("base64");
  return { rawBody, headers: { "content-type": "application/json", "x-webhook-signature": signature, "x-webhook-timestamp": timestamp } };
}
function signedRefundWebhook({ eventId, orderId, paymentId, refundId, refundAmount }) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const rawBody = Buffer.from(JSON.stringify({ type: "REFUND_STATUS_WEBHOOK", event_id: eventId,
    data: { refund: { cf_payment_id: paymentId, cf_refund_id: refundId, order_id: orderId, refund_amount: Number(refundAmount).toFixed(2), refund_currency: "INR", refund_status: "SUCCESS" } } }));
  const signature = crypto.createHmac("sha256", process.env.CASHFREE_SANDBOX_WEBHOOK_SECRET).update(Buffer.concat([Buffer.from(timestamp), rawBody])).digest("base64");
  return { rawBody, headers: { "content-type": "application/json", "x-webhook-signature": signature, "x-webhook-timestamp": timestamp } };
}

async function callApi(pathname, { token, method = "GET", body, headers = {} } = {}) {
  const response = await originalFetch(`${apiBase}${pathname}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json() };
}

test("Cashfree sandbox HTTP flow records a multi-NGO split and a separate donation after signed webhooks", async (t) => {
  const identity = await prisma.$queryRaw`SELECT current_database() AS name, inet_server_addr()::text AS host, inet_server_port() AS port, (SELECT oid FROM pg_database WHERE datname=current_database()) AS oid, (SELECT oid FROM pg_database WHERE datname='sevana_community') AS protected_oid`;
  assert.equal(identity[0].name, "sevana_isolated_test");
  assert.match(identity[0].host, /^127\.0\.0\.1(?:\/\d+)?$/);
  assert.equal(identity[0].port, 5432);
  assert.notEqual(String(identity[0].oid), String(identity[0].protected_oid));
  const migrations = await prisma.$queryRaw`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY started_at`;
  assert.equal(migrations.length, 12);
  assert.ok(migrations.some((row) => row.migration_name === "20261204100000_cashfree_provider_readiness"));

  const nonce = crypto.randomUUID();
  const customer = await prisma.user.create({ data: { fullName: "Synthetic Sandbox Customer", email: `cashfree-customer-${nonce}@example.test`, passwordHash: "synthetic-test-only", phone: "9999999999" } });
  const admin = await prisma.user.create({ data: { fullName: "Synthetic Payment Admin", email: `cashfree-admin-${nonce}@example.test`, passwordHash: "synthetic-test-only", platformRole: "ADMIN" } });
  const sellerUsers = await Promise.all(["a", "b"].map((key) => prisma.user.create({ data: { fullName: `Synthetic Seller ${key}`, email: `cashfree-seller-${key}-${nonce}@example.test`, passwordHash: "synthetic-test-only" } })));
  const orgs = await Promise.all(["a", "b"].map((key) => prisma.organization.create({ data: { name: `Synthetic Cashfree NGO ${key} ${nonce}`, type: "NGO", verificationStatus: "VERIFIED" } })));
  for (let i = 0; i < 2; i += 1) {
    await prisma.organizationPaymentReadiness.create({ data: { organizationId: orgs[i].id, provider: "CASHFREE", providerVendorReference: `synthetic_vendor_${i}_${nonce.replaceAll("-", "")}`,
      onboardingStatus: "APPROVED", kycStatus: "VERIFIED", bankVerificationStatus: "VERIFIED", settlementEligible: true, providerConfirmedAt: new Date() } });
  }
  await prisma.organizationMember.createMany({ data: orgs.map((organization, index) => ({ organizationId: organization.id, userId: sellerUsers[index].id, role: "OWNER" })) });
  const category = await prisma.productCategory.create({ data: { slug: `cashfree-${nonce}`, name: `Cashfree ${nonce}` } });
  const products = await Promise.all(orgs.map((organization, index) => prisma.product.create({ data: { organizationId: organization.id, categoryId: category.id,
    name: `Synthetic item ${index}`, description: "Integration fixture", price: "100.00", inventory: 2, isActive: true } })));
  const token = jwt.sign({ sub: customer.id }, process.env.JWT_SECRET, { expiresIn: "10m" });
  const adminToken = jwt.sign({ sub: admin.id }, process.env.JWT_SECRET, { expiresIn: "10m" });
  const originalConfig = await prisma.marketplaceCommissionConfig.findUnique({ where: { key: "MARKETPLACE" }, select: { ratePercent: true } });
  assert.ok(originalConfig);

  globalThis.fetch = async (urlValue, options = {}) => {
    const requestUrl = new URL(String(urlValue));
    assert.equal(requestUrl.origin, "https://sandbox.cashfree.com");
    if (requestUrl.pathname === "/pg/orders") {
      const order = JSON.parse(options.body);
      providerOrders.push(order);
      return new Response(JSON.stringify({ order_id: order.order_id, cf_order_id: `cf_${nonce}_${providerOrders.length}`, payment_session_id: `session_${nonce}_${providerOrders.length}`,
        order_amount: order.order_amount, order_currency: order.order_currency, order_status: "ACTIVE" }), { status: 200 });
    }
    if (requestUrl.pathname.endsWith("/refunds")) {
      const request = JSON.parse(options.body);
      assert.match(options.headers["x-idempotency-key"], /^[0-9a-f-]{36}$/i);
      refundIdempotencyKeys.push(options.headers["x-idempotency-key"]);
      return new Response(JSON.stringify({ refund_id: request.refund_id, cf_refund_id: `cfr_${request.refund_id}`, order_id: requestUrl.pathname.split("/")[3], refund_amount: request.refund_amount, refund_currency: "INR", refund_status: "PENDING" }), { status: 200 });
    }
    throw new Error("Unexpected Cashfree sandbox URL.");
  };

  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  apiBase = `http://127.0.0.1:${server.address().port}/api`;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  for (const product of products) assert.equal((await callApi("/marketplace/cart/items", { token, method: "POST", body: { productId: product.id, quantity: 1 } })).status, 201);
  const checkout = await callApi("/marketplace/checkout", { token, method: "POST", headers: { "Idempotency-Key": crypto.randomUUID() }, body: {} });
  assert.equal(checkout.status, 201);
  assert.equal(checkout.body.data.totalAmount, "200.00");
  assert.equal(checkout.body.data.commissionRatePercent, originalConfig.ratePercent.toFixed(2));
  const orderId = checkout.body.data.id;
  const paymentSession = await callApi(`/payments/marketplace-orders/${orderId}/session`, { token, method: "POST", body: {} });
  assert.equal(paymentSession.status, 201);
  assert.equal(providerOrders[0].order_splits.length, 2);
  assert.equal(providerOrders[0].order_splits.reduce((sum, split) => sum + Number(split.amount), 0).toFixed(2), "180.00");
  assert.equal(providerOrders[0].order_amount, 200);
  const persistedBefore = await prisma.marketplaceOrder.findUnique({ where: { id: orderId }, include: { paymentTransactions: { include: { attempts: true } }, sellerOrders: true } });
  assert.equal(persistedBefore.paymentTransactions.length, 1);
  assert.equal(persistedBefore.paymentTransactions[0].provider, "CASHFREE");
  assert.equal(persistedBefore.paymentTransactions[0].attempts[0].providerOrderReference.startsWith("cf_"), true);
  assert.equal(persistedBefore.commissionRatePercent.toFixed(2), originalConfig.ratePercent.toFixed(2));

  const marketOrderRef = persistedBefore.paymentTransactions[0].providerOrderId;
  const marketNotice = signedWebhook({ eventId: `market_${nonce}`, orderId: marketOrderRef, paymentId: `cfpay_market_${nonce}`, amount: "200.00" });
  const accepted = await originalFetch(`${apiBase}/payments/webhooks/CASHFREE`, { method: "POST", headers: marketNotice.headers, body: marketNotice.rawBody });
  assert.equal(accepted.status, 200);
  const duplicate = await originalFetch(`${apiBase}/payments/webhooks/CASHFREE`, { method: "POST", headers: marketNotice.headers, body: marketNotice.rawBody });
  assert.equal(duplicate.status, 200);
  const paidOrder = await prisma.marketplaceOrder.findUnique({ where: { id: orderId }, include: { sellerOrders: { include: { settlementEntries: true } }, paymentTransactions: true } });
  assert.equal(paidOrder.status, "PAID");
  assert.equal(paidOrder.sellerOrders.length, 2);
  assert.ok(paidOrder.sellerOrders.every((seller) => seller.settlementEntries.length === 1 && seller.settlementEntries[0].amount.toFixed(2) === "90.00"));
  assert.equal(await prisma.sellerSettlement.count({ where: { paymentTransactionId: paidOrder.paymentTransactions[0].id } }), 2);

  const refundOneKey = crypto.randomUUID();
  const refundOne = await callApi(`/payments/${paidOrder.paymentTransactions[0].id}/refunds`, { token: adminToken, method: "POST", body: { idempotencyKey: refundOneKey, amount: "50.00", currency: "INR", reason: "Synthetic partial refund", allocations: [{ sellerOrderId: paidOrder.sellerOrders[0].id, eligibleRefundAmount: "50.00" }] } });
  assert.equal(refundOne.status, 202);
  assert.equal(refundOne.body.data.status, "PROCESSING");
  const refundReplay = await callApi(`/payments/${paidOrder.paymentTransactions[0].id}/refunds`, { token: adminToken, method: "POST", body: { idempotencyKey: refundOneKey, amount: "50.00", currency: "INR", reason: "Synthetic partial refund", allocations: [{ sellerOrderId: paidOrder.sellerOrders[0].id, eligibleRefundAmount: "50.00" }] } });
  assert.equal(refundReplay.status, 202);
  assert.equal(refundReplay.body.data.refundId, refundOne.body.data.refundId);
  assert.equal(refundIdempotencyKeys[0], refundIdempotencyKeys[1]);
  assert.equal(await prisma.refundRecord.count({ where: { paymentTransactionId: paidOrder.paymentTransactions[0].id } }), 1);
  assert.equal((await prisma.sellerSettlement.findFirst({ where: { sellerOrderId: paidOrder.sellerOrders[0].id } })).amount.toFixed(2), "90.00");
  const refundOneRow = await prisma.refundRecord.findUnique({ where: { id: refundOne.body.data.refundId } });
  const refundOneNotice = signedRefundWebhook({ eventId: `refundone_${nonce}`, orderId: marketOrderRef, paymentId: `cfpay_market_${nonce}`, refundId: refundOneRow.providerRefundId, refundAmount: "50.00" });
  const refundOneResponse = await originalFetch(`${apiBase}/payments/webhooks/CASHFREE`, { method: "POST", headers: refundOneNotice.headers, body: refundOneNotice.rawBody });
  assert.equal(refundOneResponse.status, 200);
  assert.equal((await prisma.refundRecord.findUnique({ where: { id: refundOneRow.id } })).status, "SUCCESSFUL");
  assert.equal((await prisma.sellerSettlement.findFirst({ where: { sellerOrderId: paidOrder.sellerOrders[0].id } })).amount.toFixed(2), "45.00");

  const refundTwo = await callApi(`/payments/${paidOrder.paymentTransactions[0].id}/refunds`, { token: adminToken, method: "POST", body: { idempotencyKey: crypto.randomUUID(), amount: "150.00", currency: "INR", reason: "Synthetic remaining refund", allocations: [
    { sellerOrderId: paidOrder.sellerOrders[0].id, eligibleRefundAmount: "50.00" }, { sellerOrderId: paidOrder.sellerOrders[1].id, eligibleRefundAmount: "100.00" },
  ] } });
  assert.equal(refundTwo.status, 202);
  const refundTwoRow = await prisma.refundRecord.findUnique({ where: { id: refundTwo.body.data.refundId } });
  const refundTwoNotice = signedRefundWebhook({ eventId: `refundtwo_${nonce}`, orderId: marketOrderRef, paymentId: `cfpay_market_${nonce}`, refundId: refundTwoRow.providerRefundId, refundAmount: "150.00" });
  const refundTwoResponse = await originalFetch(`${apiBase}/payments/webhooks/CASHFREE`, { method: "POST", headers: refundTwoNotice.headers, body: refundTwoNotice.rawBody });
  assert.equal(refundTwoResponse.status, 200);
  const fullyRefundedOrder = await prisma.marketplaceOrder.findUnique({ where: { id: orderId }, include: { sellerOrders: { include: { settlementEntries: true } }, paymentTransactions: true } });
  assert.equal(fullyRefundedOrder.status, "REFUNDED");
  assert.ok(fullyRefundedOrder.sellerOrders.every((seller) => seller.settlementEntries[0].amount.toFixed(2) === "0.00"));
  assert.equal(await prisma.commissionRefundReversal.count({ where: { refundRecordId: { in: [refundOneRow.id, refundTwoRow.id] } } }), 3);

  const donation = await callApi("/donations/intents", { token, method: "POST", body: { organizationId: orgs[0].id, amount: 25, anonymous: true } });
  assert.equal(donation.status, 201);
  const donationSession = await callApi(`/payments/donations/${donation.body.data.id}/session`, { token, method: "POST", body: {} });
  assert.equal(donationSession.status, 201);
  assert.equal(Object.hasOwn(providerOrders[1], "order_splits"), false);
  const donationPayment = await prisma.paymentTransaction.findFirst({ where: { donationId: donation.body.data.id } });
  const donationNotice = signedWebhook({ eventId: `donation_${nonce}`, orderId: donationPayment.providerOrderId, paymentId: `cfpay_donation_${nonce}`, amount: "25.00" });
  const donationWebhook = await originalFetch(`${apiBase}/payments/webhooks/CASHFREE`, { method: "POST", headers: donationNotice.headers, body: donationNotice.rawBody });
  assert.equal(donationWebhook.status, 200);
  assert.equal((await prisma.donation.findUnique({ where: { id: donation.body.data.id } })).status, "SUCCESSFUL");
  assert.equal((await prisma.marketplaceCommissionConfig.findUnique({ where: { key: "MARKETPLACE" } })).ratePercent.toFixed(2), originalConfig.ratePercent.toFixed(2));
});

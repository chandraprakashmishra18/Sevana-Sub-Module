const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const Module = require("node:module");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "test-only-sevana-aid-secret";
const orgA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const orgB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ownerA = "11111111-1111-4111-8111-111111111111";
const ownerB = "22222222-2222-4222-8222-222222222222";
const memberA = "33333333-3333-4333-8333-333333333333";
const beneficiary = "44444444-4444-4444-8444-444444444444";
const publicCampaign = "aaaaaaaa-0000-4000-8000-000000000009";
const orgs = new Map([[orgA, { id: orgA, verificationStatus: "VERIFIED" }], [orgB, { id: orgB, verificationStatus: "VERIFIED" }]]);
const memberships = [
  { userId: ownerA, organizationId: orgA, role: "OWNER" },
  { userId: ownerB, organizationId: orgB, role: "OWNER" },
  { userId: memberA, organizationId: orgA, role: "MEMBER" },
];
const requests = new Map();
const distributions = [];
const notifications = [];
const audits = [];
let sequence = 0;

const fakePrisma = {
  organization: { findUnique: async ({ where }) => orgs.get(where.id) || null },
  organizationMember: {
    findUnique: async ({ where }) => memberships.find((m) => m.userId === where.organizationId_userId.userId && m.organizationId === where.organizationId_userId.organizationId) || null,
    findFirst: async ({ where }) => memberships.find((m) => m.userId === where.userId && m.organizationId === where.organizationId && where.role.in.includes(m.role)) || null,
    findMany: async ({ where }) => memberships.filter((m) => m.organizationId === where.organizationId && where.role.in.includes(m.role)).map(({ userId }) => ({ userId })),
  },
  aidRequest: {
    create: async ({ data }) => { const row = { id: `request-${++sequence}`, status: "SUBMITTED", ...data, createdAt: new Date(), updatedAt: new Date() }; requests.set(row.id, row); return { id: row.id, organizationId: row.organizationId, title: row.title, category: row.category, urgency: row.urgency, status: row.status, createdAt: row.createdAt }; },
    findMany: async ({ where }) => [...requests.values()].filter((r) => Object.entries(where).every(([k, v]) => r[k] === v)),
    findFirst: async ({ where }) => [...requests.values()].find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) || null,
    update: async ({ where, data, select }) => { const row = requests.get(where.id); Object.assign(row, data, { updatedAt: new Date() }); return Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])); },
  },
  aidDistribution: {
    create: async ({ data, select }) => { const row = { id: `distribution-${distributions.length + 1}`, distributedAt: new Date(), ...data }; distributions.push(row); return Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])); },
    findMany: async ({ where }) => distributions.filter((r) => Object.entries(where).every(([k, v]) => r[k] === v)),
  },
  campaign: { findUnique: async ({ where }) => where.id === publicCampaign ? { id: publicCampaign, status: "ACTIVE", organizationId: orgA, organization: { verificationStatus: "VERIFIED" } } : null },
  notification: {
    create: async ({ data }) => { notifications.push(data); return data; },
    createMany: async ({ data }) => { notifications.push(...data); return { count: data.length }; },
  },
  adminAuditLog: { create: async ({ data }) => { audits.push(data); return data; } },
  $transaction: async (callback) => callback(fakePrisma),
};

const prismaPath = require.resolve("../src/config/prisma");
const mock = new Module(prismaPath, module); mock.filename = prismaPath; mock.loaded = true; mock.exports = fakePrisma;
require.cache[prismaPath] = mock;
const app = require("../src/app");
let server;
let baseUrl;
before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { if (server) await new Promise((resolve) => server.close(resolve)); });

function auth(userId) { return jwt.sign({ sub: userId }, process.env.JWT_SECRET, { expiresIn: "5m" }); }
async function call(path, { userId, orgId, method = "GET", body } = {}) {
  const headers = {};
  if (userId) headers.Authorization = `Bearer ${auth(userId)}`;
  if (orgId) headers["X-Organization-Id"] = orgId;
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch(`${baseUrl}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, body: await response.json() };
}

test("aid requests are private to their requester and selected NGO", async () => {
  const created = await call("/api/aid-requests", { method: "POST", userId: beneficiary, body: { organizationId: orgB, title: "Emergency food support", description: "A sufficiently detailed synthetic aid request for testing.", category: "FOOD_SUPPORT", beneficiaryName: "Should be rejected" } });
  assert.equal(created.status, 400, "unnecessary beneficiary PII is rejected");
  const submitted = await call("/api/aid-requests", { method: "POST", userId: beneficiary, body: { organizationId: orgB, title: "Emergency food support", description: "A sufficiently detailed synthetic aid request for testing.", category: "FOOD_SUPPORT" } });
  assert.equal(submitted.status, 201);
  assert.equal(submitted.body.data.organizationId, orgB);
  assert.equal("requesterId" in submitted.body.data, false);
  const mine = await call("/api/aid-requests/mine", { userId: beneficiary });
  assert.equal(mine.status, 200);
  assert.equal(mine.body.data.length, 1);
  assert.equal((await call("/api/aid-requests/organization", { userId: ownerA, orgId: orgA })).body.data.length, 0);
  const orgBList = await call("/api/aid-requests/organization", { userId: ownerB, orgId: orgB });
  assert.equal(orgBList.status, 200);
  assert.equal(orgBList.body.data[0].id, submitted.body.data.id);
  const crossTenant = await call(`/api/aid-requests/${submitted.body.data.id}/review`, { userId: ownerA, orgId: orgA, method: "PATCH", body: { status: "REJECTED" } });
  assert.equal(crossTenant.status, 404);
  assert.equal(requests.get(submitted.body.data.id).status, "SUBMITTED");
});

test("aid review and distribution require a manager and write audit and notification records", async () => {
  const submitted = await call("/api/aid-requests", { method: "POST", userId: beneficiary, body: { organizationId: orgA, title: "Medical supplies request", description: "A sufficiently detailed synthetic request for medical supplies.", category: "MEDICAL_AID" } });
  const id = submitted.body.data.id;
  const memberReview = await call(`/api/aid-requests/${id}/review`, { userId: memberA, orgId: orgA, method: "PATCH", body: { status: "APPROVED" } });
  assert.equal(memberReview.status, 403);
  const missingContext = await call(`/api/aid-requests/${id}/review`, { userId: ownerA, method: "PATCH", body: { status: "APPROVED" } });
  assert.equal(missingContext.status, 400);
  const invalidContext = await call("/api/aid-requests/organization", { userId: ownerA, orgId: "not-a-uuid" });
  assert.equal(invalidContext.status, 400);
  const approved = await call(`/api/aid-requests/${id}/review`, { userId: ownerA, orgId: orgA, method: "PATCH", body: { status: "APPROVED", reviewNotes: "Synthetic review" } });
  assert.equal(approved.status, 200);
  const fulfilled = await call(`/api/aid-requests/${id}/distributions`, { userId: ownerA, orgId: orgA, method: "POST", body: { itemDescription: "Medical kit", quantity: 2 } });
  assert.equal(fulfilled.status, 201);
  assert.equal(requests.get(id).status, "FULFILLED");
  assert.equal(distributions.at(-1).organizationId, orgA);
  assert.equal(audits.length, 2);
  assert.equal(notifications.some((n) => n.userId === beneficiary), true);
  const historyFromOtherNgo = await call(`/api/aid-requests/${id}/distributions`, { userId: ownerB, orgId: orgB });
  assert.equal(historyFromOtherNgo.status, 404);
});

test("public campaign disbursement summaries do not expose internal notes", async () => {
  distributions.push({ id: "public-distribution", campaignId: publicCampaign, organizationId: orgA, amount: 25, currency: "INR", itemDescription: null, notes: "Synthetic private beneficiary detail", distributedAt: new Date() });
  const publicResponse = await call(`/api/campaigns/${publicCampaign}/disbursements`);
  assert.equal(publicResponse.status, 200);
  assert.equal(publicResponse.body.data[0].description, "Resource distribution");
  assert.equal(JSON.stringify(publicResponse.body).includes("Synthetic private beneficiary detail"), false);
  const managerResponse = await call(`/api/campaigns/${publicCampaign}/disbursements`, { userId: ownerA, orgId: orgA });
  assert.equal(managerResponse.body.data[0].description, "Synthetic private beneficiary detail");
});

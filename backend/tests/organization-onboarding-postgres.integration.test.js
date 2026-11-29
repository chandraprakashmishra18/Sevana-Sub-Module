// Real Express + PostgreSQL onboarding/security verification. Uses only the
// separately configured .env.test database and retains synthetic fixtures.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");
const { test } = require("node:test");

const backendDir = path.resolve(__dirname, "..");
const envPath = path.join(backendDir, ".env.test");
if (!fs.existsSync(envPath)) throw new Error("Missing backend/.env.test; refusing to run onboarding integration tests.");
const env = dotenv.parse(fs.readFileSync(envPath, "utf8"));
const configuredUrl = new URL(env.DATABASE_URL || "");
const configuredName = decodeURIComponent(configuredUrl.pathname.slice(1));
if (configuredUrl.hostname !== "127.0.0.1" || configuredUrl.port !== "5432" || configuredName !== "sevana_isolated_test" || configuredName === "sevana_community") {
  throw new Error("Refusing integration test: test configuration must identify 127.0.0.1:5432/sevana_isolated_test.");
}
process.env.DATABASE_URL = env.DATABASE_URL;
process.env.JWT_SECRET = crypto.randomBytes(48).toString("hex");
process.env.PAYMENTS_ENABLED = "false";
process.env.NODE_ENV = "test";

const { PrismaClient } = require("@prisma/client");
const jwt = require("jsonwebtoken");
const prisma = new PrismaClient();
let server;

test("organization onboarding isolates NGOs and records real HTTP decisions", async (t) => {
  // Independent live identity check immediately before any fixture writes.
  const identity = await prisma.$queryRaw`SELECT current_database() AS name, inet_server_addr()::text AS host, inet_server_port() AS port, (SELECT oid FROM pg_database WHERE datname = current_database()) AS oid, (SELECT oid FROM pg_database WHERE datname = 'sevana_community') AS protected_oid`;
  assert.equal(identity[0].name, "sevana_isolated_test");
  assert.match(identity[0].host, /^127\.0\.0\.1(?:\/\d+)?$/);
  assert.equal(identity[0].port, 5432);
  assert.ok(identity[0].protected_oid, "protected sevana_community database must exist for positive separation check");
  assert.notEqual(String(identity[0].oid), String(identity[0].protected_oid));
  const migrations = await prisma.$queryRaw`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY started_at`;
  assert.equal(migrations.length, 13, "all thirteen migrations, including document security, must be applied");
  assert.equal(migrations.at(-1).migration_name, "20261206120000_organization_document_security");

  const nonce = crypto.randomUUID();
  const [ownerA, ownerB, memberA, multi, selfAdmin, globalAdmin, ordinary] = await Promise.all([
    prisma.user.create({ data: { fullName: "Synthetic Onboarding NGO A Owner", email: `onboard-a-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
    prisma.user.create({ data: { fullName: "Synthetic Onboarding NGO B Owner", email: `onboard-b-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
    prisma.user.create({ data: { fullName: "Synthetic Onboarding NGO A Staff", email: `onboard-staff-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
    prisma.user.create({ data: { fullName: "Synthetic Multi NGO Member", email: `onboard-multi-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
    prisma.user.create({ data: { fullName: "Synthetic Admin Member", email: `onboard-self-admin-${nonce}@example.test`, passwordHash: "synthetic-test-only", platformRole: "ADMIN" } }),
    prisma.user.create({ data: { fullName: "Synthetic Independent Platform Admin", email: `onboard-admin-${nonce}@example.test`, passwordHash: "synthetic-test-only", platformRole: "ADMIN" } }),
    prisma.user.create({ data: { fullName: "Synthetic Ordinary User", email: `onboard-user-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
  ]);
  const [orgA, orgB, concurrentOrg, actionOrg, rejectOrg, suspendOrg] = await Promise.all([
    prisma.organization.create({ data: { name: `Synthetic Onboarding A ${nonce}`, type: "NGO", email: `contact-a-${nonce}@example.test`, phone: "+910000000001", onboardingStatus: "DRAFT" } }),
    prisma.organization.create({ data: { name: `Synthetic Onboarding B ${nonce}`, type: "NGO", email: `contact-b-${nonce}@example.test`, phone: "+910000000002", onboardingStatus: "SUBMITTED", onboardingSubmittedAt: new Date() } }),
    prisma.organization.create({ data: { name: `Synthetic Concurrent Review ${nonce}`, type: "NGO", onboardingStatus: "SUBMITTED", onboardingSubmittedAt: new Date() } }),
    prisma.organization.create({ data: { name: `Synthetic Action Required ${nonce}`, type: "NGO", onboardingStatus: "SUBMITTED", onboardingSubmittedAt: new Date() } }),
    prisma.organization.create({ data: { name: `Synthetic Rejection ${nonce}`, type: "NGO", onboardingStatus: "UNDER_REVIEW", onboardingSubmittedAt: new Date() } }),
    prisma.organization.create({ data: { name: `Synthetic Suspension ${nonce}`, type: "NGO", onboardingStatus: "APPROVED", verificationStatus: "VERIFIED", verifiedAt: new Date() } }),
  ]);
  await prisma.organizationMember.createMany({ data: [
    { organizationId: orgA.id, userId: ownerA.id, role: "OWNER" }, { organizationId: orgB.id, userId: ownerB.id, role: "OWNER" },
    { organizationId: orgA.id, userId: memberA.id, role: "MEMBER" }, { organizationId: orgA.id, userId: multi.id, role: "ADMIN" },
    { organizationId: orgB.id, userId: multi.id, role: "COORDINATOR" }, { organizationId: orgB.id, userId: selfAdmin.id, role: "ADMIN" },
    { organizationId: actionOrg.id, userId: ownerA.id, role: "OWNER" }, { organizationId: rejectOrg.id, userId: ownerB.id, role: "OWNER" },
    { organizationId: suspendOrg.id, userId: ownerB.id, role: "OWNER" },
  ] });

  const app = require("../src/app");
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = (user, role = user.platformRole) => jwt.sign({ sub: user.id, platformRole: role }, process.env.JWT_SECRET, { expiresIn: "5m" });
  async function request(route, { user, organizationId, method = "GET", body, role, headers: extra = {} } = {}) {
    const headers = { ...extra };
    if (user) headers.Authorization = `Bearer ${token(user, role)}`;
    if (organizationId) headers["X-Organization-Id"] = organizationId;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(`${base}${route}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const contentType = response.headers.get("content-type") || "";
    return { status: response.status, body: contentType.includes("application/json") ? await response.json() : null };
  }

  try {
    await t.test("organization profile access follows selected membership and role", async () => {
      assert.equal((await request(`/api/organizations/${orgA.id}/onboarding`, { user: ownerA, organizationId: orgA.id })).status, 200);
      assert.equal((await request(`/api/organizations/${orgB.id}/onboarding`, { user: ownerA, organizationId: orgA.id })).status, 404);
      assert.equal((await request(`/api/organizations/${orgA.id}/onboarding`, { user: ownerA })).status, 400);
      assert.equal((await request(`/api/organizations/${orgA.id}/onboarding`, { user: ownerA, organizationId: "not-an-id" })).status, 400);
      assert.equal((await request(`/api/organizations/${orgA.id}/onboarding`, { user: memberA, organizationId: orgA.id })).status, 403);
      assert.equal((await request(`/api/organizations/${orgB.id}/onboarding`, { user: ownerB, organizationId: orgB.id })).status, 200);
      assert.equal((await request(`/api/organizations/${orgA.id}/onboarding`, { user: multi, organizationId: orgA.id })).status, 200);
      assert.equal((await request(`/api/organizations/${orgB.id}/onboarding`, { user: multi, organizationId: orgB.id })).status, 403, "COORDINATOR must not access legal onboarding documents");
    });

    await t.test("profile updates are tenant scoped and cannot alter status", async () => {
      const update = await request(`/api/organizations/${orgA.id}/onboarding`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { legalOrganizationName: "Synthetic A Legal Name", onboardingStatus: "APPROVED" } });
      assert.equal(update.status, 400, "strict input schema rejects client-set status");
      const valid = await request(`/api/organizations/${orgA.id}/onboarding`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { legalOrganizationName: "Synthetic A Legal Name" } });
      assert.equal(valid.status, 200);
      const crossUpdate = await request(`/api/organizations/${orgB.id}/onboarding`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { legalOrganizationName: "Unauthorized edit" } });
      assert.equal(crossUpdate.status, 404);
      const persisted = await prisma.organization.findUnique({ where: { id: orgB.id }, select: { legalOrganizationName: true, onboardingStatus: true } });
      assert.equal(persisted.legalOrganizationName, null); assert.equal(persisted.onboardingStatus, "SUBMITTED");
    });

    await t.test("document upload and submission fail closed without private storage", async () => {
      const before = await prisma.organizationVerificationDocument.count({ where: { organizationId: orgA.id } });
      const uploaded = await fetch(`${base}/api/organizations/${orgA.id}/onboarding/documents`, { method: "POST", headers: { Authorization: `Bearer ${token(ownerA)}`, "X-Organization-Id": orgA.id, "X-Document-Type": "REGISTRATION_PROOF", "Content-Type": "application/octet-stream" }, body: Buffer.from("%PDF-1.7 synthetic document") });
      assert.equal(uploaded.status, 503);
      const missingDocument = crypto.randomUUID();
      assert.equal((await request(`/api/organizations/${orgA.id}/onboarding/documents/${missingDocument}`, { user: ownerA, organizationId: orgA.id })).status, 503, "document access remains unavailable when private storage is not configured");
      assert.equal((await request(`/api/organizations/${orgA.id}/onboarding/documents/${missingDocument}`, { user: memberA, organizationId: orgA.id })).status, 403, "ordinary members cannot access verification documents");
      assert.equal((await request(`/api/organizations/${orgA.id}/onboarding/submit`, { user: ownerA, organizationId: orgA.id, method: "POST", body: {} })).status, 503);
      assert.equal(await prisma.organizationVerificationDocument.count({ where: { organizationId: orgA.id } }), before);
      const status = await prisma.organization.findUnique({ where: { id: orgA.id }, select: { onboardingStatus: true, onboardingSubmittedAt: true } });
      assert.equal(status.onboardingStatus, "DRAFT"); assert.equal(status.onboardingSubmittedAt, null);
      const readiness = await request(`/api/organizations/${orgA.id}/readiness`, { user: ownerA, organizationId: orgA.id });
      assert.equal(readiness.status, 200);
      assert.equal(readiness.body.data.requirements.find((item) => item.id === "payments").status, "DISABLED");
      assert.equal(readiness.body.data.requirements.find((item) => item.id === "provider").status, "PENDING");
    });

    await t.test("document quarantine, versions, scan gates, cross-NGO retrieval and review use real PostgreSQL/HTTP", async () => {
      const storage = require("../src/services/privateOrganizationDocumentStorage");
      const scanner = require("../src/services/organizationDocumentScanner");
      const objects = new Map();
      storage.configurePrivateOrganizationDocumentStorage({
        async put(key, bytes) { if (objects.has(key)) throw new Error("overwrite"); objects.set(key, Buffer.from(bytes)); },
        async get(key) { if (!objects.has(key)) throw new Error("missing"); return Buffer.from(objects.get(key)); },
        async head(key) { return { byteSize: objects.get(key)?.length }; },
        async delete(key) { objects.delete(key); return true; },
        async healthCheck() { return { available: true, provider: "synthetic-test-adapter" }; },
      });
      scanner.configureOrganizationDocumentScanner({ async scan() { return { status: "UNAVAILABLE", failureCode: "SCANNER_UNAVAILABLE", scannerName: "Synthetic test scanner" }; } });
      const file1 = Buffer.from("%PDF-1.7 synthetic quarantined document");
      const first = await fetch(`${base}/api/organizations/${orgA.id}/onboarding/documents`, { method: "POST", headers: { Authorization: `Bearer ${token(ownerA)}`, "X-Organization-Id": orgA.id, "X-Document-Type": "REGISTRATION_PROOF", "Content-Type": "application/octet-stream" }, body: file1 });
      assert.equal(first.status, 202);
      const firstBody = await first.json();
      assert.equal(firstBody.data.lifecycleStatus, "QUARANTINED");
      assert.equal(firstBody.data.scanStatus, "UNAVAILABLE");
      const firstRow = await prisma.organizationVerificationDocument.findUnique({ where: { id: firstBody.data.id }, include: { events: true } });
      assert.equal(firstRow.lifecycleStatus, "QUARANTINED"); assert.equal(firstRow.sha256, crypto.createHash("sha256").update(file1).digest("hex"));
      assert.ok(firstRow.events.some((event) => event.action === "SCAN_UNAVAILABLE"));
      assert.equal((await request(`/api/organizations/${orgA.id}/onboarding/documents/${firstRow.id}`, { user: ownerA, organizationId: orgA.id })).status, 404);
      assert.equal((await request(`/api/admin/organizations/${orgA.id}/onboarding/documents/${firstRow.id}`, { user: globalAdmin })).status, 404);
      assert.equal((await request(`/api/admin/organizations/${orgA.id}/onboarding/documents/${firstRow.id}`, { user: globalAdmin, method: "PATCH", body: { reviewStatus: "ACCEPTED" } })).status, 409);

      scanner.configureOrganizationDocumentScanner({ async scan() { return { status: "CLEAN", scannerName: "Synthetic test scanner", scannerVersion: "test-only" }; } });
      const file2 = Buffer.from("%PDF-1.7 synthetic clean replacement");
      const second = await fetch(`${base}/api/organizations/${orgA.id}/onboarding/documents`, { method: "POST", headers: { Authorization: `Bearer ${token(ownerA)}`, "X-Organization-Id": orgA.id, "X-Document-Type": "REGISTRATION_PROOF", "Content-Type": "application/octet-stream" }, body: file2 });
      assert.equal(second.status, 201);
      const secondBody = await second.json();
      assert.equal(secondBody.data.lifecycleStatus, "CLEAN"); assert.equal(secondBody.data.scanStatus, "CLEAN"); assert.equal(secondBody.data.version, 2);
      const [oldRow, cleanRow] = await Promise.all([
        prisma.organizationVerificationDocument.findUnique({ where: { id: firstRow.id } }),
        prisma.organizationVerificationDocument.findUnique({ where: { id: secondBody.data.id, }, include: { events: true } }),
      ]);
      assert.equal(oldRow.lifecycleStatus, "SUPERSEDED"); assert.equal(oldRow.replacesDocumentId, null);
      assert.equal(cleanRow.replacesDocumentId, firstRow.id); assert.equal(cleanRow.scannerVersion, "test-only");
      assert.ok(cleanRow.events.some((event) => event.action === "SCAN_CLEAN"));

      const ownRead = await fetch(`${base}/api/organizations/${orgA.id}/onboarding/documents/${cleanRow.id}`, { headers: { Authorization: `Bearer ${token(ownerA)}`, "X-Organization-Id": orgA.id } });
      assert.equal(ownRead.status, 200); assert.deepEqual(Buffer.from(await ownRead.arrayBuffer()), file2);
      assert.equal((await request(`/api/organizations/${orgA.id}/onboarding/documents/${cleanRow.id}`, { user: ownerB, organizationId: orgB.id })).status, 404);
      assert.equal((await request(`/api/admin/organizations/${orgA.id}/onboarding/documents/${cleanRow.id}`, { user: ordinary, role: "ADMIN" })).status, 403);
      const adminRead = await fetch(`${base}/api/admin/organizations/${orgA.id}/onboarding/documents/${cleanRow.id}`, { headers: { Authorization: `Bearer ${token(globalAdmin)}` } });
      assert.equal(adminRead.status, 200); assert.deepEqual(Buffer.from(await adminRead.arrayBuffer()), file2);
      const review = await request(`/api/admin/organizations/${orgA.id}/onboarding/documents/${cleanRow.id}`, { user: globalAdmin, method: "PATCH", body: { reviewStatus: "ACCEPTED" } });
      assert.equal(review.status, 200);
      const approved = await prisma.organizationVerificationDocument.findUnique({ where: { id: cleanRow.id }, include: { events: true } });
      assert.equal(approved.lifecycleStatus, "APPROVED"); assert.equal(approved.reviewStatus, "ACCEPTED");
      assert.ok(approved.events.some((event) => event.action === "DOCUMENT_ACCEPTED"));
    });

    await t.test("platform authorization, transition rules, audit, history and notifications are enforced", async () => {
      assert.equal((await request(`/api/admin/organizations/${orgB.id}/onboarding`, { user: ordinary, role: "ADMIN", method: "PATCH", body: { status: "UNDER_REVIEW", reason: "synthetic review" } })).status, 403, "JWT admin claim is not authoritative");
      const selfReview = await request(`/api/admin/organizations/${orgB.id}/onboarding`, { user: selfAdmin, method: "PATCH", body: { status: "UNDER_REVIEW", reason: "synthetic review" } });
      assert.equal(selfReview.status, 403, `organization member cannot review its own organization: ${JSON.stringify(selfReview.body)}`);
      assert.equal((await request(`/api/admin/organizations/${orgB.id}/onboarding`, { user: globalAdmin, method: "PATCH", body: { status: "APPROVED", reason: "synthetic approval" } })).status, 409, "SUBMITTED cannot skip review");
      const emptyReason = await request(`/api/admin/organizations/${orgB.id}/onboarding`, { user: globalAdmin, method: "PATCH", body: { status: "UNDER_REVIEW", reason: "   " } });
      assert.equal(emptyReason.status, 400);
      const review = await request(`/api/admin/organizations/${orgB.id}/onboarding`, { user: globalAdmin, method: "PATCH", body: { status: "UNDER_REVIEW", reason: "Synthetic review started" } });
      assert.equal(review.status, 200);
      const approval = await request(`/api/admin/organizations/${orgB.id}/onboarding`, { user: globalAdmin, method: "PATCH", body: { status: "APPROVED", reason: "Synthetic test decision only" } });
      assert.equal(approval.status, 200);
      const [persisted, history, audit, notification] = await Promise.all([
        prisma.organization.findUnique({ where: { id: orgB.id }, select: { onboardingStatus: true, verificationStatus: true, verifiedAt: true } }),
        prisma.organizationVerificationEvent.findMany({ where: { organizationId: orgB.id }, orderBy: { createdAt: "asc" } }),
        prisma.adminAuditLog.findMany({ where: { entityType: "Organization", entityId: orgB.id, action: "ORGANIZATION_ONBOARDING_DECIDED" } }),
        prisma.notification.findFirst({ where: { organizationId: orgB.id, userId: ownerB.id, title: "Organization approved" } }),
      ]);
      assert.equal(persisted.onboardingStatus, "APPROVED"); assert.equal(persisted.verificationStatus, "VERIFIED"); assert.ok(persisted.verifiedAt);
      assert.deepEqual(history.map((event) => event.toStatus), ["UNDER_REVIEW", "APPROVED"]);
      assert.equal(history[1].reason, "Synthetic test decision only");
      assert.equal(audit.length, 2); assert.ok(notification); assert.equal(notification.organizationId, orgB.id);
      const noResuspend = await request(`/api/admin/organizations/${orgB.id}/onboarding`, { user: globalAdmin, method: "PATCH", body: { status: "REJECTED", reason: "invalid from approved" } });
      assert.equal(noResuspend.status, 409);
      const concurrent = await Promise.all(["UNDER_REVIEW", "ACTION_REQUIRED"].map((status) => request(`/api/admin/organizations/${concurrentOrg.id}/onboarding`, { user: globalAdmin, method: "PATCH", body: { status, reason: `Synthetic concurrent ${status}` } })));
      assert.deepEqual(concurrent.map((response) => response.status).sort(), [200, 409]);
      const [concurrentState, concurrentHistory] = await Promise.all([
        prisma.organization.findUnique({ where: { id: concurrentOrg.id }, select: { onboardingStatus: true } }),
        prisma.organizationVerificationEvent.findMany({ where: { organizationId: concurrentOrg.id } }),
      ]);
      assert.ok(["UNDER_REVIEW", "ACTION_REQUIRED"].includes(concurrentState.onboardingStatus));
      assert.equal(concurrentHistory.length, 1, "only the winning transition may be committed");
      assert.equal(concurrentHistory[0].toStatus, concurrentState.onboardingStatus);

      const correction = await request(`/api/admin/organizations/${actionOrg.id}/onboarding`, { user: globalAdmin, method: "PATCH", body: { status: "ACTION_REQUIRED", reason: "Synthetic correction request" } });
      const correctionEdit = await request(`/api/organizations/${actionOrg.id}/onboarding`, { user: ownerA, organizationId: actionOrg.id, method: "PATCH", body: { legalOrganizationName: "Corrected Synthetic Name" } });
      assert.equal(correction.status, 200); assert.equal(correctionEdit.status, 200);
      const rejected = await request(`/api/admin/organizations/${rejectOrg.id}/onboarding`, { user: globalAdmin, method: "PATCH", body: { status: "REJECTED", reason: "Synthetic rejection test reason" } });
      const suspended = await request(`/api/admin/organizations/${suspendOrg.id}/onboarding`, { user: globalAdmin, method: "PATCH", body: { status: "SUSPENDED", reason: "Synthetic suspension test reason" } });
      assert.equal(rejected.status, 200); assert.equal(suspended.status, 200);
      const [actionState, rejectState, suspendState] = await Promise.all([
        prisma.organization.findUnique({ where: { id: actionOrg.id }, select: { onboardingStatus: true } }),
        prisma.organization.findUnique({ where: { id: rejectOrg.id }, select: { onboardingStatus: true, verificationStatus: true } }),
        prisma.organization.findUnique({ where: { id: suspendOrg.id }, select: { onboardingStatus: true, verificationStatus: true, verifiedAt: true } }),
      ]);
      assert.equal(actionState.onboardingStatus, "ACTION_REQUIRED");
      assert.equal(rejectState.onboardingStatus, "REJECTED"); assert.equal(rejectState.verificationStatus, "REJECTED");
      assert.equal(suspendState.onboardingStatus, "SUSPENDED"); assert.equal(suspendState.verificationStatus, "SUSPENDED"); assert.equal(suspendState.verifiedAt, null);
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
    await require("../src/config/prisma").$disconnect();
  }
});

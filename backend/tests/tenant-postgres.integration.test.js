// Real PostgreSQL + HTTP integration test. Requires backend/.env.test to point only
// at the dedicated sevana_isolated_test database. Synthetic fixtures are retained.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const dotenv = require("dotenv");
const commissionMath = require("../src/services/marketplaceCommission");

const backendDir = path.resolve(__dirname, "..");
const testEnvPath = path.join(backendDir, ".env.test");
if (!fs.existsSync(testEnvPath)) throw new Error("Missing backend/.env.test; configure the isolated test database first.");
const testEnv = dotenv.parse(fs.readFileSync(testEnvPath, "utf8"));
const testUrl = new URL(testEnv.DATABASE_URL || "");
const testDatabase = decodeURIComponent(testUrl.pathname.slice(1));
if (testUrl.hostname !== "127.0.0.1" || testUrl.port !== "5432" || testDatabase !== "sevana_isolated_test" || testDatabase === "sevana_community") {
  throw new Error("Refusing integration test: DATABASE_URL must identify 127.0.0.1:5432/sevana_isolated_test.");
}
process.env.DATABASE_URL = testEnv.DATABASE_URL;
process.env.JWT_SECRET = crypto.randomBytes(48).toString("hex");
process.env.PAYMENTS_ENABLED = "false";

const { PrismaClient } = require("@prisma/client");
const jwt = require("jsonwebtoken");
const prisma = new PrismaClient();
let server;

test("real PostgreSQL multi-NGO tenant isolation over HTTP", async (t) => {
  const identity = await prisma.$queryRaw`SELECT current_database() AS name, inet_server_addr()::text AS host, inet_server_port() AS port`;
  assert.equal(identity[0].name, "sevana_isolated_test");
  assert.match(identity[0].host, /^127\.0\.0\.1(?:\/\d+)?$/);
  assert.equal(identity[0].port, 5432);
  const migrations = await prisma.$queryRaw`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY started_at`;
  assert.equal(migrations.length, 12, "all twelve repository migrations must be applied before seeding");

  const nonce = crypto.randomUUID();
  const [ownerA, ownerB, staffA, multi, platformAdmin, claimOnlyAdmin, invitee, rejectInvitee, expiredInvitee] = await Promise.all([
    prisma.user.create({ data: { fullName: "Synthetic NGO A Owner", email: `ngo-a-owner-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
    prisma.user.create({ data: { fullName: "Synthetic NGO B Owner", email: `ngo-b-owner-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
    prisma.user.create({ data: { fullName: "Synthetic NGO A Staff", email: `ngo-a-staff-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
    prisma.user.create({ data: { fullName: "Synthetic Multi NGO User", email: `multi-ngo-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
    prisma.user.create({ data: { fullName: "Synthetic Platform Admin", email: `platform-admin-${nonce}@example.test`, passwordHash: "synthetic-test-only", platformRole: "ADMIN" } }),
    prisma.user.create({ data: { fullName: "Synthetic Claim Only Admin", email: `claim-admin-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
    prisma.user.create({ data: { fullName: "Synthetic Invitation Recipient", email: `invitee-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
    prisma.user.create({ data: { fullName: "Synthetic Rejection Recipient", email: `reject-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
    prisma.user.create({ data: { fullName: "Synthetic Expired Recipient", email: `expired-${nonce}@example.test`, passwordHash: "synthetic-test-only" } }),
  ]);
  const [orgA, orgB] = await Promise.all([
    prisma.organization.create({ data: { name: `Synthetic NGO A ${nonce}`, type: "NGO", verificationStatus: "VERIFIED" } }),
    prisma.organization.create({ data: { name: `Synthetic NGO B ${nonce}`, type: "NGO", verificationStatus: "VERIFIED" } }),
  ]);
  await prisma.organizationMember.createMany({ data: [
    { organizationId: orgA.id, userId: ownerA.id, role: "OWNER" },
    { organizationId: orgB.id, userId: ownerB.id, role: "OWNER" },
    { organizationId: orgA.id, userId: staffA.id, role: "MEMBER" },
    { organizationId: orgA.id, userId: multi.id, role: "ADMIN" },
    { organizationId: orgB.id, userId: multi.id, role: "COORDINATOR" },
  ] });
  const [campaignA, campaignB] = await Promise.all([
    prisma.campaign.create({ data: { organizationId: orgA.id, createdById: ownerA.id, title: `Synthetic A campaign ${nonce}`, description: "Synthetic private campaign for integration verification.", category: "EDUCATION", status: "DRAFT" } }),
    prisma.campaign.create({ data: { organizationId: orgB.id, createdById: ownerB.id, title: `Synthetic B campaign ${nonce}`, description: "Synthetic private campaign for integration verification.", category: "EDUCATION", status: "DRAFT" } }),
  ]);
  const campFields = { description: "Synthetic private camp for tenant verification.", type: "EDUCATIONAL", status: "DRAFT", startsAt: new Date("2031-01-01T09:00:00Z"), endsAt: new Date("2031-01-01T12:00:00Z") };
  const [campA, campB] = await Promise.all([
    prisma.camp.create({ data: { ...campFields, title: `Synthetic A camp ${nonce}`, organizationId: orgA.id, createdById: ownerA.id } }),
    prisma.camp.create({ data: { ...campFields, title: `Synthetic B camp ${nonce}`, organizationId: orgB.id, createdById: ownerB.id } }),
  ]);
  const registrationB = await prisma.campRegistration.create({ data: { campId: campB.id, userId: ownerB.id, fullName: "Synthetic NGO B Participant", email: ownerB.email, status: "REGISTERED" } });

  const app = require("../src/app");
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const makeToken = (user, role = user.platformRole) => jwt.sign({ sub: user.id, platformRole: role }, process.env.JWT_SECRET, { expiresIn: "5m" });
  async function request(route, { user, organizationId, method = "GET", body, role, headers: extraHeaders = {} } = {}) {
    const headers = { ...extraHeaders };
    if (user) headers.Authorization = `Bearer ${makeToken(user, role)}`;
    if (organizationId) headers["X-Organization-Id"] = organizationId;
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch(`${base}${route}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  }

  await t.test("each NGO reads only its own campaigns and camps", async () => {
    for (const [user, org, ownCampaign, otherCampaign, ownCamp, otherCamp] of [
      [ownerA, orgA, campaignA, campaignB, campA, campB],
      [ownerB, orgB, campaignB, campaignA, campB, campA],
    ]) {
      const [campaigns, camps] = await Promise.all([
        request("/api/campaigns/mine", { user, organizationId: org.id }),
        request("/api/camps/mine", { user, organizationId: org.id }),
      ]);
      assert.equal(campaigns.status, 200); assert.ok(campaigns.body.data.some((item) => item.id === ownCampaign.id)); assert.ok(!campaigns.body.data.some((item) => item.id === otherCampaign.id));
      assert.equal(camps.status, 200); assert.ok(camps.body.data.some((item) => item.id === ownCamp.id)); assert.ok(!camps.body.data.some((item) => item.id === otherCamp.id));
    }
  });

  await t.test("cross-NGO reads and updates are denied with no database effects; delete routes do not exist", async () => {
    const [campaignRead, campRead, campaignUpdate, campUpdate, registrationRead, registrationUpdate, campaignDelete, campDelete] = await Promise.all([
      request(`/api/campaigns/${campaignB.id}`, { user: ownerA, organizationId: orgA.id }),
      request(`/api/camps/${campB.id}`, { user: ownerA, organizationId: orgA.id }),
      request(`/api/campaigns/${campaignB.id}`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { title: "Unauthorized change" } }),
      request(`/api/camps/${campB.id}`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { title: "Unauthorized change" } }),
      request(`/api/camps/${campB.id}/registrations`, { user: ownerA, organizationId: orgA.id }),
      request(`/api/camps/${campB.id}/registrations/${registrationB.id}`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { attendance: "PRESENT" } }),
      request(`/api/campaigns/${campaignB.id}`, { user: ownerA, organizationId: orgA.id, method: "DELETE" }),
      request(`/api/camps/${campB.id}`, { user: ownerA, organizationId: orgA.id, method: "DELETE" }),
    ]);
    assert.deepEqual([campaignRead.status, campRead.status, campaignUpdate.status, campUpdate.status, registrationRead.status, registrationUpdate.status], [404, 404, 404, 404, 404, 404]);
    assert.deepEqual([campaignDelete.status, campDelete.status], [404, 404]);
    assert.equal((await prisma.campaign.findUnique({ where: { id: campaignB.id } })).title, campaignB.title);
    assert.equal((await prisma.camp.findUnique({ where: { id: campB.id } })).title, campB.title);
    assert.ok(await prisma.campaign.findUnique({ where: { id: campaignB.id } }));
    assert.ok(await prisma.camp.findUnique({ where: { id: campB.id } }));
  });

  await t.test("context and role requirements are enforced", async () => {
    assert.equal((await request("/api/campaigns/mine", { user: ownerA })).status, 400);
    assert.equal((await request("/api/camps/mine", { user: ownerA, organizationId: "invalid-id" })).status, 400);
    const before = await prisma.campaign.count({ where: { organizationId: orgA.id } });
    const created = await request("/api/campaigns", { user: staffA, organizationId: orgA.id, method: "POST", body: { title: "Unauthorized staff campaign", description: "This sufficiently long description should never be persisted.", category: "EDUCATION" } });
    assert.equal(created.status, 403);
    const campsBefore = await prisma.camp.count({ where: { organizationId: orgA.id } });
    const campCreated = await request("/api/camps", { user: staffA, organizationId: orgA.id, method: "POST", body: { title: "Unauthorized staff camp", description: "This sufficiently long description should never be persisted.", type: "EDUCATIONAL", startsAt: "2031-01-01T09:00:00Z", endsAt: "2031-01-01T12:00:00Z" } });
    assert.equal(campCreated.status, 403);
    const moderation = await request(`/api/admin/campaigns/${campaignA.id}/moderation`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { status: "PAUSED", reason: "Synthetic attempt" } });
    assert.equal(moderation.status, 403);
    assert.equal(await prisma.campaign.count({ where: { organizationId: orgA.id } }), before);
    assert.equal(await prisma.camp.count({ where: { organizationId: orgA.id } }), campsBefore);
  });

  await t.test("a dual member switches organization context and platform admin remains separate", async () => {
    const a = await request("/api/campaigns/mine", { user: multi, organizationId: orgA.id });
    const b = await request("/api/campaigns/mine", { user: multi, organizationId: orgB.id });
    assert.equal(a.status, 200); assert.ok(a.body.data.some((item) => item.id === campaignA.id)); assert.ok(!a.body.data.some((item) => item.id === campaignB.id));
    assert.equal(b.status, 200); assert.ok(b.body.data.some((item) => item.id === campaignB.id)); assert.ok(!b.body.data.some((item) => item.id === campaignA.id));
    assert.equal((await request("/api/admin/summary", { user: ownerA })).status, 403);
    assert.equal((await request("/api/admin/summary", { user: claimOnlyAdmin, role: "ADMIN" })).status, 403);
    assert.equal((await request("/api/admin/summary", { user: platformAdmin })).status, 200);
  });

  await t.test("invitation issuance is normalized, hashed, single-pending, and tenant-scoped", async () => {
    const issued = await request(`/api/organizations/${orgA.id}/invitations`, { user: ownerA, organizationId: orgA.id, method: "POST", body: { email: invitee.email.toUpperCase(), role: "COORDINATOR" } });
    assert.equal(issued.status, 201);
    const record = await prisma.organizationInvitation.findUnique({ where: { id: issued.body.data.id } });
    assert.equal(record.email, invitee.email.toLowerCase());
    assert.equal(record.role, "COORDINATOR");
    assert.notEqual(record.tokenHash, issued.body.data.invitationToken);
    assert.equal(record.tokenHash, require("node:crypto").createHash("sha256").update(issued.body.data.invitationToken).digest("hex"));
    const duplicate = await request(`/api/organizations/${orgA.id}/invitations`, { user: ownerA, organizationId: orgA.id, method: "POST", body: { email: invitee.email, role: "MEMBER" } });
    assert.equal(duplicate.status, 409);
    const listA = await request(`/api/organizations/${orgA.id}/invitations`, { user: ownerA, organizationId: orgA.id });
    assert.equal(listA.status, 200);
    assert.equal(listA.body.data.some((item) => item.id === record.id), true);
    assert.equal(JSON.stringify(listA.body).includes(issued.body.data.invitationToken), false);
    assert.equal(JSON.stringify(listA.body).includes("tokenHash"), false);
    const listB = await request(`/api/organizations/${orgB.id}/invitations`, { user: ownerB, organizationId: orgB.id });
    assert.equal(listB.body.data.some((item) => item.id === record.id), false);
    const wrongAccount = await request("/api/organizations/invitations/accept", { user: ownerB, organizationId: orgA.id, method: "POST", body: { token: issued.body.data.invitationToken } });
    assert.equal(wrongAccount.status, 403);
    assert.equal((await prisma.organizationInvitation.findUnique({ where: { id: record.id } })).status, "PENDING");
    return { id: record.id, token: issued.body.data.invitationToken };
  });

  await t.test("invitation acceptance, rejection, expiry, replay and concurrent use are safe", async () => {
    const pending = await prisma.organizationInvitation.findFirst({ where: { organizationId: orgA.id, email: invitee.email.toLowerCase(), status: "PENDING" } });
    const tokenFromRecord = pending && (await prisma.organizationInvitation.findUnique({ where: { id: pending.id } })).tokenHash;
    assert.ok(tokenFromRecord);
    // Re-issue once to retain the raw token only in this test process, as a real issuer receives it once.
    await prisma.organizationInvitation.update({ where: { id: pending.id }, data: { status: "REVOKED", revokedAt: new Date() } });
    const fresh = await request(`/api/organizations/${orgA.id}/invitations`, { user: ownerA, organizationId: orgA.id, method: "POST", body: { email: invitee.email, role: "COORDINATOR" } });
    assert.equal(fresh.status, 201);
    const wrongOrg = await request("/api/organizations/invitations/accept", { user: invitee, organizationId: orgB.id, method: "POST", body: { token: fresh.body.data.invitationToken } });
    assert.equal(wrongOrg.status, 404);
    const [first, second] = await Promise.all([
      request("/api/organizations/invitations/accept", { user: invitee, organizationId: orgA.id, method: "POST", body: { token: fresh.body.data.invitationToken } }),
      request("/api/organizations/invitations/accept", { user: invitee, organizationId: orgA.id, method: "POST", body: { token: fresh.body.data.invitationToken } }),
    ]);
    assert.deepEqual([first.status, second.status].sort(), [200, 409]);
    const accepted = await prisma.organizationInvitation.findUnique({ where: { id: fresh.body.data.id } });
    assert.equal(accepted.status, "ACCEPTED"); assert.equal(accepted.acceptedUserId, invitee.id);
    assert.equal((await prisma.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: orgA.id, userId: invitee.id } } })).role, "COORDINATOR");
    const replay = await request("/api/organizations/invitations/accept", { user: invitee, organizationId: orgA.id, method: "POST", body: { token: fresh.body.data.invitationToken } });
    assert.equal(replay.status, 409);

    const expired = await request(`/api/organizations/${orgA.id}/invitations`, { user: ownerA, organizationId: orgA.id, method: "POST", body: { email: expiredInvitee.email, role: "MEMBER" } });
    assert.equal(expired.status, 201);
    await prisma.organizationInvitation.update({ where: { id: expired.body.data.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const expiredAccept = await request("/api/organizations/invitations/accept", { user: expiredInvitee, organizationId: orgA.id, method: "POST", body: { token: expired.body.data.invitationToken } });
    assert.equal(expiredAccept.status, 410);
    assert.equal((await prisma.organizationInvitation.findUnique({ where: { id: expired.body.data.id } })).status, "REVOKED");

    const declined = await request(`/api/organizations/${orgA.id}/invitations`, { user: ownerA, organizationId: orgA.id, method: "POST", body: { email: rejectInvitee.email, role: "MEMBER" } });
    assert.equal(declined.status, 201);
    const declineResult = await request("/api/organizations/invitations/reject", { user: rejectInvitee, organizationId: orgA.id, method: "POST", body: { token: declined.body.data.invitationToken } });
    assert.equal(declineResult.status, 200);
    assert.equal((await prisma.organizationInvitation.findUnique({ where: { id: declined.body.data.id } })).status, "DECLINED");
  });

  await t.test("invitation revocation and membership role/removal protections are enforced", async () => {
    const revokedFor = await prisma.user.create({ data: { fullName: "Synthetic Revoked Recipient", email: `revoked-${nonce}@example.test`, passwordHash: "synthetic-test-only" } });
    const invite = await request(`/api/organizations/${orgA.id}/invitations`, { user: ownerA, organizationId: orgA.id, method: "POST", body: { email: revokedFor.email, role: "MEMBER" } });
    assert.equal(invite.status, 201);
    const revokeWrongTenant = await request(`/api/organizations/${orgA.id}/invitations/${invite.body.data.id}`, { user: ownerB, organizationId: orgB.id, method: "DELETE" });
    assert.equal(revokeWrongTenant.status, 404);
    const revoked = await request(`/api/organizations/${orgA.id}/invitations/${invite.body.data.id}`, { user: ownerA, organizationId: orgA.id, method: "DELETE" });
    assert.equal(revoked.status, 200);
    assert.equal((await prisma.organizationInvitation.findUnique({ where: { id: invite.body.data.id } })).status, "REVOKED");
    assert.equal((await request("/api/organizations/invitations/accept", { user: revokedFor, organizationId: orgA.id, method: "POST", body: { token: invite.body.data.invitationToken } })).status, 409);

    const staffMembership = await prisma.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: orgA.id, userId: staffA.id } } });
    assert.equal((await request(`/api/organizations/${orgA.id}/members/${staffMembership.id}`, { user: staffA, organizationId: orgA.id, method: "PATCH", body: { role: "ADMIN" } })).status, 403);
    assert.equal((await request(`/api/organizations/${orgA.id}/members/${staffMembership.id}`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { role: "OWNER" } })).status, 400);
    assert.equal((await request(`/api/organizations/${orgA.id}/members/${staffMembership.id}`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { role: "COORDINATOR" } })).status, 200);
    const ownerMembership = await prisma.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: orgA.id, userId: ownerA.id } } });
    assert.equal((await request(`/api/organizations/${orgA.id}/members/${ownerMembership.id}`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { role: "ADMIN" } })).status, 409);
    assert.equal((await request(`/api/organizations/${orgA.id}/members/${ownerMembership.id}`, { user: ownerA, organizationId: orgA.id, method: "DELETE" })).status, 409);

    const crossMember = await request(`/api/organizations/${orgA.id}/members`, { user: ownerB, organizationId: orgB.id });
    assert.equal(crossMember.status, 404);
    const removed = await request(`/api/organizations/${orgA.id}/members/${staffMembership.id}`, { user: ownerA, organizationId: orgA.id, method: "DELETE" });
    assert.equal(removed.status, 200);
    assert.equal(await prisma.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: orgA.id, userId: staffA.id } } }), null);
    assert.equal((await request("/api/campaigns/mine", { user: staffA, organizationId: orgA.id })).status, 403);
  });

  await t.test("concurrent attempts cannot demote or remove the sole organization owner", async () => {
    const secondAdmin = await prisma.user.create({ data: { fullName: "Synthetic NGO A Admin", email: `ngo-a-admin-${nonce}@example.test`, passwordHash: "synthetic-test-only" } });
    const adminMembership = await prisma.organizationMember.create({ data: { organizationId: orgA.id, userId: secondAdmin.id, role: "ADMIN" } });
    const ownerMembership = await prisma.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: orgA.id, userId: ownerA.id } } });
    const attempts = await Promise.all([
      request(`/api/organizations/${orgA.id}/members/${ownerMembership.id}`, { user: secondAdmin, organizationId: orgA.id, method: "PATCH", body: { role: "COORDINATOR" } }),
      request(`/api/organizations/${orgA.id}/members/${ownerMembership.id}`, { user: secondAdmin, organizationId: orgA.id, method: "DELETE" }),
    ]);
    assert.deepEqual(attempts.map((response) => response.status), [409, 409]);
    assert.equal((await prisma.organizationMember.findUnique({ where: { id: ownerMembership.id } })).role, "OWNER");
    assert.equal(await prisma.organizationMember.count({ where: { organizationId: orgA.id, role: "OWNER" } }), 1);
    assert.ok(await prisma.organizationMember.findUnique({ where: { id: adminMembership.id } }));
  });

  await t.test("marketplace products are persisted and isolated by NGO across real HTTP requests", async () => {
    const category = await prisma.productCategory.findUnique({ where: { slug: "crafts" } });
    assert.ok(category, "global product category migration seed exists");
    const [productA, productB, inactiveB] = await Promise.all([
      prisma.product.create({ data: { organizationId: orgA.id, categoryId: category.id, name: `Synthetic public product A ${nonce}`, description: "Synthetic product for marketplace tenant integration testing.", price: "125.50", inventory: 3 } }),
      prisma.product.create({ data: { organizationId: orgB.id, categoryId: category.id, name: `Synthetic public product B ${nonce}`, description: "Synthetic product for marketplace tenant integration testing.", price: "240.00", inventory: 4 } }),
      prisma.product.create({ data: { organizationId: orgB.id, categoryId: category.id, name: `Synthetic inactive product B ${nonce}`, description: "Synthetic inactive product for marketplace tenant integration testing.", price: "10.00", inventory: 2, isActive: false } }),
    ]);
    const [publicAll, searched, filtered] = await Promise.all([
      request("/api/products?limit=48"),
      request(`/api/products?search=${encodeURIComponent(nonce)}&limit=48`),
      request("/api/products?category=crafts&limit=48"),
    ]);
    assert.equal(publicAll.status, 200); assert.equal(searched.status, 200); assert.equal(filtered.status, 200);
    assert.ok(searched.body.data.some((item) => item.id === productA.id)); assert.ok(searched.body.data.some((item) => item.id === productB.id));
    assert.ok(!publicAll.body.data.some((item) => item.id === inactiveB.id));
    assert.ok(filtered.body.data.some((item) => item.id === productA.id));
    assert.equal(searched.body.pagination.total, 2);
    const inactiveDetail = await request(`/api/products/${inactiveB.id}`);
    assert.equal(inactiveDetail.status, 404);

    const mineA = await request("/api/products/mine", { user: ownerA, organizationId: orgA.id });
    const mineB = await request("/api/products/mine", { user: ownerB, organizationId: orgB.id });
    assert.equal(mineA.status, 200); assert.deepEqual(mineA.body.data.map((item) => item.id), [productA.id]);
    assert.equal(mineB.status, 200); assert.equal(mineB.body.data.length, 2);
    const multiA = await request("/api/products/mine", { user: multi, organizationId: orgA.id });
    const multiB = await request("/api/products/mine", { user: multi, organizationId: orgB.id });
    assert.deepEqual(multiA.body.data.map((item) => item.id), [productA.id]);
    assert.equal(multiB.body.data.some((item) => item.id === productB.id), true);
    assert.equal((await request("/api/products/mine", { user: ownerA })).status, 400);
    assert.equal((await request("/api/products/mine", { user: ownerA, organizationId: "invalid-organization-id" })).status, 400);

    const beforeB = await prisma.product.findUnique({ where: { id: productB.id } });
    const crossEdit = await request(`/api/products/${productB.id}`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { inventory: 0, price: "1.00" } });
    const crossDeactivate = await request(`/api/products/${productB.id}`, { user: ownerA, organizationId: orgA.id, method: "DELETE" });
    assert.equal(crossEdit.status, 404); assert.equal(crossDeactivate.status, 404);
    const afterB = await prisma.product.findUnique({ where: { id: productB.id } });
    assert.equal(afterB.inventory, beforeB.inventory); assert.equal(afterB.price.toFixed(2), beforeB.price.toFixed(2)); assert.equal(afterB.isActive, true);

    const memberCreate = await request("/api/products", { user: staffA, organizationId: orgA.id, method: "POST", body: { name: "Unauthorized staff product", description: "This synthetic product should not be accepted by an ordinary member.", categoryId: category.id, price: "5.00", inventory: 1 } });
    assert.equal(memberCreate.status, 403);
    const wrongOrganization = await request("/api/products/mine", { user: ownerA, organizationId: orgB.id });
    assert.equal(wrongOrganization.status, 403);
    const adminClaim = await request("/api/products", { user: claimOnlyAdmin, role: "ADMIN", organizationId: orgA.id, method: "POST", body: { name: "Unauthorized platform claim product", description: "This synthetic product should not be accepted without organization membership.", categoryId: category.id, price: "5.00", inventory: 1 } });
    assert.equal(adminClaim.status, 403);

    const cartA = await request("/api/marketplace/cart/items", { user: staffA, method: "POST", body: { productId: productA.id, quantity: 1 } });
    const cartB = await request("/api/marketplace/cart/items", { user: staffA, method: "POST", body: { productId: productB.id, quantity: 2 } });
    assert.equal(cartA.status, 201, JSON.stringify(cartA.body)); assert.equal(cartB.status, 201, JSON.stringify(cartB.body));
    assert.equal(cartB.body.data.items.length, 2, "one persistent cart may contain goods from multiple NGOs");
    assert.equal((await request("/api/marketplace/cart", { user: ownerA })).body.data.itemCount, 0, "a cart is private to its authenticated owner");
    const changedPrice = await request(`/api/products/${productA.id}`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { price: "126.75" } });
    assert.equal(changedPrice.status, 200);
    assert.equal((await request("/api/marketplace/cart", { user: staffA })).body.data.estimatedTotal, "606.75");
    const idempotencyKey = crypto.randomUUID();
    const checkout = await request("/api/marketplace/checkout", { user: staffA, method: "POST", body: {}, headers: { "Idempotency-Key": idempotencyKey } });
    assert.equal(checkout.status, 201); assert.equal(checkout.body.data.paymentStatus, "PENDING");
    assert.equal(checkout.body.data.sellerOrders.length, 2);
    assert.equal(checkout.body.data.sellerOrders.find((row) => row.organizationId === orgA.id).items[0].unitPrice, "126.75", "checkout must use the current database price");
    const checkoutReplay = await request("/api/marketplace/checkout", { user: staffA, method: "POST", body: {}, headers: { "Idempotency-Key": idempotencyKey } });
    assert.equal(checkoutReplay.status, 200); assert.equal(checkoutReplay.body.data.id, checkout.body.data.id);
    assert.equal(await prisma.marketplaceOrder.count({ where: { userId: staffA.id } }), 1);
    const ownHistory = await request("/api/marketplace/orders", { user: staffA });
    assert.equal(ownHistory.status, 200); assert.equal(ownHistory.body.data.length, 1);
    assert.equal((await request(`/api/marketplace/orders/${checkout.body.data.id}`, { user: ownerA })).status, 404);
    assert.equal((await request("/api/marketplace/seller-orders", { user: staffA, organizationId: orgA.id })).status, 403);
    const sellerA = await request("/api/marketplace/seller-orders", { user: ownerA, organizationId: orgA.id });
    assert.equal(sellerA.status, 200); assert.equal(sellerA.body.data.length, 1);
    assert.equal(sellerA.body.data[0].items.length, 1); assert.equal(sellerA.body.data[0].order.user.email, undefined);
    const sellerB = await request("/api/marketplace/seller-orders", { user: ownerB, organizationId: orgB.id });
    assert.equal(sellerB.status, 200); assert.equal(sellerB.body.data.length, 1);
    assert.ok(!sellerA.body.data.some((row) => row.organizationId === orgB.id));
    assert.equal((await request(`/api/marketplace/seller-orders/${sellerB.body.data[0].id}/status`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { status: "CANCELLED" } })).status, 404);
    assert.equal((await request(`/api/marketplace/seller-orders/${sellerA.body.data[0].id}/status`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { status: "FULFILLED" } })).status, 409);
    const reservedA = await prisma.product.findUnique({ where: { id: productA.id } });
    assert.equal(reservedA.reservedInventory, 1);
    const cancelled = await request(`/api/marketplace/orders/${checkout.body.data.id}/cancel`, { user: staffA, method: "POST" });
    assert.equal(cancelled.status, 200);
    assert.equal((await prisma.product.findUnique({ where: { id: productA.id } })).reservedInventory, 0);
    assert.equal((await request(`/api/marketplace/orders/${checkout.body.data.id}/cancel`, { user: staffA, method: "POST" })).status, 409);

    const deactivateCandidate = await prisma.product.create({ data: { organizationId: orgA.id, categoryId: category.id, name: `Synthetic deactivated before checkout ${nonce}`, description: "Synthetic product deactivated between cart and checkout.", price: "2.00", inventory: 2 } });
    await request("/api/marketplace/cart/items", { user: rejectInvitee, method: "POST", body: { productId: deactivateCandidate.id, quantity: 1 } });
    await request(`/api/products/${deactivateCandidate.id}`, { user: ownerA, organizationId: orgA.id, method: "DELETE" });
    const deactivatedCheckout = await request("/api/marketplace/checkout", { user: rejectInvitee, method: "POST", body: {}, headers: { "Idempotency-Key": crypto.randomUUID() } });
    assert.equal(deactivatedCheckout.status, 409);
    assert.equal((await prisma.product.findUnique({ where: { id: deactivateCandidate.id } })).reservedInventory, 0);
    assert.equal((await request("/api/marketplace/cart", { user: rejectInvitee })).body.data.itemCount, 1, "failed checkout keeps the cart for correction");

    const [availableCandidate, insufficientCandidate] = await Promise.all([
      prisma.product.create({ data: { organizationId: orgA.id, categoryId: category.id, name: `Synthetic rollback available ${nonce}`, description: "Synthetic item in all-or-nothing checkout.", price: "3.00", inventory: 2 } }),
      prisma.product.create({ data: { organizationId: orgA.id, categoryId: category.id, name: `Synthetic rollback insufficient ${nonce}`, description: "Synthetic item whose inventory becomes insufficient.", price: "4.00", inventory: 2 } }),
    ]);
    await request("/api/marketplace/cart/items", { user: rejectInvitee, method: "POST", body: { productId: availableCandidate.id, quantity: 1 } });
    await request("/api/marketplace/cart/items", { user: rejectInvitee, method: "POST", body: { productId: insufficientCandidate.id, quantity: 2 } });
    await prisma.product.update({ where: { id: insufficientCandidate.id }, data: { inventory: 0 } });
    const beforeRejectedOrders = await prisma.marketplaceOrder.count({ where: { userId: rejectInvitee.id } });
    const insufficientCheckout = await request("/api/marketplace/checkout", { user: rejectInvitee, method: "POST", body: {}, headers: { "Idempotency-Key": crypto.randomUUID() } });
    assert.equal(insufficientCheckout.status, 409);
    assert.equal(await prisma.marketplaceOrder.count({ where: { userId: rejectInvitee.id } }), beforeRejectedOrders);
    assert.equal((await prisma.product.findUnique({ where: { id: availableCandidate.id } })).reservedInventory, 0, "failed multi-item checkout leaves no partial reservations");
    assert.equal((await prisma.product.findUnique({ where: { id: insufficientCandidate.id } })).reservedInventory, 0);

    const lastUnit = await prisma.product.create({ data: { organizationId: orgA.id, categoryId: category.id, name: `Synthetic last unit ${nonce}`, description: "One synthetic unit for concurrent checkout verification.", price: "7.25", inventory: 1 } });
    for (const user of [ownerA, ownerB]) assert.equal((await request("/api/marketplace/cart/items", { user, method: "POST", body: { productId: lastUnit.id, quantity: 1 } })).status, 201);
    const attempts = await Promise.all([ownerA, ownerB].map((user) => request("/api/marketplace/checkout", { user, method: "POST", body: {}, headers: { "Idempotency-Key": crypto.randomUUID() } })));
    assert.deepEqual(attempts.map((response) => response.status).sort(), [201, 409]);
    assert.equal((await prisma.product.findUnique({ where: { id: lastUnit.id } })).reservedInventory, 1, "only one checkout may reserve the final unit");
    const winnerIndex = attempts.findIndex((response) => response.status === 201);
    const winnerUser = [ownerA, ownerB][winnerIndex]; const winnerOrder = attempts[winnerIndex].body.data;
    await prisma.marketplaceOrder.update({ where: { id: winnerOrder.id }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    const expiredHistory = await request("/api/marketplace/orders", { user: winnerUser });
    assert.equal(expiredHistory.status, 200);
    assert.equal((await prisma.marketplaceOrder.findUnique({ where: { id: winnerOrder.id } })).status, "EXPIRED");
    assert.equal((await prisma.product.findUnique({ where: { id: lastUnit.id } })).reservedInventory, 0, "expiry releases stock exactly once");
    await request("/api/marketplace/orders", { user: winnerUser });
    assert.equal((await prisma.product.findUnique({ where: { id: lastUnit.id } })).reservedInventory, 0, "repeated expiry processing is idempotent");

    const edited = await request(`/api/products/${productA.id}`, { user: ownerA, organizationId: orgA.id, method: "PATCH", body: { inventory: 0, price: "125.75", imagePath: "/images/marketplace/hand-bound-journal.jpg" } });
    assert.equal(edited.status, 200); assert.equal(edited.body.data.price, "125.75"); assert.equal(edited.body.data.inventory, 0);
    const historicalOrder = await request(`/api/marketplace/orders/${checkout.body.data.id}`, { user: staffA });
    assert.equal(historicalOrder.body.data.sellerOrders.find((row) => row.organizationId === orgA.id).items[0].unitPrice, "126.75");
    assert.equal((await request(`/api/products/${productA.id}`)).status, 200, "active zero-stock listing remains visible as sold out");
    const deactivated = await request(`/api/products/${productA.id}`, { user: ownerA, organizationId: orgA.id, method: "DELETE" });
    assert.equal(deactivated.status, 200);
    assert.equal((await prisma.product.findUnique({ where: { id: productA.id } })).isActive, false);
    assert.equal((await request(`/api/products/${productA.id}`)).status, 404);
  });

  await t.test("commission configuration is platform-admin-only, audited and snapshotted on new orders", async () => {
    const initial = await prisma.marketplaceCommissionConfig.findUnique({ where: { key: "MARKETPLACE" } });
    assert.equal(initial.ratePercent.toFixed(2), "10.00", "additive migration seeds the proposed initial rate");
    try {
      const [unauthenticated, ngoOwner, forgedAdminClaim, current] = await Promise.all([
        request("/api/admin/marketplace-commission"),
        request("/api/admin/marketplace-commission", { user: ownerA }),
        request("/api/admin/marketplace-commission", { user: claimOnlyAdmin, role: "ADMIN" }),
        request("/api/admin/marketplace-commission", { user: platformAdmin }),
      ]);
      assert.equal(unauthenticated.status, 401);
      assert.equal(ngoOwner.status, 403);
      assert.equal(forgedAdminClaim.status, 403, "JWT role claim alone cannot grant platform-admin access");
      assert.equal(current.status, 200); assert.equal(current.body.data.current.ratePercent, "10.00");
      for (const ratePercent of ["-1", "100.01", "1.234", "1e2", 10]) {
        const invalidRate = await request("/api/admin/marketplace-commission", { user: platformAdmin, method: "PATCH", body: { ratePercent, reason: "Synthetic invalid commission test" } });
        assert.equal(invalidRate.status, 400);
      }
      assert.equal((await prisma.marketplaceCommissionConfig.findUnique({ where: { key: "MARKETPLACE" } })).ratePercent.toFixed(2), "10.00", "invalid requests do not change persisted settings");

      const categoryId = await prisma.productCategory.findUnique({ where: { slug: "crafts" } }).then((row) => row.id);
      const firstProduct = await prisma.product.create({ data: { organizationId: orgA.id, categoryId, name: `Synthetic ₹1000 commission example ${nonce}`, description: "Synthetic exact commission calculation fixture.", price: "1000.00", inventory: 2 } });
      assert.equal((await request("/api/marketplace/cart/items", { user: invitee, method: "POST", body: { productId: firstProduct.id, quantity: 1 } })).status, 201);
      const firstCheckout = await request("/api/marketplace/checkout", { user: invitee, method: "POST", body: {}, headers: { "Idempotency-Key": crypto.randomUUID() } });
      assert.equal(firstCheckout.status, 201);
      assert.deepEqual({ rate: firstCheckout.body.data.commissionRatePercent, subtotal: firstCheckout.body.data.eligibleProductSubtotal, commission: firstCheckout.body.data.commissionAmount, net: firstCheckout.body.data.sellerNetProceeds }, { rate: "10.00", subtotal: "1000.00", commission: "100.00", net: "900.00" });

      const updated = await request("/api/admin/marketplace-commission", { user: platformAdmin, method: "PATCH", body: { ratePercent: "12.50", reason: "Synthetic phase 2.7 configuration test" } });
      assert.equal(updated.status, 200); assert.equal(updated.body.data.ratePercent, "12.50");
      const savedFirstOrder = await prisma.marketplaceOrder.findUnique({ where: { id: firstCheckout.body.data.id }, include: { sellerOrders: true } });
      assert.equal(savedFirstOrder.commissionRatePercent.toFixed(2), "10.00");
      assert.equal(savedFirstOrder.commissionAmount.toFixed(2), "100.00");
      assert.equal(savedFirstOrder.sellerOrders[0].netProceeds.toFixed(2), "900.00", "configuration updates do not alter historical order or seller snapshots");

      const secondProduct = await prisma.product.create({ data: { organizationId: orgB.id, categoryId, name: `Synthetic 12.5 commission example ${nonce}`, description: "Synthetic updated commission fixture.", price: "1000.00", inventory: 2 } });
      assert.equal((await request("/api/marketplace/cart/items", { user: expiredInvitee, method: "POST", body: { productId: secondProduct.id, quantity: 1 } })).status, 201);
      const secondCheckout = await request("/api/marketplace/checkout", { user: expiredInvitee, method: "POST", body: {}, headers: { "Idempotency-Key": crypto.randomUUID() } });
      assert.equal(secondCheckout.status, 201);
      assert.deepEqual({ rate: secondCheckout.body.data.commissionRatePercent, commission: secondCheckout.body.data.commissionAmount, net: secondCheckout.body.data.sellerNetProceeds }, { rate: "12.50", commission: "125.00", net: "875.00" });

      const audit = await prisma.adminAuditLog.findFirst({ where: { entityType: "MarketplaceCommissionConfig", entityId: "MARKETPLACE", actorUserId: platformAdmin.id, action: "MARKETPLACE_COMMISSION_CHANGED" }, orderBy: { createdAt: "desc" } });
      assert.ok(audit); assert.equal(audit.before.ratePercent, "10.00"); assert.equal(audit.after.ratePercent, "12.50"); assert.equal(audit.after.reason, "Synthetic phase 2.7 configuration test");
      const configHistory = await request("/api/admin/marketplace-commission", { user: platformAdmin });
      assert.ok(configHistory.body.data.history.some((entry) => entry.actorUserId === platformAdmin.id && entry.newRatePercent === "12.50"));
    } finally {
      const latest = await prisma.marketplaceCommissionConfig.findUnique({ where: { key: "MARKETPLACE" } });
      if (latest && latest.ratePercent.toFixed(2) !== "10.00") {
        const reset = await request("/api/admin/marketplace-commission", { user: platformAdmin, method: "PATCH", body: { ratePercent: "10.00", reason: "Restore isolated synthetic test configuration" } });
        assert.equal(reset.status, 200);
      }
    }
  });

  await t.test("provider-neutral payments verify signed events, isolate workflows and keep settlements pending", async () => {
    const paymentService = require("../src/services/paymentService");
    const { createWebhookAdapter } = require("../src/services/paymentProviders");
    const secret = `synthetic-webhook-secret-${nonce}`;
    const adapter = createWebhookAdapter("CASHFREE", secret);
    async function postWebhook(rawBody, timestamp, signature) {
      const response = await fetch(`${base}/api/payments/webhooks/cashfree`, { method: "POST", headers: { "Content-Type": "application/json", "x-webhook-timestamp": timestamp, "x-webhook-signature": signature }, body: rawBody });
      return { status: response.status, body: await response.json() };
    }
    async function postSignedCashfreeEvent(payload) {
      const rawBody = JSON.stringify(payload);
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = crypto.createHmac("sha256", secret).update(Buffer.concat([Buffer.from(timestamp), Buffer.from(rawBody)])).digest("base64");
      return postWebhook(rawBody, timestamp, signature);
    }
    async function sendPaymentEvent({ eventId, type = "PAYMENT_SUCCESS_WEBHOOK", orderId, paymentId, amount, status = "SUCCESS" }) {
      const rawBody = Buffer.from(JSON.stringify({ event_id: eventId, type, data: {
        payment: { order_id: orderId, cf_payment_id: paymentId, payment_status: status, payment_amount: Number(amount), payment_currency: "INR" },
      } }));
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = crypto.createHmac("sha256", secret).update(Buffer.concat([Buffer.from(timestamp), rawBody])).digest("base64");
      const headers = { "x-webhook-timestamp": timestamp, "x-webhook-signature": signature };
      return paymentService.processVerifiedWebhook({ provider: "CASHFREE", rawBody, headers, adapter, db: prisma });
    }

    const noSessionBefore = await prisma.paymentTransaction.count();
    const disabledSession = await request(`/api/payments/donations/${crypto.randomUUID()}/session`, { user: staffA, method: "POST", body: {} });
    assert.equal(disabledSession.status, 503); assert.equal(await prisma.paymentTransaction.count(), noSessionBefore, "disabled session attempts do not create payment records");

    const donationIntent = await request("/api/donations/intents", { user: staffA, method: "POST", body: { organizationId: orgA.id, amount: 17.35, anonymous: true } });
    assert.equal(donationIntent.status, 201); assert.equal(donationIntent.body.data.organizationId, orgA.id);
    assert.equal(donationIntent.body.data.status, "PENDING"); assert.equal(donationIntent.body.data.paymentStatus, "NOT_STARTED");
    assert.equal(donationIntent.body.data.taxReceiptEligible, false);
    const donationPayment = await prisma.paymentTransaction.create({ data: { workflow: "DONATION", donationId: donationIntent.body.data.id, idempotencyKey: crypto.randomUUID(), provider: "CASHFREE", providerOrderId: `synthetic-donation-order-${nonce}`, amount: "17.35", currency: "INR", status: "PENDING" } });
    process.env.PAYMENTS_ENABLED = "true";
    process.env.PAYMENT_WEBHOOK_SECRET_CASHFREE = secret;
    const eventId = `donation-success-${nonce}`;
    const eventPayload = { event_id: eventId, type: "PAYMENT_SUCCESS_WEBHOOK", data: { payment: { order_id: donationPayment.providerOrderId, cf_payment_id: `cashfree-payment-${nonce}`, payment_status: "SUCCESS", payment_amount: 17.35, payment_currency: "INR" } } };
    const eventRaw = JSON.stringify(eventPayload);
    const eventTimestamp = String(Math.floor(Date.now() / 1000));
    const eventSignature = crypto.createHmac("sha256", secret).update(Buffer.concat([Buffer.from(eventTimestamp), Buffer.from(eventRaw)])).digest("base64");
    assert.equal((await postWebhook(eventRaw, eventTimestamp, eventSignature)).status, 200, "real Express raw-body webhook route accepts valid Cashfree signature");
    assert.equal((await prisma.paymentTransaction.findUnique({ where: { id: donationPayment.id } })).status, "SUCCESSFUL");
    assert.equal((await prisma.donation.findUnique({ where: { id: donationIntent.body.data.id } })).status, "SUCCESSFUL");
    assert.equal((await postWebhook(eventRaw, eventTimestamp, eventSignature)).body.data.duplicate, true, "HTTP duplicate event is idempotent");
    const eventsBeforeBadSignature = await prisma.paymentWebhookEvent.count({ where: { provider: "CASHFREE" } });
    assert.equal((await postWebhook(eventRaw, eventTimestamp, "invalid")).status, 401, "HTTP webhook rejects invalid signatures");
    assert.equal(await prisma.paymentWebhookEvent.count({ where: { provider: "CASHFREE" } }), eventsBeforeBadSignature);
    process.env.PAYMENTS_ENABLED = "false";
    delete process.env.PAYMENT_WEBHOOK_SECRET_CASHFREE;
    const lateFailure = await sendPaymentEvent({ eventId: `donation-late-failure-${nonce}`, type: "PAYMENT_FAILED_WEBHOOK", orderId: donationPayment.providerOrderId, paymentId: `cashfree-payment-${nonce}`, amount: "17.35", status: "FAILED" });
    assert.equal(lateFailure.ignoredOutOfOrder, true);
    assert.equal((await prisma.paymentTransaction.findUnique({ where: { id: donationPayment.id } })).status, "SUCCESSFUL");

    const unpaidBefore = await prisma.marketplaceOrder.count({ where: { userId: multi.id } });
    const paymentCategoryId = await prisma.productCategory.findUnique({ where: { slug: "crafts" } }).then((x) => x.id);
    const [productForPayment, secondSellerProduct] = await Promise.all([
      prisma.product.create({ data: { organizationId: orgB.id, categoryId: paymentCategoryId, name: `Synthetic payment product ${nonce}`, description: "Synthetic provider-neutral marketplace payment test product.", price: "8.40", inventory: 2 } }),
      prisma.product.create({ data: { organizationId: orgA.id, categoryId: paymentCategoryId, name: `Synthetic second seller product ${nonce}`, description: "Synthetic second NGO seller payment test product.", price: "5.35", inventory: 2 } }),
    ]);
    assert.equal((await request("/api/marketplace/cart/items", { user: multi, method: "POST", body: { productId: productForPayment.id, quantity: 1 } })).status, 201);
    assert.equal((await request("/api/marketplace/cart/items", { user: multi, method: "POST", body: { productId: secondSellerProduct.id, quantity: 1 } })).status, 201);
    const orderResponse = await request("/api/marketplace/checkout", { user: multi, method: "POST", body: {}, headers: { "Idempotency-Key": crypto.randomUUID() } });
    assert.equal(orderResponse.status, 201); assert.equal(orderResponse.body.data.paymentStatus, "PENDING");
    const order = orderResponse.body.data;
    assert.deepEqual({ rate: order.commissionRatePercent, subtotal: order.eligibleProductSubtotal, commission: order.commissionAmount, net: order.sellerNetProceeds }, { rate: "10.00", subtotal: "13.75", commission: "1.38", net: "12.37" });
    const marketplacePayment = await prisma.paymentTransaction.create({ data: { workflow: "MARKETPLACE", marketplaceOrderId: order.id, idempotencyKey: crypto.randomUUID(), provider: "CASHFREE", providerOrderId: `synthetic-marketplace-order-${nonce}`, amount: order.totalAmount, currency: order.currency, status: "PENDING" } });
    const marketplaceSuccess = await sendPaymentEvent({ eventId: `marketplace-success-${nonce}`, orderId: marketplacePayment.providerOrderId, paymentId: `cashfree-marketplace-payment-${nonce}`, amount: order.totalAmount });
    assert.equal(marketplaceSuccess.paymentStatus, "SUCCESSFUL");
    assert.equal((await prisma.marketplaceOrder.findUnique({ where: { id: order.id } })).status, "PAID");
    const sellerOrders = await prisma.sellerOrder.findMany({ where: { orderId: order.id }, orderBy: { organizationId: "asc" } });
    assert.equal(sellerOrders.length, 2, "one customer checkout produces separate seller orders for both NGOs");
    assert.deepEqual(new Set(sellerOrders.map((seller) => seller.organizationId)), new Set([orgA.id, orgB.id]));
    const sellerSnapshots = Object.fromEntries(sellerOrders.map((seller) => [seller.organizationId, [seller.sellerTotal.toFixed(2), seller.commissionRatePercent.toFixed(2), seller.commissionAmount.toFixed(2), seller.netProceeds.toFixed(2)]]));
    assert.deepEqual(sellerSnapshots, { [orgA.id]: ["5.35", "10.00", "0.54", "4.81"], [orgB.id]: ["8.40", "10.00", "0.84", "7.56"] });
    assert.ok(sellerOrders.every((seller) => seller.status === "PAID"));
    const settlements = await prisma.sellerSettlement.findMany({ where: { paymentTransactionId: marketplacePayment.id }, include: { sellerOrder: { select: { organizationId: true } } } });
    assert.equal(settlements.length, 2);
    assert.ok(settlements.every((row) => row.status === "NOT_STARTED"), "customer payment does not mark vendor settlement complete");
    assert.deepEqual(new Set(settlements.map((row) => row.sellerOrder.organizationId)), new Set([orgA.id, orgB.id]), "each settlement remains linked to its own NGO seller order");
    for (const seller of sellerOrders) {
      const settlement = settlements.find((row) => row.sellerOrderId === seller.id);
      assert.equal(settlement.amount.toFixed(2), seller.netProceeds.toFixed(2), "settlement snapshot is seller net before unknown provider fees");
    }
    const sellerAView = await request("/api/marketplace/seller-orders", { user: multi, organizationId: orgA.id });
    const sellerBView = await request("/api/marketplace/seller-orders", { user: multi, organizationId: orgB.id });
    assert.ok(sellerAView.body.data.some((row) => row.id === sellerOrders.find((seller) => seller.organizationId === orgA.id).id));
    assert.ok(!sellerAView.body.data.some((row) => row.id === sellerOrders.find((seller) => seller.organizationId === orgB.id).id));
    assert.ok(sellerBView.body.data.some((row) => row.id === sellerOrders.find((seller) => seller.organizationId === orgB.id).id));
    assert.ok(!sellerBView.body.data.some((row) => row.id === sellerOrders.find((seller) => seller.organizationId === orgA.id).id));
    assert.equal((await request(`/api/payments/${marketplacePayment.id}/refunds`, { user: ownerA, method: "POST", body: { amount: "1.00" } })).status, 403);
    assert.equal(await prisma.refundRecord.count({ where: { paymentTransactionId: marketplacePayment.id } }), 0);
    assert.equal(await prisma.marketplaceOrder.count({ where: { userId: multi.id } }), unpaidBefore + 1);

    const sellerAOrder = sellerOrders.find((seller) => seller.organizationId === orgA.id);
    const sellerBOrder = sellerOrders.find((seller) => seller.organizationId === orgB.id);
    const refundLedger = require("../src/services/refundLedger");
    const partialIntent = await refundLedger.createRefundIntent({ paymentTransactionId: marketplacePayment.id, idempotencyKey: crypto.randomUUID(), amount: "3.00", currency: order.currency, allocations: [{ sellerOrderId: sellerBOrder.id, eligibleRefundAmount: "3.00" }] });
    const partialRefund = partialIntent.refund;
    process.env.PAYMENTS_ENABLED = "true";
    process.env.PAYMENT_WEBHOOK_SECRET_CASHFREE = secret;
    const partialRefundResponse = await postSignedCashfreeEvent({ event_id: `marketplace-partial-refund-${nonce}`, type: "REFUND_STATUS_WEBHOOK", data: {
      payment: { order_id: marketplacePayment.providerOrderId, cf_payment_id: `cashfree-marketplace-payment-${nonce}`, payment_amount: Number(order.totalAmount), payment_currency: order.currency },
      refund: { order_id: marketplacePayment.providerOrderId, cf_payment_id: `cashfree-marketplace-payment-${nonce}`, cf_refund_id: `cashfree-partial-refund-${nonce}`, refund_amount: 3, refund_status: "SUCCESS" },
    } });
    assert.equal(partialRefundResponse.status, 200);
    assert.equal((await prisma.paymentTransaction.findUnique({ where: { id: marketplacePayment.id } })).status, "PARTIALLY_REFUNDED");
    assert.equal((await prisma.marketplaceOrder.findUnique({ where: { id: order.id } })).status, "PARTIALLY_REFUNDED");
    assert.equal((await prisma.sellerOrder.findUnique({ where: { id: sellerBOrder.id } })).status, "PARTIALLY_REFUNDED");
    assert.equal((await prisma.sellerOrder.findUnique({ where: { id: sellerAOrder.id } })).status, "PAID", "a refund allocated to NGO B does not change NGO A's seller-order status");
    assert.equal((await prisma.refundRecord.findUnique({ where: { id: partialRefund.id } })).status, "SUCCESSFUL");
    const partialReversal = await prisma.commissionRefundReversal.findUnique({ where: { allocationId: (await prisma.refundCommissionAllocation.findFirst({ where: { refundRecordId: partialRefund.id } })).id } });
    assert.equal(partialReversal.eligibleRefundAmount.toFixed(2), "3.00"); assert.equal(partialReversal.commissionAmount.toFixed(2), "0.30"); assert.equal(partialReversal.sellerNetProceedsAmount.toFixed(2), "2.70");
    assert.equal((await prisma.sellerSettlement.findUnique({ where: { sellerOrderId_paymentTransactionId: { sellerOrderId: sellerBOrder.id, paymentTransactionId: marketplacePayment.id } } })).amount.toFixed(2), "4.86");
    assert.equal((await prisma.sellerSettlement.findUnique({ where: { sellerOrderId_paymentTransactionId: { sellerOrderId: sellerAOrder.id, paymentTransactionId: marketplacePayment.id } } })).amount.toFixed(2), "4.81");

    const secondPartialIntent = await refundLedger.createRefundIntent({ paymentTransactionId: marketplacePayment.id, idempotencyKey: crypto.randomUUID(), amount: "4.00", currency: order.currency, allocations: [{ sellerOrderId: sellerBOrder.id, eligibleRefundAmount: "4.00" }] });
    const secondPartialResponse = await postSignedCashfreeEvent({ event_id: `marketplace-partial-refund-2-${nonce}`, type: "REFUND_STATUS_WEBHOOK", data: {
      payment: { order_id: marketplacePayment.providerOrderId, cf_payment_id: `cashfree-marketplace-payment-${nonce}`, payment_amount: Number(order.totalAmount), payment_currency: order.currency },
      refund: { order_id: marketplacePayment.providerOrderId, cf_payment_id: `cashfree-marketplace-payment-${nonce}`, cf_refund_id: `cashfree-partial-refund-2-${nonce}`, refund_amount: 4, refund_status: "SUCCESS" },
    } });
    assert.equal(secondPartialResponse.status, 200);
    assert.equal((await prisma.paymentTransaction.findUnique({ where: { id: marketplacePayment.id } })).status, "PARTIALLY_REFUNDED");
    assert.equal((await prisma.refundRecord.findUnique({ where: { id: secondPartialIntent.refund.id } })).status, "SUCCESSFUL");
    const secondAllocation = await prisma.refundCommissionAllocation.findFirst({ where: { refundRecordId: secondPartialIntent.refund.id } });
    assert.equal((await prisma.commissionRefundReversal.findUnique({ where: { allocationId: secondAllocation.id } })).commissionAmount.toFixed(2), "0.40");
    assert.equal((await prisma.sellerSettlement.findUnique({ where: { sellerOrderId_paymentTransactionId: { sellerOrderId: sellerBOrder.id, paymentTransactionId: marketplacePayment.id } } })).amount.toFixed(2), "1.26");

    const fullIntent = await refundLedger.createRefundIntent({ paymentTransactionId: marketplacePayment.id, idempotencyKey: crypto.randomUUID(), amount: "6.75", currency: order.currency, allocations: [
      { sellerOrderId: sellerBOrder.id, eligibleRefundAmount: "1.40" },
      { sellerOrderId: sellerAOrder.id, eligibleRefundAmount: "5.35" },
    ] });
    const fullRefund = fullIntent.refund;
    const refundsBeforeLimitCheck = await prisma.refundRecord.count({ where: { paymentTransactionId: marketplacePayment.id } });
    await assert.rejects(refundLedger.createRefundIntent({ paymentTransactionId: marketplacePayment.id, idempotencyKey: crypto.randomUUID(), amount: "0.01", currency: order.currency, allocations: [{ sellerOrderId: sellerAOrder.id, eligibleRefundAmount: "0.01" }] }), { code: "REFUND_LIMIT_EXCEEDED" });
    assert.equal(await prisma.refundRecord.count({ where: { paymentTransactionId: marketplacePayment.id } }), refundsBeforeLimitCheck, "over-limit refund intent creates no financial record");
    const finalRefundEvent = { event_id: `marketplace-refund-${nonce}`, type: "REFUND_STATUS_WEBHOOK", data: {
      payment: { order_id: marketplacePayment.providerOrderId, cf_payment_id: `cashfree-marketplace-payment-${nonce}`, payment_amount: Number(order.totalAmount), payment_currency: order.currency },
      refund: { order_id: marketplacePayment.providerOrderId, cf_payment_id: `cashfree-marketplace-payment-${nonce}`, cf_refund_id: `cashfree-refund-${nonce}`, refund_amount: 6.75, refund_status: "SUCCESS" },
    } };
    const refundResponse = await postSignedCashfreeEvent(finalRefundEvent);
    assert.equal(refundResponse.status, 200);
    assert.equal((await prisma.paymentTransaction.findUnique({ where: { id: marketplacePayment.id } })).status, "REFUNDED");
    assert.equal((await prisma.marketplaceOrder.findUnique({ where: { id: order.id } })).status, "REFUNDED");
    assert.ok((await prisma.sellerOrder.findMany({ where: { orderId: order.id } })).every((seller) => seller.status === "REFUNDED"));
    assert.equal((await prisma.refundRecord.findUnique({ where: { id: fullRefund.id } })).status, "SUCCESSFUL");
    assert.ok((await prisma.sellerSettlement.findMany({ where: { paymentTransactionId: marketplacePayment.id } })).every((row) => row.status === "NOT_STARTED"), "refund does not fabricate a completed vendor settlement");
    const reversals = await prisma.commissionRefundReversal.findMany({ where: { refundRecord: { paymentTransactionId: marketplacePayment.id } } });
    assert.equal(reversals.length, 4, "each seller allocation across multiple partial refunds has exactly one commission reversal");
    const sumMoney = (field) => commissionMath.centsText(reversals.reduce((sum, reversal) => sum + commissionMath.toCents(reversal[field]), 0n));
    assert.equal(sumMoney("eligibleRefundAmount"), "13.75");
    assert.equal(sumMoney("commissionAmount"), "1.38");
    assert.equal(sumMoney("sellerNetProceedsAmount"), "12.37");
    assert.ok((await prisma.sellerSettlement.findMany({ where: { paymentTransactionId: marketplacePayment.id } })).every((row) => row.amount.toFixed(2) === "0.00"), "unstarted seller settlement amounts reconcile to full refunds");
    const sellerAFinancials = (await request("/api/marketplace/seller-orders", { user: multi, organizationId: orgA.id })).body.data.find((row) => row.id === sellerAOrder.id);
    const sellerBFinancials = (await request("/api/marketplace/seller-orders", { user: multi, organizationId: orgB.id })).body.data.find((row) => row.id === sellerBOrder.id);
    assert.deepEqual({ gross: sellerAFinancials.grossEligibleProductSales, commission: sellerAFinancials.platformCommission, refunds: sellerAFinancials.eligibleRefunds, net: sellerAFinancials.netProceedsBeforeProviderCharges, providerFees: sellerAFinancials.providerFees, settlement: sellerAFinancials.settlementStatus }, { gross: "5.35", commission: "0.54", refunds: "5.35", net: "0.00", providerFees: null, settlement: "NOT_STARTED" });
    assert.deepEqual({ gross: sellerBFinancials.grossEligibleProductSales, commission: sellerBFinancials.platformCommission, refunds: sellerBFinancials.eligibleRefunds, net: sellerBFinancials.netProceedsBeforeProviderCharges, providerFees: sellerBFinancials.providerFees, settlement: sellerBFinancials.settlementStatus }, { gross: "8.40", commission: "0.84", refunds: "8.40", net: "0.00", providerFees: null, settlement: "NOT_STARTED" });
    const reversalCountBeforeDuplicate = await prisma.commissionRefundReversal.count({ where: { refundRecord: { paymentTransactionId: marketplacePayment.id } } });
    const duplicateRefundEvent = await postSignedCashfreeEvent(finalRefundEvent);
    assert.equal(duplicateRefundEvent.status, 200); assert.equal(duplicateRefundEvent.body.data.duplicate, true);
    assert.equal(await prisma.commissionRefundReversal.count({ where: { refundRecord: { paymentTransactionId: marketplacePayment.id } } }), reversalCountBeforeDuplicate, "duplicate refund webhooks never add a second commission reversal");

    const failedRefund = await prisma.refundRecord.create({ data: { paymentTransactionId: donationPayment.id, idempotencyKey: crypto.randomUUID(), amount: "2.00", currency: "INR", status: "PROCESSING" } });
    const refundFailure = await postSignedCashfreeEvent({ event_id: `donation-refund-failed-${nonce}`, type: "REFUND_STATUS_WEBHOOK", data: {
      payment: { order_id: donationPayment.providerOrderId, cf_payment_id: `cashfree-payment-${nonce}`, payment_amount: 17.35, payment_currency: "INR" },
      refund: { order_id: donationPayment.providerOrderId, cf_payment_id: `cashfree-payment-${nonce}`, cf_refund_id: `cashfree-failed-refund-${nonce}`, refund_amount: 2, refund_status: "FAILED" },
    } });
    assert.equal(refundFailure.status, 200);
    assert.equal((await prisma.refundRecord.findUnique({ where: { id: failedRefund.id } })).status, "FAILED");
    assert.equal((await prisma.paymentTransaction.findUnique({ where: { id: donationPayment.id } })).status, "SUCCESSFUL", "failed refund does not reverse the captured donation payment");
    process.env.PAYMENTS_ENABLED = "false";
    delete process.env.PAYMENT_WEBHOOK_SECRET_CASHFREE;

    const lateProduct = await prisma.product.create({ data: { organizationId: orgA.id, categoryId: await prisma.productCategory.findUnique({ where: { slug: "crafts" } }).then((x) => x.id), name: `Synthetic late payment product ${nonce}`, description: "Synthetic expired-reservation payment test.", price: "4.25", inventory: 1 } });
    assert.equal((await request("/api/marketplace/cart/items", { user: ownerA, method: "POST", body: { productId: lateProduct.id, quantity: 1 } })).status, 201);
    const lateCheckout = await request("/api/marketplace/checkout", { user: ownerA, method: "POST", body: {}, headers: { "Idempotency-Key": crypto.randomUUID() } });
    assert.equal(lateCheckout.status, 201);
    const expiredOrder = lateCheckout.body.data;
    await prisma.marketplaceOrder.update({ where: { id: expiredOrder.id }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    await require("../src/services/marketplaceOrders").releaseExpiredReservations();
    assert.equal((await prisma.marketplaceOrder.findUnique({ where: { id: expiredOrder.id } })).status, "EXPIRED");
    const latePayment = await prisma.paymentTransaction.create({ data: { workflow: "MARKETPLACE", marketplaceOrderId: expiredOrder.id, idempotencyKey: crypto.randomUUID(), provider: "CASHFREE", providerOrderId: `synthetic-late-order-${nonce}`, amount: expiredOrder.totalAmount, currency: expiredOrder.currency, status: "PENDING" } });
    const lateSuccess = await sendPaymentEvent({ eventId: `late-capture-${nonce}`, orderId: latePayment.providerOrderId, paymentId: `cashfree-late-${nonce}`, amount: expiredOrder.totalAmount });
    assert.equal(lateSuccess.paymentStatus, "SUCCESSFUL");
    assert.equal((await prisma.marketplaceOrder.findUnique({ where: { id: expiredOrder.id } })).status, "PAYMENT_REVIEW");
    assert.equal((await prisma.product.findUnique({ where: { id: lateProduct.id } })).reservedInventory, 0, "late verified payment does not silently restore expired stock");
    assert.equal((await prisma.refundRecord.findFirst({ where: { paymentTransactionId: latePayment.id } })).status, "REQUIRES_REVIEW");
  });

  process.stdout.write(`Integration target confirmed: ${testDatabase}; synthetic fixtures retained in isolated database.\n`);
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
});

const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const Module = require("node:module");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "test-only-sevana-tenant-secret";

const orgA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const orgB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const userA = "11111111-1111-4111-8111-111111111111";
const userB = "22222222-2222-4222-8222-222222222222";
const userBoth = "33333333-3333-4333-8333-333333333333";
const staffUser = "44444444-4444-4444-8444-444444444444";
const adminUser = "55555555-5555-4555-8555-555555555555";
const campaignAId = "aaaaaaaa-0000-4000-8000-000000000001";
const campaignBId = "bbbbbbbb-0000-4000-8000-000000000002";
const campAId = "aaaaaaaa-0000-4000-8000-000000000003";
const campBId = "bbbbbbbb-0000-4000-8000-000000000004";

let organizations;
let memberships;
let campaigns;
let camps;
let registrations;
let updatedCampaigns;
let updatedCamps;

const fakePrisma = {
  organizationMember: {
    findUnique: async ({ where }) => memberships.find((entry) => entry.organizationId === where.organizationId_userId.organizationId && entry.userId === where.organizationId_userId.userId) || null,
    findFirst: async ({ where }) => memberships.find((entry) => entry.userId === where.userId && entry.organizationId === where.organizationId && where.role.in.includes(entry.role)) || null,
  },
  organization: {
    findUnique: async ({ where }) => organizations.get(where.id) || null,
  },
  campaign: {
    findMany: async ({ where = {} }) => [...campaigns.values()].filter((row) => {
      if (where.organizationId && row.organizationId !== where.organizationId) return false;
      if (where.status === "ACTIVE" && row.status !== "ACTIVE") return false;
      if (where.status?.in && !where.status.in.includes(row.status)) return false;
      if (where.organization?.verificationStatus && organizations.get(row.organizationId)?.verificationStatus !== where.organization.verificationStatus) return false;
      return true;
    }).map((row) => ({ ...row, organization: organizations.get(row.organizationId) })),
    findUnique: async ({ where }) => {
      const row = campaigns.get(where.id);
      return row ? { ...row, organization: organizations.get(row.organizationId) } : null;
    },
    create: async ({ data }) => {
      const row = { id: `campaign-created-${campaigns.size}`, ...data };
      campaigns.set(row.id, row);
      return { ...row, organization: organizations.get(row.organizationId) };
    },
    update: async ({ where, data }) => {
      const row = campaigns.get(where.id);
      Object.assign(row, data);
      updatedCampaigns.push(row.id);
      return { ...row, organization: organizations.get(row.organizationId) };
    },
  },
  camp: {
    findMany: async ({ where = {} }) => [...camps.values()].filter((row) => {
      if (where.organizationId && row.organizationId !== where.organizationId) return false;
      if (where.status?.in && !where.status.in.includes(row.status)) return false;
      return true;
    }).map((row) => ({ ...row, organization: organizations.get(row.organizationId), registrations: [] })),
    findUnique: async ({ where }) => {
      const row = camps.get(where.id);
      return row ? { ...row, organization: organizations.get(row.organizationId), registrations: [] } : null;
    },
    create: async ({ data }) => {
      const row = { id: `camp-created-${camps.size}`, ...data };
      camps.set(row.id, row);
      return { ...row, organization: organizations.get(row.organizationId), registrations: [] };
    },
    update: async ({ where, data }) => {
      const row = camps.get(where.id);
      Object.assign(row, data);
      updatedCamps.push(row.id);
      return { ...row, organization: organizations.get(row.organizationId), registrations: [] };
    },
  },
  campRegistration: {
    findMany: async ({ where = {} }) => registrations.filter((row) => {
      if (where.campId && row.campId !== where.campId) return false;
      if (where.camp?.organizationId && camps.get(row.campId)?.organizationId !== where.camp.organizationId) return false;
      return true;
    }).map((row) => ({ ...row, camp: camps.get(row.campId) })),
  },
  donation: {
    groupBy: async () => [],
    aggregate: async () => ({ _sum: { amount: 0 } }),
    count: async () => 0,
  },
  user: {
    findUnique: async ({ where }) => where.id === adminUser
      ? { id: adminUser, platformRole: "ADMIN", isActive: true }
      : where.id === staffUser ? { id: staffUser, platformRole: "INDIVIDUAL", isActive: true } : null,
  },
};

const prismaPath = require.resolve("../src/config/prisma");
const mockModule = new Module(prismaPath, module);
mockModule.filename = prismaPath;
mockModule.loaded = true;
mockModule.exports = fakePrisma;
require.cache[prismaPath] = mockModule;

const { requireAuth, requirePlatformAdmin, requireOrganizationContext, ORGANIZATION_MEMBER_ROLES, ORGANIZATION_MANAGER_ROLES } = require("../src/middleware/auth.middleware");
const campaignController = require("../src/controllers/campaign.controller");
const campController = require("../src/controllers/camp.controller");
const organizationRoutes = require("../src/routes/organization.routes");
const campaignRoutes = require("../src/routes/campaign.routes");
const campRoutes = require("../src/routes/camp.routes");
const adminRoutes = require("../src/routes/admin.routes");

function responseDouble() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function callWithOrganization(handler, { userId, organizationId, body = {}, params = {}, mine = false, query = {} }) {
  const req = { user: { id: userId }, headers: { "x-organization-id": organizationId }, body, params, query, mine };
  const res = responseDouble();
  let authorized = false;
  await requireOrganizationContext(ORGANIZATION_MEMBER_ROLES)(req, res, () => { authorized = true; });
  if (authorized) await handler(req, res);
  return { req, res, authorized };
}

beforeEach(() => {
  organizations = new Map([
    [orgA, { id: orgA, name: "NGO A", verificationStatus: "PENDING" }],
    [orgB, { id: orgB, name: "NGO B", verificationStatus: "PENDING" }],
  ]);
  memberships = [
    { userId: userA, organizationId: orgA, role: "OWNER" },
    { userId: userB, organizationId: orgB, role: "OWNER" },
    { userId: userBoth, organizationId: orgA, role: "OWNER" },
    { userId: userBoth, organizationId: orgB, role: "ADMIN" },
    { userId: staffUser, organizationId: orgA, role: "MEMBER" },
  ];
  campaigns = new Map([
    [campaignAId, { id: campaignAId, organizationId: orgA, createdById: userA, title: "NGO A campaign", description: "A sufficiently detailed campaign description", category: "EDUCATION", status: "DRAFT", organization: organizations.get(orgA) }],
    [campaignBId, { id: campaignBId, organizationId: orgB, createdById: userB, title: "NGO B campaign", description: "A sufficiently detailed campaign description", category: "EDUCATION", status: "DRAFT", organization: organizations.get(orgB) }],
  ]);
  camps = new Map([
    [campAId, { id: campAId, organizationId: orgA, createdById: userA, title: "NGO A camp", description: "A sufficiently detailed camp description", type: "MEDICAL", status: "DRAFT", startsAt: new Date("2030-01-01T09:00:00Z"), endsAt: new Date("2030-01-01T12:00:00Z") }],
    [campBId, { id: campBId, organizationId: orgB, createdById: userB, title: "NGO B camp", description: "A sufficiently detailed camp description", type: "MEDICAL", status: "DRAFT", startsAt: new Date("2030-01-01T09:00:00Z"), endsAt: new Date("2030-01-01T12:00:00Z") }],
  ]);
  registrations = [
    { id: "registration-a", campId: campAId, userId: userA, fullName: "Synthetic A" },
    { id: "registration-b", campId: campBId, userId: userB, fullName: "Synthetic B" },
  ];
  updatedCampaigns = [];
  updatedCamps = [];
});

test("NGO A and NGO B see only their own campaigns and camps", async () => {
  for (const [userId, organizationId, campaignTitle, campTitle] of [
    [userA, orgA, "NGO A campaign", "NGO A camp"],
    [userB, orgB, "NGO B campaign", "NGO B camp"],
  ]) {
    const campaignRead = await callWithOrganization(campaignController.listCampaigns, { userId, organizationId, mine: true });
    const campRead = await callWithOrganization(campController.listCamps, { userId, organizationId, mine: true });
    assert.equal(campaignRead.res.statusCode, 200);
    assert.deepEqual(campaignRead.res.body.data.map((row) => row.title), [campaignTitle]);
    assert.equal(campRead.res.statusCode, 200);
    assert.deepEqual(campRead.res.body.data.map((row) => row.title), [campTitle]);
  }
});

test("creation uses the selected organization and ignores organizationId in the request body", async () => {
  const campaign = await callWithOrganization(campaignController.createCampaign, {
    userId: userBoth, organizationId: orgB,
    body: { organizationId: orgA, title: "New NGO B campaign", description: "A sufficiently detailed campaign description", category: "EDUCATION" },
  });
  const camp = await callWithOrganization(campController.createCamp, {
    userId: userBoth, organizationId: orgA,
    body: { organizationId: orgB, title: "New NGO A camp", description: "A sufficiently detailed camp description", type: "MEDICAL", startsAt: "2030-01-01T09:00:00Z", endsAt: "2030-01-01T12:00:00Z" },
  });
  assert.equal(campaign.res.statusCode, 201);
  assert.equal(campaign.res.body.data.organizationId, orgB);
  assert.equal(camp.res.statusCode, 201);
  assert.equal(camp.res.body.data.organizationId, orgA);
});

test("a member of two NGOs switches context explicitly for reads and writes", async () => {
  const readA = await callWithOrganization(campaignController.listCampaigns, { userId: userBoth, organizationId: orgA, mine: true });
  const readB = await callWithOrganization(campaignController.listCampaigns, { userId: userBoth, organizationId: orgB, mine: true });
  const writeB = await callWithOrganization(campaignController.createCampaign, {
    userId: userBoth, organizationId: orgB,
    body: { title: "Created under NGO B", description: "A sufficiently detailed campaign description", category: "EDUCATION" },
  });
  assert.deepEqual(readA.res.body.data.map((row) => row.organizationId), [orgA]);
  assert.deepEqual(readB.res.body.data.map((row) => row.organizationId), [orgB]);
  assert.equal(writeB.res.body.data.organizationId, orgB);
});

test("NGO A cannot read or modify NGO B private campaigns, camps, or registrations", async () => {
  const privateCampaign = await callWithOrganization(campaignController.getCampaign, { userId: userA, organizationId: orgA, params: { id: campaignBId } });
  const privateCamp = await callWithOrganization(campController.getCamp, { userId: userA, organizationId: orgA, params: { id: campBId } });
  const registrations = await callWithOrganization(campController.listRegistrations, { userId: userA, organizationId: orgA, params: { id: campBId } });
  const campaignUpdate = await callWithOrganization(campaignController.updateCampaign, { userId: userA, organizationId: orgA, params: { id: campaignBId }, body: { title: "Attempted NGO A edit" } });
  const campUpdate = await callWithOrganization(campController.updateCamp, { userId: userA, organizationId: orgA, params: { id: campBId }, body: { title: "Attempted NGO A edit" } });
  assert.equal(privateCampaign.res.statusCode, 404);
  assert.equal(privateCamp.res.statusCode, 404);
  assert.equal(registrations.res.statusCode, 404);
  assert.equal(campaignUpdate.res.statusCode, 404);
  assert.equal(campUpdate.res.statusCode, 404);
  assert.deepEqual(updatedCampaigns, []);
  assert.deepEqual(updatedCamps, []);
});

test("ordinary NGO staff cannot use organization manager or platform admin permissions", async () => {
  const req = { user: { id: staffUser }, headers: { "x-organization-id": orgA } };
  const res = responseDouble();
  let managerPassed = false;
  await requireOrganizationContext(ORGANIZATION_MANAGER_ROLES)(req, res, () => { managerPassed = true; });
  assert.equal(managerPassed, false);
  assert.equal(res.statusCode, 403);

  const adminReq = { user: { id: staffUser, platformRole: "ADMIN" } };
  const adminRes = responseDouble();
  let adminPassed = false;
  await requirePlatformAdmin(adminReq, adminRes, () => { adminPassed = true; });
  assert.equal(adminPassed, false);
  assert.equal(adminRes.statusCode, 403);
});

test("platform admin authorization remains a separate database-backed gate", async () => {
  const signed = jwt.sign({ sub: adminUser, platformRole: "INDIVIDUAL" }, process.env.JWT_SECRET, { expiresIn: "5m" });
  const req = { headers: { authorization: `Bearer ${signed}` } };
  const res = responseDouble();
  let authenticated = false;
  let authorizedAdmin = false;
  requireAuth(req, res, () => { authenticated = true; });
  assert.equal(authenticated, true);
  await requirePlatformAdmin(req, res, () => { authorizedAdmin = true; });
  assert.equal(authorizedAdmin, true);
  assert.equal(req.user.platformRole, "ADMIN");
  assert.ok(adminRoutes.stack.some((layer) => !layer.route && layer.name === "requirePlatformAdmin"));
});

test("tenant-scoped routes require active context and organization-owned APIs expose no delete operation", () => {
  for (const [router, path] of [[campaignRoutes, "/mine"], [campaignRoutes, "/"], [campaignRoutes, "/:id"], [campRoutes, "/mine"], [campRoutes, "/"], [campRoutes, "/:id"], [campRoutes, "/registrations/manage"], [organizationRoutes, "/:id"], [organizationRoutes, "/:id/donations"]]) {
    const routes = router.stack.filter((layer) => layer.route?.path === path);
    assert.ok(routes.length, `missing route ${path}`);
    assert.ok(routes.some((route) => route.route.stack.some((layer) => layer.name === "organizationContext" || layer.name === "optionalOrganizationContext")), `${path} must validate organization context`);
  }
  assert.deepEqual(organizationRoutes.stack.filter((layer) => layer.route?.methods.delete).map((layer) => layer.route.path), ["/:id/invitations/:invitationId", "/:id/members/:memberId"]);
  assert.equal(campaignRoutes.stack.some((layer) => layer.route?.methods.delete), false);
  const campDeletes = campRoutes.stack.filter((layer) => layer.route?.methods.delete).map((layer) => layer.route.path);
  assert.deepEqual(campDeletes, ["/:id/registrations/mine"]);
});

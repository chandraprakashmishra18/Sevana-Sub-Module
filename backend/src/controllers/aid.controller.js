const prisma = require("../config/prisma");
const { submitAidRequestSchema, reviewAidRequestSchema, distributeAidSchema } = require("../validators/aid.validator");

function validate(schema, body, res) {
  const parsed = schema.safeParse(body);
  if (!parsed.success) { res.status(400).json({ success: false, message: "Validation failed.", errors: parsed.error.issues }); return null; }
  return parsed.data;
}

function writeAudit(tx, req, action, requestId, before, after) {
  return tx.adminAuditLog.create({ data: {
    actorUserId: req.user.id, actorLabel: "organization-member", action,
    entityType: "AidRequest", entityId: requestId,
    before: before ? { status: before.status } : undefined,
    after: after ? { status: after.status } : undefined,
  } });
}

async function submit(req, res) {
  const data = validate(submitAidRequestSchema, req.body, res); if (!data) return;
  try {
    const org = await prisma.organization.findUnique({ where: { id: data.organizationId }, select: { id: true, verificationStatus: true } });
    if (!org || org.verificationStatus !== "VERIFIED") return res.status(404).json({ success: false, message: "Organization not found." });
    const { organizationId, ...fields } = data;
    const request = await prisma.aidRequest.create({ data: { ...fields, organizationId, requesterId: req.user.id }, select: { id: true, organizationId: true, title: true, category: true, urgency: true, status: true, createdAt: true } });
    const managers = await prisma.organizationMember.findMany({ where: { organizationId, role: { in: ["OWNER", "ADMIN", "COORDINATOR"] } }, select: { userId: true } });
    if (managers.length) await prisma.notification.createMany({ data: managers.map(({ userId }) => ({ userId, title: "New aid request", message: "A new aid request is ready for review.", type: "aid_request", href: "/aid-requests" })) });
    return res.status(201).json({ success: true, data: request });
  } catch (error) { console.error("Submit aid request failed.", error?.code || "unknown"); return res.status(500).json({ success: false, message: "Unable to submit aid request." }); }
}

async function listMine(req, res) {
  try {
    const rows = await prisma.aidRequest.findMany({ where: { requesterId: req.user.id }, select: { id: true, organizationId: true, title: true, category: true, urgency: true, status: true, createdAt: true, updatedAt: true }, orderBy: { createdAt: "desc" } });
    return res.json({ success: true, data: rows });
  } catch (error) { console.error("List submitted aid requests failed.", error?.code || "unknown"); return res.status(500).json({ success: false, message: "Unable to retrieve aid requests." }); }
}

async function listOrganization(req, res) {
  try {
    const rows = await prisma.aidRequest.findMany({ where: { organizationId: req.organizationContext.id }, orderBy: { createdAt: "desc" } });
    return res.json({ success: true, data: rows });
  } catch (error) { console.error("List organization aid requests failed.", error?.code || "unknown"); return res.status(500).json({ success: false, message: "Unable to retrieve aid requests." }); }
}

async function review(req, res) {
  const data = validate(reviewAidRequestSchema, req.body, res); if (!data) return;
  try {
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.aidRequest.findFirst({ where: { id: req.params.id, organizationId: req.organizationContext.id } });
      if (!current) return { missing: true };
      const allowed = { SUBMITTED: ["UNDER_REVIEW", "APPROVED", "REJECTED"], UNDER_REVIEW: ["APPROVED", "REJECTED"], APPROVED: [], REJECTED: [] };
      if (!allowed[current.status]?.includes(data.status)) return { conflict: true };
      const updated = await tx.aidRequest.update({ where: { id: current.id }, data: { status: data.status, reviewNotes: data.reviewNotes ?? null }, select: { id: true, organizationId: true, title: true, status: true, reviewNotes: true, updatedAt: true, requesterId: true } });
      await writeAudit(tx, req, "AID_REQUEST_REVIEWED", current.id, current, updated);
      return { updated };
    });
    if (result.missing) return res.status(404).json({ success: false, message: "Aid request not found." });
    if (result.conflict) return res.status(409).json({ success: false, message: "Aid request status cannot be changed from its current state." });
    if (result.updated.requesterId) await prisma.notification.create({ data: { userId: result.updated.requesterId, title: "Aid request update", message: `Your aid request status is now ${result.updated.status.toLowerCase().replaceAll("_", " ")}.`, type: "aid_request", href: "/aid-requests/mine" } });
    const { requesterId, ...safe } = result.updated;
    return res.json({ success: true, data: safe });
  } catch (error) { console.error("Review aid request failed.", error?.code || "unknown"); return res.status(500).json({ success: false, message: "Unable to review aid request." }); }
}

async function distribute(req, res) {
  const data = validate(distributeAidSchema, req.body, res); if (!data) return;
  try {
    const result = await prisma.$transaction(async (tx) => {
      const request = await tx.aidRequest.findFirst({ where: { id: req.params.id, organizationId: req.organizationContext.id } });
      if (!request) return { missing: true };
      if (request.status !== "APPROVED") return { conflict: true };
      const distribution = await tx.aidDistribution.create({ data: { ...data, aidRequestId: request.id, organizationId: request.organizationId }, select: { id: true, aidRequestId: true, organizationId: true, amount: true, itemDescription: true, quantity: true, distributedAt: true } });
      const updated = await tx.aidRequest.update({ where: { id: request.id }, data: { status: "FULFILLED", fulfilledAt: new Date() }, select: { id: true, status: true } });
      await writeAudit(tx, req, "AID_DISTRIBUTION_RECORDED", request.id, request, updated);
      return { distribution, requesterId: request.requesterId };
    });
    if (result.missing) return res.status(404).json({ success: false, message: "Aid request not found." });
    if (result.conflict) return res.status(409).json({ success: false, message: "Only approved aid requests can be fulfilled." });
    if (result.requesterId) await prisma.notification.create({ data: { userId: result.requesterId, title: "Aid request fulfilled", message: "Your aid request has been fulfilled.", type: "aid_request", href: "/aid-requests/mine" } });
    return res.status(201).json({ success: true, data: result.distribution });
  } catch (error) { console.error("Record aid distribution failed.", error?.code || "unknown"); return res.status(500).json({ success: false, message: "Unable to record aid distribution." }); }
}

async function history(req, res) {
  try {
    const request = await prisma.aidRequest.findFirst({ where: { id: req.params.id, organizationId: req.organizationContext.id }, select: { id: true } });
    if (!request) return res.status(404).json({ success: false, message: "Aid request not found." });
    const rows = await prisma.aidDistribution.findMany({ where: { aidRequestId: request.id, organizationId: req.organizationContext.id }, orderBy: { distributedAt: "desc" } });
    return res.json({ success: true, data: rows });
  } catch (error) { console.error("List aid distributions failed.", error?.code || "unknown"); return res.status(500).json({ success: false, message: "Unable to retrieve aid distributions." }); }
}

module.exports = { submit, listMine, listOrganization, review, distribute, history };

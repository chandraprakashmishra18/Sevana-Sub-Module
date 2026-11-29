const crypto = require("node:crypto");
const { z } = require("zod");
const prisma = require("../config/prisma");
const { inviteOrganizationMemberSchema, invitationTokenSchema, updateOrganizationMemberSchema } = require("../validators/organizationMember.validator");

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CONTEXT_ERROR = { success: false, message: "Organization not found in the selected context." };
function parse(schema, value, res) {
  const result = schema.safeParse(value);
  if (!result.success) { res.status(400).json({ success: false, message: "Validation failed.", errors: result.error.issues }); return null; }
  return result.data;
}
function contextMatches(req, res, organizationId = req.params.id) {
  if (!z.string().uuid().safeParse(organizationId).success) { res.status(400).json({ success: false, message: "Invalid organization ID." }); return false; }
  if (!req.organizationContext?.id || req.organizationContext.id !== organizationId) { res.status(404).json(CONTEXT_ERROR); return false; }
  return true;
}
function audit(tx, req, action, entityType, entityId, before, after) {
  return tx.adminAuditLog.create({ data: {
    actorUserId: req.user.id, actorLabel: "ORGANIZATION_MEMBER", action, entityType, entityId,
    before: before || undefined, after: after || undefined,
  } });
}
function errorResponse(res, error, fallback) {
  if (error?.code === "P2002") return res.status(409).json({ success: false, message: "An active invitation or membership already exists." });
  if (error?.code === "P2034") return res.status(409).json({ success: false, message: "Membership changed concurrently. Please retry." });
  console.error(`${fallback}.`, error?.code || "unknown");
  return res.status(503).json({ success: false, message: fallback });
}

async function listMembers(req, res) {
  if (!contextMatches(req, res)) return;
  try {
    const members = await prisma.organizationMember.findMany({
      where: { organizationId: req.params.id }, orderBy: [{ role: "asc" }, { createdAt: "asc" }],
      select: { id: true, userId: true, role: true, createdAt: true, user: { select: { fullName: true, email: true, isActive: true } } },
    });
    return res.json({ success: true, data: members.map(({ user, ...membership }) => ({ ...membership, fullName: user.fullName, email: user.email, isActive: user.isActive })) });
  } catch (error) { return errorResponse(res, error, "Unable to retrieve organization members."); }
}

async function listInvitations(req, res) {
  if (!contextMatches(req, res)) return;
  try {
    const invitations = await prisma.organizationInvitation.findMany({
      where: { organizationId: req.params.id, status: "PENDING", expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: { id: true, email: true, role: true, status: true, expiresAt: true, createdAt: true, inviter: { select: { fullName: true } } },
    });
    return res.json({ success: true, data: invitations.map(({ inviter, ...invitation }) => ({ ...invitation, invitedBy: inviter.fullName })) });
  } catch (error) { return errorResponse(res, error, "Unable to retrieve organization invitations."); }
}

async function createInvitation(req, res) {
  if (!contextMatches(req, res)) return;
  const data = parse(inviteOrganizationMemberSchema, req.body, res); if (!data) return;
  try {
    const rawToken = crypto.randomBytes(32).toString("base64url");
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
    const result = await prisma.$transaction(async (tx) => {
      const [invitee, inviter] = await Promise.all([
        tx.user.findFirst({ where: { email: { equals: data.email, mode: "insensitive" }, isActive: true }, select: { id: true, email: true } }),
        tx.user.findUnique({ where: { id: req.user.id }, select: { email: true, isActive: true } }),
      ]);
      if (!invitee) return { missingUser: true };
      if (!inviter?.isActive) return { inactiveInviter: true };
      if (invitee.id === req.user.id) return { selfInvite: true };
      if (await tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: req.params.id, userId: invitee.id } }, select: { id: true } })) return { alreadyMember: true };

      const expired = await tx.organizationInvitation.findMany({
        where: { organizationId: req.params.id, email: data.email, status: "PENDING", expiresAt: { lte: new Date() } },
        select: { id: true, role: true },
      });
      if (expired.length) {
        await tx.organizationInvitation.updateMany({ where: { id: { in: expired.map((item) => item.id) }, status: "PENDING" }, data: { status: "REVOKED", revokedAt: new Date() } });
        for (const item of expired) await audit(tx, req, "ORGANIZATION_INVITATION_EXPIRED", "OrganizationInvitation", item.id, { status: "PENDING", role: item.role }, { status: "REVOKED" });
      }
      const duplicate = await tx.organizationInvitation.findFirst({ where: { organizationId: req.params.id, email: data.email, status: "PENDING", expiresAt: { gt: new Date() } }, select: { id: true } });
      if (duplicate) return { duplicate: true };
      const invitation = await tx.organizationInvitation.create({ data: {
        organizationId: req.params.id, email: data.email, role: data.role, inviterId: req.user.id, tokenHash, expiresAt,
      }, select: { id: true, organizationId: true, email: true, role: true, status: true, expiresAt: true, createdAt: true } });
      await audit(tx, req, "ORGANIZATION_INVITATION_CREATED", "OrganizationInvitation", invitation.id, null, { status: invitation.status, role: invitation.role });
      return { invitation };
    }, { isolationLevel: "Serializable" });
    if (result.missingUser) return res.status(404).json({ success: false, message: "An active registered account with that email was not found." });
    if (result.inactiveInviter) return res.status(401).json({ success: false, message: "User account is unavailable." });
    if (result.selfInvite) return res.status(400).json({ success: false, message: "You cannot invite your own account." });
    if (result.alreadyMember) return res.status(409).json({ success: false, message: "This user is already an organization member." });
    if (result.duplicate) return res.status(409).json({ success: false, message: "A pending invitation already exists for this email." });
    // This is the only response that contains the raw token. It is never persisted or logged.
    return res.status(201).json({ success: true, data: { ...result.invitation, invitationToken: rawToken } });
  } catch (error) { return errorResponse(res, error, "Unable to create organization invitation."); }
}

async function finishInvitation(req, res, status) {
  const data = parse(invitationTokenSchema, req.body, res); if (!data) return;
  const organizationId = req.headers["x-organization-id"];
  if (!z.string().uuid().safeParse(organizationId).success) return res.status(400).json({ success: false, message: "Select the invited organization before continuing." });
  try {
    const currentUser = await prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, email: true, isActive: true } });
    if (!currentUser?.isActive) return res.status(401).json({ success: false, message: "User account is unavailable." });
    const email = currentUser.email.trim().toLowerCase();
    const tokenHash = crypto.createHash("sha256").update(data.token).digest("hex");
    const result = await prisma.$transaction(async (tx) => {
      const invitation = await tx.organizationInvitation.findUnique({ where: { tokenHash } });
      if (!invitation || invitation.organizationId !== organizationId) return { missing: true };
      if (invitation.status !== "PENDING") return { used: true };
      const now = new Date();
      if (invitation.expiresAt <= now) {
        await tx.organizationInvitation.updateMany({ where: { id: invitation.id, status: "PENDING" }, data: { status: "REVOKED", revokedAt: now } });
        await audit(tx, req, "ORGANIZATION_INVITATION_EXPIRED", "OrganizationInvitation", invitation.id, { status: "PENDING", role: invitation.role }, { status: "REVOKED" });
        return { expired: true };
      }
      if (invitation.email !== email) return { wrongAccount: true };
      if (await tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId, userId: currentUser.id } }, select: { id: true } })) return { alreadyMember: true };
      const claimed = await tx.organizationInvitation.updateMany({ where: { id: invitation.id, status: "PENDING", expiresAt: { gt: now } }, data: {
        status, ...(status === "ACCEPTED" ? { acceptedUserId: currentUser.id, acceptedAt: now } : {}),
      } });
      if (!claimed.count) return { used: true };
      if (status === "ACCEPTED") await tx.organizationMember.create({ data: { organizationId, userId: currentUser.id, role: invitation.role } });
      await audit(tx, req, status === "ACCEPTED" ? "ORGANIZATION_INVITATION_ACCEPTED" : "ORGANIZATION_INVITATION_DECLINED", "OrganizationInvitation", invitation.id, { status: "PENDING", role: invitation.role }, { status });
      return { invitationId: invitation.id, role: invitation.role };
    }, { isolationLevel: "ReadCommitted" });
    if (result.missing) return res.status(404).json({ success: false, message: "Invitation not found for the selected organization." });
    if (result.expired) return res.status(410).json({ success: false, message: "This invitation has expired." });
    if (result.wrongAccount) return res.status(403).json({ success: false, message: "Sign in with the email address that received this invitation." });
    if (result.alreadyMember) return res.status(409).json({ success: false, message: "This account is already an organization member." });
    if (result.used) return res.status(409).json({ success: false, message: "This invitation is no longer available." });
    return res.json({ success: true, data: result });
  } catch (error) { return errorResponse(res, error, "Unable to update organization invitation."); }
}
async function acceptInvitation(req, res) { return finishInvitation(req, res, "ACCEPTED"); }
async function rejectInvitation(req, res) { return finishInvitation(req, res, "DECLINED"); }

async function revokeInvitation(req, res) {
  if (!contextMatches(req, res)) return;
  if (!z.string().uuid().safeParse(req.params.invitationId).success) return res.status(400).json({ success: false, message: "Invalid invitation ID." });
  try {
    const result = await prisma.$transaction(async (tx) => {
      const invitation = await tx.organizationInvitation.findFirst({ where: { id: req.params.invitationId, organizationId: req.params.id, status: "PENDING" }, select: { id: true, role: true } });
      if (!invitation) return null;
      await tx.organizationInvitation.update({ where: { id: invitation.id }, data: { status: "REVOKED", revokedAt: new Date() } });
      await audit(tx, req, "ORGANIZATION_INVITATION_REVOKED", "OrganizationInvitation", invitation.id, { status: "PENDING", role: invitation.role }, { status: "REVOKED" });
      return { id: invitation.id, status: "REVOKED" };
    }, { isolationLevel: "Serializable" });
    if (!result) return res.status(404).json({ success: false, message: "Pending invitation not found." });
    return res.json({ success: true, data: result });
  } catch (error) { return errorResponse(res, error, "Unable to revoke organization invitation."); }
}

async function updateMemberRole(req, res) {
  if (!contextMatches(req, res)) return;
  const data = parse(updateOrganizationMemberSchema, req.body, res); if (!data) return;
  if (!z.string().uuid().safeParse(req.params.memberId).success) return res.status(400).json({ success: false, message: "Invalid organization member ID." });
  try {
    const result = await prisma.$transaction(async (tx) => {
      const membership = await tx.organizationMember.findFirst({ where: { id: req.params.memberId, organizationId: req.params.id }, select: { id: true, userId: true, role: true } });
      if (!membership) return { missing: true };
      if (membership.userId === req.user.id) return { self: true };
      if (membership.role === "OWNER") return { owner: true };
      const updated = await tx.organizationMember.update({ where: { id: membership.id }, data: { role: data.role }, select: { id: true, userId: true, role: true, createdAt: true } });
      await audit(tx, req, "ORGANIZATION_MEMBER_ROLE_CHANGED", "OrganizationMember", membership.id, { role: membership.role }, { role: updated.role });
      return { updated };
    }, { isolationLevel: "Serializable" });
    if (result.missing) return res.status(404).json({ success: false, message: "Organization member not found." });
    if (result.self) return res.status(409).json({ success: false, message: "You cannot change your own organization role." });
    if (result.owner) return res.status(409).json({ success: false, message: "Owner roles require a separate ownership transfer workflow." });
    return res.json({ success: true, data: result.updated });
  } catch (error) { return errorResponse(res, error, "Unable to change organization role."); }
}

async function removeMember(req, res) {
  if (!contextMatches(req, res)) return;
  if (!z.string().uuid().safeParse(req.params.memberId).success) return res.status(400).json({ success: false, message: "Invalid organization member ID." });
  try {
    const result = await prisma.$transaction(async (tx) => {
      const membership = await tx.organizationMember.findFirst({ where: { id: req.params.memberId, organizationId: req.params.id }, select: { id: true, userId: true, role: true } });
      if (!membership) return { missing: true };
      if (membership.userId === req.user.id) return { self: true };
      if (membership.role === "OWNER") return { owner: true };
      const removed = await tx.organizationMember.deleteMany({ where: { id: membership.id, organizationId: req.params.id, role: { not: "OWNER" } } });
      if (!removed.count) return { missing: true };
      await audit(tx, req, "ORGANIZATION_MEMBER_REMOVED", "OrganizationMember", membership.id, { role: membership.role }, { status: "REMOVED" });
      return { id: membership.id, userId: membership.userId, status: "REMOVED" };
    }, { isolationLevel: "Serializable" });
    if (result.missing) return res.status(404).json({ success: false, message: "Organization member not found." });
    if (result.self) return res.status(409).json({ success: false, message: "You cannot remove your own organization membership." });
    if (result.owner) return res.status(409).json({ success: false, message: "Owner membership requires a separate ownership transfer workflow." });
    return res.json({ success: true, data: result });
  } catch (error) { return errorResponse(res, error, "Unable to remove organization member."); }
}

module.exports = { listMembers, listInvitations, createInvitation, acceptInvitation, rejectInvitation, revokeInvitation, updateMemberRole, removeMember };

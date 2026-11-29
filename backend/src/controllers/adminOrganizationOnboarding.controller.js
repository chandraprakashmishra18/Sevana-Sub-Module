const { z } = require("zod");
const prisma = require("../config/prisma");
const { adminOnboardingDecisionSchema, documentReviewSchema } = require("../validators/organizationOnboarding.validator");
const { createOrgNotification, documentSelect, organizationSelect } = require("./organizationOnboarding.controller");
const storage = require("../services/privateOrganizationDocumentStorage");
const scanner = require("../services/organizationDocumentScanner");

const listSchema = z.object({
  status: z.enum(["NOT_SUBMITTED", "DRAFT", "SUBMITTED", "UNDER_REVIEW", "ACTION_REQUIRED", "APPROVED", "REJECTED", "SUSPENDED"]).optional(),
  search: z.string().trim().max(100).optional(),
  submittedAfter: z.coerce.date().optional(),
  submittedBefore: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
}).strict();

function invalid(res, result) { return res.status(400).json({ success: false, message: "Validation failed.", errors: result.error.issues }); }
function validId(id) { return z.string().uuid().safeParse(id).success; }

async function list(req, res) {
  const parsed = listSchema.safeParse(req.query);
  if (!parsed.success) return invalid(res, parsed);
  const { status, search, submittedAfter, submittedBefore, limit, offset } = parsed.data;
  try {
    const rows = await prisma.organization.findMany({
      where: {
        ...(status ? { onboardingStatus: status } : {}),
        ...(search ? { OR: [ { name: { contains: search, mode: "insensitive" } }, { legalOrganizationName: { contains: search, mode: "insensitive" } }, { registrationReference: { contains: search, mode: "insensitive" } } ] } : {}),
        ...((submittedAfter || submittedBefore) ? { onboardingSubmittedAt: { ...(submittedAfter ? { gte: submittedAfter } : {}), ...(submittedBefore ? { lte: submittedBefore } : {}) } } : {}),
      },
      select: { ...organizationSelect, createdAt: true },
      orderBy: [{ onboardingSubmittedAt: "desc" }, { createdAt: "desc" }], take: limit, skip: offset,
    });
    return res.json({ success: true, data: rows });
  } catch (error) { console.error("Admin onboarding list failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to retrieve organization applications." }); }
}

async function detail(req, res) {
  if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid organization ID." });
  try {
    const [organization, documents, history] = await Promise.all([
      prisma.organization.findUnique({ where: { id: req.params.id }, select: { ...organizationSelect, createdAt: true } }),
      prisma.organizationVerificationDocument.findMany({ where: { organizationId: req.params.id }, select: { ...documentSelect, uploader: { select: { fullName: true } }, reviewer: { select: { fullName: true } }, events: { select: { id: true, action: true, fromLifecycle: true, toLifecycle: true, scanStatus: true, reason: true, createdAt: true }, orderBy: { createdAt: "desc" } } }, orderBy: { uploadedAt: "desc" } }),
      prisma.organizationVerificationEvent.findMany({ where: { organizationId: req.params.id }, select: { id: true, action: true, fromStatus: true, toStatus: true, reason: true, createdAt: true, actor: { select: { fullName: true } } }, orderBy: { createdAt: "desc" } }),
    ]);
    if (!organization) return res.status(404).json({ success: false, message: "Organization not found." });
    return res.json({ success: true, data: { ...organization, documents, history } });
  } catch (error) { console.error("Admin onboarding detail failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to retrieve organization application." }); }
}

const transitions = {
  SUBMITTED: new Set(["UNDER_REVIEW", "ACTION_REQUIRED"]),
  UNDER_REVIEW: new Set(["ACTION_REQUIRED", "APPROVED", "REJECTED"]),
  APPROVED: new Set(["SUSPENDED"]),
};
const notificationByStatus = {
  UNDER_REVIEW: ["Application under review", "Your organization application is now under review."],
  ACTION_REQUIRED: ["Corrections requested", "Sevana requested additional information. Review the decision reason in your onboarding status."],
  APPROVED: ["Organization approved", "Your organization has been approved by Sevana."],
  REJECTED: ["Application rejected", "Your organization application was rejected. Review the reason in your onboarding status."],
  SUSPENDED: ["Organization suspended", "Your organization has been suspended. Review the decision reason in your onboarding status."],
};

async function decide(req, res, legacyDecisionBody) {
  if (!validId(req.params.id)) return res.status(400).json({ success: false, message: "Invalid organization ID." });
  // Express supplies next() as the third handler argument; only a plain object
  // passed by the legacy controller is an override for req.body.
  const decisionBody = legacyDecisionBody && typeof legacyDecisionBody === "object" && !Array.isArray(legacyDecisionBody) ? legacyDecisionBody : req.body;
  const parsed = adminOnboardingDecisionSchema.safeParse(decisionBody);
  if (!parsed.success) return invalid(res, parsed);
  try {
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.organization.findUnique({ where: { id: req.params.id }, select: { id: true, name: true, onboardingStatus: true, verificationStatus: true, verifiedAt: true } });
      if (!current) return { missing: true };
      if (await tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: current.id, userId: req.user.id } }, select: { id: true } })) return { selfReview: true };
      if (!transitions[current.onboardingStatus]?.has(parsed.data.status)) return { invalidTransition: true, currentStatus: current.onboardingStatus };
      const now = new Date();
      const verificationStatus = parsed.data.status === "APPROVED" ? "VERIFIED" : parsed.data.status === "REJECTED" ? "REJECTED" : parsed.data.status === "SUSPENDED" ? "SUSPENDED" : "PENDING";
      const verifiedAt = verificationStatus === "VERIFIED" ? now : null;
      const changed = await tx.organization.updateMany({ where: { id: current.id, onboardingStatus: current.onboardingStatus }, data: { onboardingStatus: parsed.data.status, verificationStatus, verifiedAt } });
      if (!changed.count) return { concurrent: true };
      const updated = await tx.organization.findUnique({ where: { id: current.id }, select: { id: true, name: true, onboardingStatus: true, verificationStatus: true, verifiedAt: true, updatedAt: true } });
      await tx.organizationVerificationEvent.create({ data: { organizationId: current.id, actorUserId: req.user.id, action: `ADMIN_${parsed.data.status}`, fromStatus: current.onboardingStatus, toStatus: parsed.data.status, reason: parsed.data.reason } });
      await tx.adminAuditLog.create({ data: { actorUserId: req.user.id, actorLabel: "PLATFORM_ADMIN", action: "ORGANIZATION_ONBOARDING_DECIDED", entityType: "Organization", entityId: current.id, before: { onboardingStatus: current.onboardingStatus, verificationStatus: current.verificationStatus, verifiedAt: current.verifiedAt?.toISOString() || null }, after: { onboardingStatus: updated.onboardingStatus, verificationStatus: updated.verificationStatus, verifiedAt: updated.verifiedAt?.toISOString() || null, reason: parsed.data.reason } } });
      const [title, message] = notificationByStatus[parsed.data.status];
      await createOrgNotification(tx, current.id, title, message, "/organization/dashboard");
      return { updated };
    });
    if (result.missing) return res.status(404).json({ success: false, message: "Organization not found." });
    if (result.selfReview) return res.status(403).json({ success: false, message: "Platform administrators who belong to this organization cannot review it." });
    if (result.invalidTransition) return res.status(409).json({ success: false, message: `Invalid transition from ${result.currentStatus} to ${parsed.data.status}.` });
    if (result.concurrent) return res.status(409).json({ success: false, message: "Application changed concurrently; reload before deciding." });
    return res.json({ success: true, data: result.updated });
  } catch (error) { console.error("Admin onboarding decision failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to record organization decision." }); }
}

async function readDocument(req, res) {
  if (!validId(req.params.id) || !validId(req.params.documentId)) return res.status(400).json({ success: false, message: "Invalid document reference." });
  const adapter = storage.getPrivateOrganizationDocumentStorage();
  if (!adapter) return res.status(503).json({ success: false, code: "PRIVATE_DOCUMENT_STORAGE_UNAVAILABLE", message: "Private document storage is not configured." });
  try {
    const document = await prisma.organizationVerificationDocument.findFirst({ where: { id: req.params.documentId, organizationId: req.params.id }, select: { storageKey: true, detectedMimeType: true, lifecycleStatus: true, sha256: true, byteSize: true } });
    if (!document) return res.status(404).json({ success: false, message: "Document not found." });
    if (!["CLEAN", "APPROVED", "ACTION_REQUIRED"].includes(document.lifecycleStatus)) return res.status(404).json({ success: false, message: "Document is not available for review." });
    const bytes = await adapter.get(document.storageKey);
    if (bytes.length !== document.byteSize || require("node:crypto").createHash("sha256").update(bytes).digest("hex") !== document.sha256) return res.status(503).json({ success: false, message: "Document integrity verification failed." });
    res.set({ "Content-Type": document.detectedMimeType, "Content-Length": String(bytes.length), "Content-Disposition": "inline", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    return res.status(200).send(bytes);
  } catch (error) { console.error("Admin private document retrieval failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to retrieve private document." }); }
}

async function reviewDocument(req, res) {
  if (!validId(req.params.id) || !validId(req.params.documentId)) return res.status(400).json({ success: false, message: "Invalid document reference." });
  const parsed = documentReviewSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed);
  try {
    const result = await prisma.$transaction(async (tx) => {
      const document = await tx.organizationVerificationDocument.findFirst({ where: { id: req.params.documentId, organizationId: req.params.id }, select: { id: true, organizationId: true, documentType: true, reviewStatus: true, lifecycleStatus: true, scanStatus: true } });
      if (!document) return { missing: true };
      if (document.lifecycleStatus !== "CLEAN" || document.scanStatus !== "CLEAN") return { notReviewable: true };
      if (document.reviewStatus !== "PENDING") return { reviewed: true };
      const now = new Date();
      const lifecycleStatus = parsed.data.reviewStatus === "ACCEPTED" ? "APPROVED" : "ACTION_REQUIRED";
      const changed = await tx.organizationVerificationDocument.updateMany({ where: { id: document.id, organizationId: document.organizationId, reviewStatus: "PENDING", lifecycleStatus: "CLEAN", scanStatus: "CLEAN" }, data: { reviewStatus: parsed.data.reviewStatus, lifecycleStatus, reviewReason: parsed.data.reason || null, reviewerUserId: req.user.id, reviewedAt: now } });
      if (!changed.count) return { concurrent: true };
      const organization = await tx.organization.findUnique({ where: { id: document.organizationId }, select: { onboardingStatus: true } });
      await tx.organizationVerificationEvent.create({ data: { organizationId: document.organizationId, actorUserId: req.user.id, action: `DOCUMENT_${parsed.data.reviewStatus}`, fromStatus: organization.onboardingStatus, toStatus: organization.onboardingStatus, reason: parsed.data.reason || null } });
      await tx.adminAuditLog.create({ data: { actorUserId: req.user.id, actorLabel: "PLATFORM_ADMIN", action: "ORGANIZATION_DOCUMENT_REVIEWED", entityType: "OrganizationVerificationDocument", entityId: document.id, before: { reviewStatus: document.reviewStatus }, after: { reviewStatus: parsed.data.reviewStatus, reason: parsed.data.reason || null, organizationId: document.organizationId } } });
      await tx.organizationVerificationDocumentEvent.create({ data: { documentId: document.id, actorUserId: req.user.id, action: `DOCUMENT_${parsed.data.reviewStatus}`, fromLifecycle: "CLEAN", toLifecycle: lifecycleStatus, scanStatus: "CLEAN", reason: parsed.data.reason || null } });
      const accepted = parsed.data.reviewStatus === "ACCEPTED";
      await createOrgNotification(tx, document.organizationId, accepted ? "Document accepted" : "Document corrections requested", accepted ? "A submitted verification document was accepted." : `A verification document needs correction${parsed.data.reason ? `: ${parsed.data.reason}` : "."}`, "/organization/dashboard");
      return { success: true };
    });
    if (result.missing) return res.status(404).json({ success: false, message: "Document not found." });
    if (result.notReviewable) return res.status(409).json({ success: false, message: "Only a clean, successfully scanned document can be reviewed." });
    if (result.reviewed) return res.status(409).json({ success: false, message: "Document has already been reviewed." });
    if (result.concurrent) return res.status(409).json({ success: false, message: "Document changed concurrently; reload before reviewing." });
    return res.json({ success: true, data: { reviewStatus: parsed.data.reviewStatus } });
  } catch (error) { console.error("Admin document review failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to record document review." }); }
}

async function storageHealth(req, res) {
  try {
    const [usage, documentCount, quarantinedDocuments] = await Promise.all([
      prisma.organizationVerificationDocument.aggregate({ _sum: { byteSize: true } }),
      prisma.organizationVerificationDocument.count(),
      prisma.organizationVerificationDocument.count({ where: { lifecycleStatus: { in: ["QUARANTINED", "SCANNING"] } } }),
    ]);
    const adapter = storage.getPrivateOrganizationDocumentStorage();
    const [r2, clamav] = await Promise.all([
      adapter ? adapter.healthCheck() : Promise.resolve({ available: false, reason: "not_configured" }),
      scanner.getOrganizationDocumentScanner().healthCheck ? scanner.getOrganizationDocumentScanner().healthCheck().then((available) => ({ available: Boolean(available) })).catch(() => ({ available: false })) : Promise.resolve({ available: false }),
    ]);
    const trackedBytes = usage._sum.byteSize || 0;
    const budgetBytes = Number.parseInt(process.env.ORGANIZATION_DOCUMENT_STORAGE_MAX_BYTES || "", 10);
    return res.json({ success: true, data: {
      providerConfigured: storage.getStorageConfigurationStatus().configured,
      r2: { available: Boolean(r2.available), reason: r2.reason || null },
      malwareScanner: { configured: scanner.getScannerStatus().configured, available: Boolean(clamav.available) },
      trackedDocuments: documentCount, quarantinedDocuments, trackedBytes,
      budgetBytes: Number.isSafeInteger(budgetBytes) && budgetBytes > 0 ? budgetBytes : null,
      budgetUtilization: Number.isSafeInteger(budgetBytes) && budgetBytes > 0 ? trackedBytes / budgetBytes : null,
      usageAccuracy: "database_metadata_only; provider billing may include unreferenced objects or other buckets",
    } });
  } catch (error) { console.error("Organization document storage health failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to retrieve document storage health." }); }
}

module.exports = { list, detail, decide, readDocument, reviewDocument, storageHealth };

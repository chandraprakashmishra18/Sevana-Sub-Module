const { z } = require("zod");
const prisma = require("../config/prisma");
const { onboardingProfileSchema } = require("../validators/organizationOnboarding.validator");
const storage = require("../services/privateOrganizationDocumentStorage");
const documentScanner = require("../services/organizationDocumentScanner");

const organizationSelect = {
  id: true, name: true, type: true, description: true, email: true, phone: true, address: true, city: true, state: true,
  legalOrganizationName: true, legalForm: true, registrationReference: true, registrationAuthority: true,
  authorizedContactName: true, authorizedContactEmail: true, authorizedContactPhone: true,
  areasOfWork: true, operatingLocations: true, onboardingStatus: true, onboardingSubmittedAt: true,
  verificationStatus: true, verifiedAt: true,
};
const documentSelect = { id: true, documentType: true, detectedMimeType: true, byteSize: true, reviewStatus: true, lifecycleStatus: true, scanStatus: true, scanFailureCode: true, scannerName: true, scannerVersion: true, scanStartedAt: true, scannedAt: true, version: true, replacesDocumentId: true, reviewReason: true, uploadedAt: true, reviewedAt: true };
const validDocumentTypes = new Set(["REGISTRATION_PROOF", "SUPPORTING_DOCUMENT"]);

function validId(id) { return z.string().uuid().safeParse(id).success; }
function ownsSelectedContext(req, res) {
  if (!validId(req.params.id)) { res.status(400).json({ success: false, message: "Invalid organization ID." }); return false; }
  if (!req.organizationContext || req.organizationContext.id !== req.params.id) { res.status(404).json({ success: false, message: "Organization not found in the selected context." }); return false; }
  return true;
}
function validationError(res, result) { return res.status(400).json({ success: false, message: "Validation failed.", errors: result.error.issues }); }
async function createOrgNotification(tx, organizationId, title, message, href) {
  const admins = await tx.organizationMember.findMany({ where: { organizationId, role: { in: ["OWNER", "ADMIN"] }, user: { isActive: true } }, select: { userId: true } });
  if (admins.length) await tx.notification.createMany({ data: admins.map(({ userId }) => ({ organizationId, userId, title, message, href, type: "organization_verification" })) });
}

async function get(req, res) {
  if (!ownsSelectedContext(req, res)) return;
  try {
    const organization = await prisma.organization.findUnique({ where: { id: req.params.id }, select: organizationSelect });
    if (!organization) return res.status(404).json({ success: false, message: "Organization not found." });
    const [documents, history] = await Promise.all([
      prisma.organizationVerificationDocument.findMany({ where: { organizationId: organization.id }, select: documentSelect, orderBy: { uploadedAt: "desc" } }),
      prisma.organizationVerificationEvent.findMany({ where: { organizationId: organization.id }, select: { id: true, action: true, fromStatus: true, toStatus: true, reason: true, createdAt: true, actor: { select: { fullName: true } } }, orderBy: { createdAt: "desc" } }),
    ]);
    return res.json({ success: true, data: { ...organization, documents, history } });
  } catch (error) { console.error("Organization onboarding retrieval failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to retrieve onboarding information." }); }
}

async function updateProfile(req, res) {
  if (!ownsSelectedContext(req, res)) return;
  const parsed = onboardingProfileSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed);
  if (!Object.keys(parsed.data).length) return res.status(400).json({ success: false, message: "Provide at least one profile field." });
  try {
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.organization.findUnique({ where: { id: req.params.id }, select: { onboardingStatus: true } });
      if (!current) return { missing: true };
      if (!["NOT_SUBMITTED", "DRAFT", "ACTION_REQUIRED"].includes(current.onboardingStatus)) return { locked: true };
      const nextStatus = current.onboardingStatus === "NOT_SUBMITTED" ? "DRAFT" : current.onboardingStatus;
      const changed = await tx.organization.updateMany({ where: { id: req.params.id, onboardingStatus: current.onboardingStatus }, data: { ...parsed.data, onboardingStatus: nextStatus } });
      if (!changed.count) return { conflict: true };
      const updated = await tx.organization.findUnique({ where: { id: req.params.id }, select: organizationSelect });
      await tx.organizationVerificationEvent.create({ data: { organizationId: req.params.id, actorUserId: req.user.id, action: "PROFILE_UPDATED", fromStatus: current.onboardingStatus, toStatus: nextStatus } });
      return { updated };
    });
    if (result.missing) return res.status(404).json({ success: false, message: "Organization not found." });
    if (result.locked) return res.status(409).json({ success: false, message: "Profile is locked while the application is under review or has a final decision." });
    if (result.conflict) return res.status(409).json({ success: false, message: "Organization status changed concurrently; reload and retry." });
    return res.json({ success: true, data: result.updated });
  } catch (error) { console.error("Organization onboarding profile update failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to update organization profile." }); }
}

async function submit(req, res) {
  if (!ownsSelectedContext(req, res)) return;
  try {
    const adapter = storage.getPrivateOrganizationDocumentStorage();
    if (!adapter) return res.status(503).json({ success: false, code: "PRIVATE_DOCUMENT_STORAGE_UNAVAILABLE", message: "Application submission is unavailable until private document storage is configured." });
    const storageHealth = await adapter.healthCheck();
    if (!storageHealth?.available) return res.status(503).json({ success: false, code: "PRIVATE_DOCUMENT_STORAGE_UNAVAILABLE", message: "Private document storage is not currently available." });
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.organization.findUnique({ where: { id: req.params.id }, select: { ...organizationSelect, onboardingStatus: true } });
      if (!current) return { missing: true };
      if (!["DRAFT", "ACTION_REQUIRED"].includes(current.onboardingStatus)) return { conflict: true };
      const requiredComplete = current.name && current.email && current.phone && current.legalOrganizationName && current.legalForm && current.registrationReference && current.registrationAuthority && current.authorizedContactName && current.authorizedContactEmail && current.authorizedContactPhone && current.description && current.areasOfWork.length && current.operatingLocations.length;
      if (!requiredComplete) return { incomplete: true };
      const document = await tx.organizationVerificationDocument.findFirst({ where: { organizationId: current.id, documentType: "REGISTRATION_PROOF", lifecycleStatus: { in: ["CLEAN", "APPROVED"] }, scanStatus: "CLEAN" }, select: { id: true } });
      if (!document) return { noDocument: true };
      const now = new Date();
      const changed = await tx.organization.updateMany({ where: { id: current.id, onboardingStatus: current.onboardingStatus }, data: { onboardingStatus: "SUBMITTED", onboardingSubmittedAt: now, verificationStatus: "PENDING" } });
      if (!changed.count) return { conflict: true };
      await tx.organizationVerificationEvent.create({ data: { organizationId: current.id, actorUserId: req.user.id, action: "APPLICATION_SUBMITTED", fromStatus: current.onboardingStatus, toStatus: "SUBMITTED" } });
      await createOrgNotification(tx, current.id, "Application submitted", "Your organization verification application has been submitted for review.", "/organization/dashboard");
      return { submitted: true };
    });
    if (result.missing) return res.status(404).json({ success: false, message: "Organization not found." });
    if (result.incomplete) return res.status(422).json({ success: false, message: "Complete the legal name, registration, contact, mission, areas of work, operating locations and organization contact details before submission." });
    if (result.noDocument) return res.status(422).json({ success: false, message: "Upload a registration proof document and wait for a successful malware scan before submission." });
    if (result.conflict) return res.status(409).json({ success: false, message: "Only a draft or action-required application can be submitted." });
    return res.status(200).json({ success: true, data: { onboardingStatus: "SUBMITTED" } });
  } catch (error) { console.error("Organization application submission failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to submit organization application." }); }
}

async function uploadDocument(req, res) {
  if (!ownsSelectedContext(req, res)) return;
  const documentType = req.get("X-Document-Type");
  if (!validDocumentTypes.has(documentType)) return res.status(400).json({ success: false, message: "Unsupported document type." });
  const filenameError = storage.rejectUnsafeUploadFilename({ originalFilename: req.get("X-Original-Filename"), contentDisposition: req.get("Content-Disposition") });
  if (filenameError) return res.status(400).json({ success: false, message: filenameError });
  const inspection = storage.inspectDocument(req.body);
  if (inspection.error) return res.status(400).json({ success: false, message: inspection.error });
  const adapter = storage.getPrivateOrganizationDocumentStorage();
  if (!adapter) return res.status(503).json({ success: false, code: "PRIVATE_DOCUMENT_STORAGE_UNAVAILABLE", message: "Private document storage is not configured; the document was not stored." });
  try {
    const org = await prisma.organization.findUnique({ where: { id: req.params.id }, select: { onboardingStatus: true } });
    if (!org) return res.status(404).json({ success: false, message: "Organization not found." });
    if (!["NOT_SUBMITTED", "DRAFT", "ACTION_REQUIRED"].includes(org.onboardingStatus)) return res.status(409).json({ success: false, message: "Documents cannot be changed while an application is under review or finalized." });
    await adapter.put(inspection.storageKey, req.body, { contentType: inspection.mimeType, sha256: inspection.sha256, private: true });
    let document;
    try {
      document = await prisma.$transaction(async (tx) => {
        const previous = await tx.organizationVerificationDocument.findFirst({ where: { organizationId: req.params.id, documentType }, orderBy: { version: "desc" }, select: { id: true, version: true, lifecycleStatus: true } });
        await tx.organization.updateMany({ where: { id: req.params.id, onboardingStatus: "NOT_SUBMITTED" }, data: { onboardingStatus: "DRAFT" } });
        const row = await tx.organizationVerificationDocument.create({ data: { organizationId: req.params.id, uploaderUserId: req.user.id, documentType, storageKey: inspection.storageKey, detectedMimeType: inspection.mimeType, byteSize: inspection.byteSize, sha256: inspection.sha256, lifecycleStatus: "QUARANTINED", scanStatus: "PENDING", version: (previous?.version || 0) + 1, replacesDocumentId: previous?.id || null }, select: documentSelect });
        await tx.organizationVerificationDocumentEvent.create({ data: { documentId: row.id, actorUserId: req.user.id, action: "DOCUMENT_UPLOADED", toLifecycle: "QUARANTINED", scanStatus: "PENDING" } });
        await tx.organizationVerificationEvent.create({ data: { organizationId: req.params.id, actorUserId: req.user.id, action: "DOCUMENT_UPLOADED", toStatus: org.onboardingStatus === "NOT_SUBMITTED" ? "DRAFT" : org.onboardingStatus } });
        return row;
      });
    } catch (error) {
      if (typeof adapter.delete === "function") {
        await adapter.delete(inspection.storageKey, { purpose: "uncommitted-upload-rollback" }).catch((rollbackError) => {
          console.error("Uncommitted document rollback failed.", rollbackError?.code || rollbackError?.name || "unknown");
        });
      }
      throw error;
    }
    await prisma.organizationVerificationDocumentEvent.create({ data: { documentId: document.id, actorUserId: req.user.id, action: "SCAN_STARTED", fromLifecycle: "QUARANTINED", toLifecycle: "SCANNING", scanStatus: "SCANNING" } });
    await prisma.organizationVerificationDocument.update({ where: { id: document.id }, data: { lifecycleStatus: "SCANNING", scanStatus: "SCANNING", scanStartedAt: new Date() } });
    let scanResult;
    try { scanResult = await documentScanner.getOrganizationDocumentScanner().scan(req.body); }
    catch { scanResult = { status: "UNAVAILABLE", failureCode: "SCANNER_UNAVAILABLE", scannerName: "ClamAV" }; }
    const clean = scanResult?.status === "CLEAN";
    const infected = scanResult?.status === "INFECTED";
    const nextLifecycle = clean ? "CLEAN" : infected ? "REJECTED" : "QUARANTINED";
    const nextScanStatus = clean ? "CLEAN" : infected ? "INFECTED" : scanResult?.status === "FAILED" ? "FAILED" : "UNAVAILABLE";
    const scannedAt = new Date();
    const updated = await prisma.$transaction(async (tx) => {
      if (clean && document.replacesDocumentId) {
        const previous = await tx.organizationVerificationDocument.findUnique({ where: { id: document.replacesDocumentId }, select: { lifecycleStatus: true } });
        await tx.organizationVerificationDocument.update({ where: { id: document.replacesDocumentId }, data: { lifecycleStatus: "SUPERSEDED", reviewStatus: "SUPERSEDED" } });
        await tx.organizationVerificationDocumentEvent.create({ data: { documentId: document.replacesDocumentId, actorUserId: req.user.id, action: "DOCUMENT_SUPERSEDED", fromLifecycle: previous?.lifecycleStatus || null, toLifecycle: "SUPERSEDED" } });
      }
      const result = await tx.organizationVerificationDocument.update({ where: { id: document.id }, data: { lifecycleStatus: nextLifecycle, scanStatus: nextScanStatus, scanFailureCode: scanResult?.failureCode || null, scannerName: scanResult?.scannerName || "ClamAV", scannerVersion: scanResult?.scannerVersion || null, scannedAt }, select: documentSelect });
      await tx.organizationVerificationDocumentEvent.create({ data: { documentId: document.id, actorUserId: null, action: infected ? "MALWARE_DETECTED" : clean ? "SCAN_CLEAN" : "SCAN_UNAVAILABLE", fromLifecycle: "SCANNING", toLifecycle: nextLifecycle, scanStatus: nextScanStatus, reason: scanResult?.failureCode || null } });
      return result;
    });
    return res.status(clean ? 201 : 202).json({ success: true, data: updated, message: clean ? "Document uploaded and malware scan passed." : infected ? "The document was rejected by malware scanning." : "Document is quarantined until malware scanning is available." });
  } catch (error) { console.error("Organization document upload failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to store organization document securely." }); }
}

async function readDocument(req, res) {
  if (!ownsSelectedContext(req, res)) return;
  const adapter = storage.getPrivateOrganizationDocumentStorage();
  if (!adapter) return res.status(503).json({ success: false, code: "PRIVATE_DOCUMENT_STORAGE_UNAVAILABLE", message: "Private document storage is not configured." });
  try {
    const document = await prisma.organizationVerificationDocument.findFirst({ where: { id: req.params.documentId, organizationId: req.params.id }, select: { storageKey: true, detectedMimeType: true, lifecycleStatus: true, sha256: true, byteSize: true } });
    if (!document) return res.status(404).json({ success: false, message: "Document not found." });
    if (!["CLEAN", "APPROVED", "ACTION_REQUIRED"].includes(document.lifecycleStatus)) return res.status(404).json({ success: false, message: "Document is not available." });
    const bytes = await adapter.get(document.storageKey);
    if (bytes.length !== document.byteSize || require("node:crypto").createHash("sha256").update(bytes).digest("hex") !== document.sha256) return res.status(503).json({ success: false, message: "Document integrity verification failed." });
    res.set({ "Content-Type": document.detectedMimeType, "Content-Length": String(bytes.length), "Content-Disposition": "inline", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    return res.status(200).send(bytes);
  } catch (error) { console.error("Private organization document retrieval failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to retrieve private document." }); }
}

async function readiness(req, res) {
  if (!ownsSelectedContext(req, res)) return;
  try {
    const [org, ownerCount, docs, activeCampaigns] = await Promise.all([
      prisma.organization.findUnique({ where: { id: req.params.id }, select: organizationSelect }),
      prisma.organizationMember.count({ where: { organizationId: req.params.id, role: { in: ["OWNER", "ADMIN"] }, user: { isActive: true } } }),
      prisma.organizationVerificationDocument.findMany({ where: { organizationId: req.params.id }, select: { documentType: true, lifecycleStatus: true, scanStatus: true, reviewStatus: true } }),
      prisma.campaign.count({ where: { organizationId: req.params.id, status: "ACTIVE" } }),
    ]);
    if (!org) return res.status(404).json({ success: false, message: "Organization not found." });
    const hasRequiredDocument = docs.some((d) => d.documentType === "REGISTRATION_PROOF" && ["CLEAN", "APPROVED"].includes(d.lifecycleStatus) && d.scanStatus === "CLEAN");
    const profileComplete = Boolean(org.legalOrganizationName && org.legalForm && org.registrationReference && org.registrationAuthority && org.authorizedContactName && org.authorizedContactEmail && org.authorizedContactPhone && org.description && org.areasOfWork.length && org.operatingLocations.length && org.email && org.phone);
    const requirements = [
      { id: "profile", label: "Organization profile", status: profileComplete ? "READY" : "ACTION_REQUIRED", action: profileComplete ? null : "Complete legal, contact, mission and operating location details." },
      { id: "verification", label: "Sevana verification", status: org.onboardingStatus === "APPROVED" ? "READY" : "ACTION_REQUIRED", action: org.onboardingStatus === "APPROVED" ? null : `Current status: ${org.onboardingStatus}. Submit an application and await Sevana review.` },
      { id: "owner", label: "Active owner or administrator", status: ownerCount > 0 ? "READY" : "BLOCKED", action: ownerCount > 0 ? null : "Restore or assign an active organization owner or administrator." },
      { id: "documents", label: "Accepted registration proof", status: hasRequiredDocument ? "READY" : "ACTION_REQUIRED", action: hasRequiredDocument ? null : "Submit a registration proof document for review." },
      { id: "private_storage", label: "Private document storage", status: storage.getStorageConfigurationStatus().configured ? "CONFIGURED_UNVERIFIED" : "BLOCKED", action: storage.getStorageConfigurationStatus().configured ? "Verify bucket privacy, access controls and recovery before handling real documents." : "Configure private Cloudflare R2 storage before accepting documents." },
      { id: "malware_scanning", label: "Malware scanning", status: documentScanner.getScannerStatus().configured ? "CONFIGURED_UNVERIFIED" : "BLOCKED", action: documentScanner.getScannerStatus().configured ? "Verify ClamAV availability and signature updates." : "Configure a reachable ClamAV daemon; documents remain quarantined until then." },
      { id: "campaigns", label: "Campaign readiness", status: activeCampaigns > 0 ? "READY" : "ACTION_REQUIRED", action: activeCampaigns > 0 ? null : "Prepare and complete a campaign; activation remains subject to platform review." },
      { id: "provider", label: "External payment provider approval", status: "PENDING", action: "Cashfree sandbox certification is incomplete; external provider approval is not verified." },
      { id: "payments", label: "Payment activation", status: "DISABLED", action: "Payments and settlements remain disabled until provider certification and an explicit controlled activation." },
    ];
    return res.json({ success: true, data: { organizationId: org.id, onboardingStatus: org.onboardingStatus, verificationStatus: org.verificationStatus, requirements, blockers: requirements.filter((r) => ["BLOCKED", "ACTION_REQUIRED", "PENDING", "DISABLED"].includes(r.status)) } });
  } catch (error) { console.error("Organization readiness retrieval failed.", error?.code || "unknown"); return res.status(503).json({ success: false, message: "Unable to calculate organization readiness." }); }
}

module.exports = { get, updateProfile, submit, uploadDocument, readDocument, readiness, createOrgNotification, documentSelect, organizationSelect };

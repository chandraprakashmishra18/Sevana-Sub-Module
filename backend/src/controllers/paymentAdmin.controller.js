const prisma = require("../config/prisma");
const { paymentReadinessSchema } = require("../validators/paymentReadiness.validator");

function page(query) {
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 50));
  const offset = Math.max(0, Number.parseInt(query.offset, 10) || 0);
  return { take: limit, skip: offset };
}
function failed(res, label) {
  console.error(`${label} failed.`, "DATABASE_OR_PROVIDER_UNAVAILABLE");
  return res.status(503).json({ success: false, message: "Unable to retrieve payment operations data." });
}

exports.status = (_req, res) => {
  const provider = String(process.env.PAYMENT_PROVIDER || "").toUpperCase() || null;
  const mode = process.env.PAYMENT_PROVIDER_MODE || "disabled";
  const isCashfreeSandbox = provider === "CASHFREE" && mode === "sandbox";
  const sandboxCredentialsConfigured = Boolean(process.env.CASHFREE_SANDBOX_CLIENT_ID && process.env.CASHFREE_SANDBOX_CLIENT_SECRET);
  const sandboxWebhookSecretConfigured = Boolean(process.env.CASHFREE_SANDBOX_WEBHOOK_SECRET);
  const productionRuntime = process.env.NODE_ENV === "production";
  return res.json({ success: true, data: {
    provider: provider || null,
    mode,
    paymentsEnabled: process.env.PAYMENTS_ENABLED === "true",
    integrationPath: isCashfreeSandbox && !productionRuntime ? "CASHFREE_SANDBOX_HTTP" : "NOT_CONNECTED",
    sandboxConnectionStatus: !isCashfreeSandbox ? "NOT_SELECTED" : productionRuntime ? "BLOCKED_IN_PRODUCTION" : !sandboxCredentialsConfigured ? "MISSING_CREDENTIALS" : "NOT_CHECKED",
    simulatorAvailability: "DETERMINISTIC_TESTS_ONLY",
    sandboxCredentialsConfigured,
    sandboxWebhookSecretConfigured,
    livePaymentsEnabled: process.env.PAYMENT_PROVIDER_MODE === "production" && process.env.PAYMENTS_ENABLED === "true",
  } });
};

exports.onboarding = async (req, res) => {
  try {
    const data = await prisma.organization.findMany({
      where: { type: "NGO" },
      select: { id: true, name: true, verificationStatus: true, paymentReadiness: { select: { organizationId: true, legalOrganizationName: true, legalForm: true, registrationReference: true, provider: true,
        providerAccountReference: true, providerVendorReference: true, onboardingStatus: true, kycStatus: true,
        bankVerificationStatus: true, settlementEligible: true, providerConfirmedAt: true, updatedAt: true,
        authorizedRepresentative: { select: { id: true, fullName: true } },
        registrationVaultReference: true, panVaultReference: true, bankAccountVaultReference: true } } },
      orderBy: { createdAt: "desc" }, ...page(req.query),
    });
    return res.json({ success: true, data: data.map((organization) => {
      const row = organization.paymentReadiness || {};
      return { organizationId: organization.id, organization: { name: organization.name, verificationStatus: organization.verificationStatus },
      ...row,
      onboardingStatus: row.onboardingStatus || "NOT_STARTED", kycStatus: row.kycStatus || "NOT_STARTED", bankVerificationStatus: row.bankVerificationStatus || "NOT_STARTED",
      hasRegistrationEvidence: Boolean(row.registrationVaultReference), hasPanEvidence: Boolean(row.panVaultReference), hasBankEvidence: Boolean(row.bankAccountVaultReference),
      registrationVaultReference: undefined, panVaultReference: undefined, bankAccountVaultReference: undefined,
    }; }) });
  } catch { return failed(res, "Payment onboarding read"); }
};

exports.updateOnboardingIntake = async (req, res) => {
  const parsed = paymentReadinessSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ success: false, message: "Payment readiness data is invalid." });
  try {
    const result = await prisma.$transaction(async (tx) => {
      const organization = await tx.organization.findUnique({ where: { id: req.params.organizationId }, select: { id: true, name: true, type: true } });
      if (!organization || organization.type !== "NGO") return null;
      if (parsed.data.authorizedRepresentativeUserId) {
        const representative = await tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: organization.id, userId: parsed.data.authorizedRepresentativeUserId } }, select: { user: { select: { isActive: true } } } });
        if (!representative?.user?.isActive) return { invalidRepresentative: true };
      }
      const before = await tx.organizationPaymentReadiness.findUnique({ where: { organizationId: organization.id }, select: { legalOrganizationName: true, legalForm: true, registrationReference: true, registrationVaultReference: true, panVaultReference: true, bankAccountVaultReference: true, authorizedRepresentativeUserId: true } });
      const updated = await tx.organizationPaymentReadiness.upsert({
        where: { organizationId: organization.id },
        create: { organizationId: organization.id, ...parsed.data },
        update: parsed.data,
        select: { organizationId: true, legalOrganizationName: true, legalForm: true, registrationReference: true, authorizedRepresentativeUserId: true,
          onboardingStatus: true, kycStatus: true, bankVerificationStatus: true, settlementEligible: true, providerConfirmedAt: true,
          registrationVaultReference: true, panVaultReference: true, bankAccountVaultReference: true, updatedAt: true },
      });
      await tx.adminAuditLog.create({ data: { actorUserId: req.user.id, actorLabel: "PLATFORM_ADMIN", action: "PAYMENT_READINESS_INTAKE_UPDATED", entityType: "OrganizationPaymentReadiness", entityId: organization.id,
        before: before ? { legalIdentityProvided: Boolean(before.legalOrganizationName && before.legalForm && before.registrationReference), evidenceReferences: { registration: Boolean(before.registrationVaultReference), pan: Boolean(before.panVaultReference), bank: Boolean(before.bankAccountVaultReference) }, authorizedRepresentativeAssigned: Boolean(before.authorizedRepresentativeUserId) } : null,
        after: { legalIdentityProvided: true, evidenceReferences: { registration: Boolean(updated.registrationVaultReference), pan: Boolean(updated.panVaultReference), bank: Boolean(updated.bankAccountVaultReference) }, authorizedRepresentativeAssigned: Boolean(updated.authorizedRepresentativeUserId), note: "Provider onboarding/KYC/settlement status not changed." } } });
      return updated;
    });
    if (!result) return res.status(404).json({ success: false, message: "NGO organization not found." });
    if (result.invalidRepresentative) return res.status(400).json({ success: false, message: "The authorized representative must be an active member of this organization." });
    return res.json({ success: true, data: { ...result, hasRegistrationEvidence: Boolean(result.registrationVaultReference), hasPanEvidence: Boolean(result.panVaultReference), hasBankEvidence: Boolean(result.bankAccountVaultReference), registrationVaultReference: undefined, panVaultReference: undefined, bankAccountVaultReference: undefined } });
  } catch { return failed(res, "Payment onboarding intake update"); }
};

exports.transactions = async (req, res) => {
  try {
    const data = await prisma.paymentTransaction.findMany({ select: { id: true, provider: true, providerOrderId: true, providerPaymentId: true,
      workflow: true, amount: true, currency: true, status: true, createdAt: true, updatedAt: true,
      donationId: true, marketplaceOrderId: true }, orderBy: { createdAt: "desc" }, ...page(req.query) });
    return res.json({ success: true, data: data.map((row) => ({ ...row, amount: row.amount.toFixed(2) })) });
  } catch { return failed(res, "Payment transaction list"); }
};

exports.events = async (req, res) => {
  try {
    const data = await prisma.paymentWebhookEvent.findMany({ select: { id: true, provider: true, providerEventId: true, eventType: true,
      payloadHash: true, signatureVerified: true, status: true, errorCode: true, paymentTransactionId: true, receivedAt: true, processedAt: true },
      orderBy: { receivedAt: "desc" }, ...page(req.query) });
    return res.json({ success: true, data });
  } catch { return failed(res, "Payment event list"); }
};

exports.refunds = async (req, res) => {
  try {
    const data = await prisma.refundRecord.findMany({ select: { id: true, paymentTransactionId: true, sellerOrderId: true, providerRefundId: true,
      amount: true, currency: true, status: true, reason: true, createdAt: true, updatedAt: true }, orderBy: { createdAt: "desc" }, ...page(req.query) });
    return res.json({ success: true, data: data.map((row) => ({ ...row, amount: row.amount.toFixed(2) })) });
  } catch { return failed(res, "Payment refund list"); }
};

exports.settlements = async (req, res) => {
  try {
    const data = await prisma.sellerSettlement.findMany({ select: { id: true, sellerOrderId: true, paymentTransactionId: true, provider: true,
      providerSettlementId: true, amount: true, currency: true, status: true, createdAt: true, updatedAt: true }, orderBy: { updatedAt: "desc" }, ...page(req.query) });
    return res.json({ success: true, data: data.map((row) => ({ ...row, amount: row.amount.toFixed(2) })) });
  } catch { return failed(res, "Seller settlement list"); }
};

exports.exceptions = async (req, res) => {
  try {
    const data = await prisma.paymentReconciliationRecord.findMany({ where: { status: { in: ["MISMATCH", "UNMATCHED"] } },
      select: { id: true, provider: true, externalReference: true, recordType: true, localReference: true, amount: true, currency: true,
        status: true, discrepancyCode: true, createdAt: true }, orderBy: { createdAt: "desc" }, ...page(req.query) });
    return res.json({ success: true, data: data.map((row) => ({ ...row, amount: row.amount?.toFixed(2) ?? null })) });
  } catch { return failed(res, "Payment reconciliation exception list"); }
};

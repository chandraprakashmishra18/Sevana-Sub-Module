const prisma = require("../config/prisma");
const { donationIntentSchema } = require("../validators/campaign.validator");
async function createIntent(req, res) {
  const parsed = donationIntentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ success: false, message: "Validation failed.", errors: parsed.error.issues });
  try {
    let organizationId = parsed.data.organizationId || null;
    if (parsed.data.campaignId) {
      const campaign = await prisma.campaign.findUnique({ where: { id: parsed.data.campaignId }, select: { id: true, status: true, organizationId: true, organization: { select: { verificationStatus: true } } } });
      if (!campaign || campaign.status !== "ACTIVE" || campaign.organization.verificationStatus !== "VERIFIED") return res.status(404).json({ success: false, message: "Campaign is not accepting donation intents." });
      if (organizationId && organizationId !== campaign.organizationId) return res.status(400).json({ success: false, message: "Donation recipient must be the campaign's verified organization." });
      organizationId = campaign.organizationId;
    }
    const organization = await prisma.organization.findFirst({ where: { id: organizationId, verificationStatus: "VERIFIED", type: "NGO" }, select: { id: true } });
    if (!organization) return res.status(404).json({ success: false, message: "Choose an eligible verified NGO as the donation recipient." });
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { fullName: true, email: true } });
    const donation = await prisma.donation.create({ data: { campaignId: parsed.data.campaignId || null, organizationId, donorUserId: req.user.id, donorName: parsed.data.anonymous ? null : user.fullName, donorEmail: parsed.data.anonymous ? null : user.email, type: "MONEY", amount: parsed.data.amount.toFixed(2), currency: "INR", isAnonymous: parsed.data.anonymous, status: "PENDING" }, select: { id: true, campaignId: true, organizationId: true, donorName: true, amount: true, currency: true, status: true, isAnonymous: true, createdAt: true } });
    return res.status(201).json({ success: true, message: "Donation intent recorded. Payment has not been processed; no tax eligibility is represented.", data: { ...donation, amount: donation.amount.toFixed(2), paymentStatus: "NOT_STARTED", taxReceiptEligible: false } });
  } catch (error) { console.error("Create donation intent error:", error); return res.status(500).json({ success: false, message: "Unable to record donation intent." }); }
}
async function myDonations(req, res) {
  try {
    const rows = await prisma.donation.findMany({ where: { donorUserId: req.user.id }, select: { id: true, campaignId: true, organizationId: true, donorName: true, amount: true, currency: true, status: true, isAnonymous: true, createdAt: true, transactions: { select: { status: true }, orderBy: { createdAt: "desc" }, take: 1 } }, orderBy: { createdAt: "desc" } });
    return res.json({ success: true, data: rows.map((row) => ({ ...row, amount: row.amount == null ? null : row.amount.toFixed(2), paymentStatus: row.transactions[0]?.status || "NOT_STARTED", transactions: undefined, taxReceiptEligible: false })) });
  } catch (error) { console.error("Donation history error:", error); return res.status(500).json({ success: false, message: "Unable to retrieve donation history." }); }
}
module.exports = { createIntent, myDonations };

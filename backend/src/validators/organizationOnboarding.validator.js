const { z } = require("zod");

const onboardingProfileSchema = z.object({
  legalOrganizationName: z.string().trim().min(2).max(180).nullable().optional(),
  legalForm: z.string().trim().max(80).nullable().optional(),
  registrationReference: z.string().trim().max(200).nullable().optional(),
  registrationAuthority: z.string().trim().max(180).nullable().optional(),
  authorizedContactName: z.string().trim().max(120).nullable().optional(),
  authorizedContactEmail: z.string().trim().email().max(255).nullable().optional(),
  authorizedContactPhone: z.string().trim().max(20).nullable().optional(),
  description: z.string().trim().max(10000).nullable().optional(),
  areasOfWork: z.array(z.string().trim().min(2).max(80)).max(20).optional(),
  operatingLocations: z.array(z.string().trim().min(2).max(120)).max(30).optional(),
}).strict();

const adminOnboardingDecisionSchema = z.object({
  status: z.enum(["UNDER_REVIEW", "ACTION_REQUIRED", "APPROVED", "REJECTED", "SUSPENDED"]),
  reason: z.string().trim().min(5).max(1000),
}).strict();

const documentReviewSchema = z.object({
  reviewStatus: z.enum(["ACCEPTED", "REJECTED"]),
  reason: z.string().trim().min(5).max(1000).optional(),
}).strict().superRefine((data, context) => {
  if (data.reviewStatus === "REJECTED" && !data.reason) context.addIssue({ code: "custom", path: ["reason"], message: "A reason is required when rejecting a document." });
});

module.exports = { onboardingProfileSchema, adminOnboardingDecisionSchema, documentReviewSchema };

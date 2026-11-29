const { z } = require("zod");

const vaultReference = z.string().regex(/^vault:\/\/[A-Za-z0-9/_-]{3,450}$/, "Use an opaque vault reference; document contents and public URLs are not accepted.").nullable().optional();
const paymentReadinessSchema = z.object({
  legalOrganizationName: z.string().trim().min(2).max(180),
  legalForm: z.string().trim().min(2).max(80),
  registrationReference: z.string().trim().min(2).max(200),
  registrationVaultReference: vaultReference,
  panVaultReference: vaultReference,
  bankAccountVaultReference: vaultReference,
  authorizedRepresentativeUserId: z.string().uuid().nullable().optional(),
}).strict();

module.exports = { paymentReadinessSchema };

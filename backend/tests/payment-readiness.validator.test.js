const assert = require("node:assert/strict");
const { test } = require("node:test");
const { paymentReadinessSchema } = require("../src/validators/paymentReadiness.validator");

test("payment readiness accepts legal intake and opaque vault references only", () => {
  const parsed = paymentReadinessSchema.safeParse({ legalOrganizationName: "Synthetic NGO", legalForm: "Trust", registrationReference: "SYN-123", registrationVaultReference: "vault://org/reg-123", panVaultReference: "vault://org/pan-123", bankAccountVaultReference: "vault://org/bank-123", authorizedRepresentativeUserId: "ca62dede-6605-4cdc-b00c-3ef76c51d88a" });
  assert.equal(parsed.success, true);
});

test("payment readiness rejects raw documents, public URLs, and provider approval claims", () => {
  const base = { legalOrganizationName: "Synthetic NGO", legalForm: "Trust", registrationReference: "SYN-123" };
  assert.equal(paymentReadinessSchema.safeParse({ ...base, panVaultReference: "https://example.test/document.pdf" }).success, false);
  assert.equal(paymentReadinessSchema.safeParse({ ...base, panVaultReference: "ABCDE1234F" }).success, false);
  assert.equal(paymentReadinessSchema.safeParse({ ...base, settlementEligible: true, onboardingStatus: "APPROVED" }).success, false);
});

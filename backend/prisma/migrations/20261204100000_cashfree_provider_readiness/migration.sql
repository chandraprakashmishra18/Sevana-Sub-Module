CREATE TYPE "ProviderOnboardingStatus" AS ENUM ('NOT_STARTED', 'SUBMITTED', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED');
CREATE TYPE "ProviderKycStatus" AS ENUM ('NOT_STARTED', 'PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED');
CREATE TYPE "ProviderBankVerificationStatus" AS ENUM ('NOT_STARTED', 'PENDING', 'VERIFIED', 'REJECTED');

CREATE TABLE "OrganizationPaymentReadiness" (
  "organizationId" UUID NOT NULL,
  "legalOrganizationName" VARCHAR(180),
  "legalForm" VARCHAR(80),
  "registrationReference" VARCHAR(200),
  "registrationVaultReference" VARCHAR(500),
  "panVaultReference" VARCHAR(500),
  "bankAccountVaultReference" VARCHAR(500),
  "authorizedRepresentativeUserId" UUID,
  "provider" VARCHAR(40),
  "providerAccountReference" VARCHAR(150),
  "providerVendorReference" VARCHAR(150),
  "onboardingStatus" "ProviderOnboardingStatus" NOT NULL DEFAULT 'NOT_STARTED',
  "kycStatus" "ProviderKycStatus" NOT NULL DEFAULT 'NOT_STARTED',
  "bankVerificationStatus" "ProviderBankVerificationStatus" NOT NULL DEFAULT 'NOT_STARTED',
  "settlementEligible" BOOLEAN NOT NULL DEFAULT false,
  "providerConfirmedAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "OrganizationPaymentReadiness_pkey" PRIMARY KEY ("organizationId"),
  CONSTRAINT "OrganizationPaymentReadiness_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OrganizationPaymentReadiness_authorizedRepresentativeUserId_fkey" FOREIGN KEY ("authorizedRepresentativeUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "OrganizationPaymentReadiness_providerVendorReference_key" ON "OrganizationPaymentReadiness"("providerVendorReference");
CREATE INDEX "OrganizationPaymentReadiness_provider_onboardingStatus_kycStatus_settlementEligible_idx" ON "OrganizationPaymentReadiness"("provider", "onboardingStatus", "kycStatus", "settlementEligible");

ALTER TABLE "PaymentAttempt"
  ADD COLUMN "providerOrderReference" VARCHAR(150),
  ADD COLUMN "checkoutSessionId" VARCHAR(500);

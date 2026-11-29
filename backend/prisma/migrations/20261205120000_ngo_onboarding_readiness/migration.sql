CREATE TYPE "OrganizationOnboardingStatus" AS ENUM (
  'NOT_SUBMITTED', 'DRAFT', 'SUBMITTED', 'UNDER_REVIEW',
  'ACTION_REQUIRED', 'APPROVED', 'REJECTED', 'SUSPENDED'
);

CREATE TYPE "OrganizationDocumentReviewStatus" AS ENUM (
  'PENDING', 'ACCEPTED', 'REJECTED', 'SUPERSEDED'
);

ALTER TABLE "Organization"
  ADD COLUMN "legalOrganizationName" VARCHAR(180),
  ADD COLUMN "legalForm" VARCHAR(80),
  ADD COLUMN "registrationReference" VARCHAR(200),
  ADD COLUMN "registrationAuthority" VARCHAR(180),
  ADD COLUMN "authorizedContactName" VARCHAR(120),
  ADD COLUMN "authorizedContactEmail" VARCHAR(255),
  ADD COLUMN "authorizedContactPhone" VARCHAR(20),
  ADD COLUMN "areasOfWork" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "operatingLocations" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "onboardingStatus" "OrganizationOnboardingStatus" NOT NULL DEFAULT 'NOT_SUBMITTED',
  ADD COLUMN "onboardingSubmittedAt" TIMESTAMPTZ(6);

UPDATE "Organization" SET "onboardingStatus" = CASE "verificationStatus"
  WHEN 'VERIFIED' THEN 'APPROVED'::"OrganizationOnboardingStatus"
  WHEN 'REJECTED' THEN 'REJECTED'::"OrganizationOnboardingStatus"
  WHEN 'SUSPENDED' THEN 'SUSPENDED'::"OrganizationOnboardingStatus"
  ELSE 'NOT_SUBMITTED'::"OrganizationOnboardingStatus"
END;

CREATE INDEX "Organization_onboardingStatus_onboardingSubmittedAt_idx"
  ON "Organization"("onboardingStatus", "onboardingSubmittedAt");

CREATE TABLE "OrganizationVerificationEvent" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "actorUserId" UUID,
  "action" VARCHAR(60) NOT NULL,
  "fromStatus" "OrganizationOnboardingStatus",
  "toStatus" "OrganizationOnboardingStatus" NOT NULL,
  "reason" VARCHAR(1000),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrganizationVerificationEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrganizationVerificationEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "OrganizationVerificationEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "OrganizationVerificationEvent_organizationId_createdAt_idx" ON "OrganizationVerificationEvent"("organizationId", "createdAt");
CREATE INDEX "OrganizationVerificationEvent_actorUserId_createdAt_idx" ON "OrganizationVerificationEvent"("actorUserId", "createdAt");

CREATE TABLE "OrganizationVerificationDocument" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "uploaderUserId" UUID NOT NULL,
  "reviewerUserId" UUID,
  "documentType" VARCHAR(50) NOT NULL,
  "storageKey" VARCHAR(200) NOT NULL,
  "detectedMimeType" VARCHAR(100) NOT NULL,
  "byteSize" INTEGER NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "reviewStatus" "OrganizationDocumentReviewStatus" NOT NULL DEFAULT 'PENDING',
  "reviewReason" VARCHAR(1000),
  "uploadedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewedAt" TIMESTAMPTZ(6),
  CONSTRAINT "OrganizationVerificationDocument_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrganizationVerificationDocument_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "OrganizationVerificationDocument_uploaderUserId_fkey" FOREIGN KEY ("uploaderUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "OrganizationVerificationDocument_reviewerUserId_fkey" FOREIGN KEY ("reviewerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "OrganizationVerificationDocument_storageKey_key" ON "OrganizationVerificationDocument"("storageKey");
CREATE INDEX "OrganizationVerificationDocument_organizationId_reviewStatus_uploadedAt_idx" ON "OrganizationVerificationDocument"("organizationId", "reviewStatus", "uploadedAt");

ALTER TABLE "Notification" ADD COLUMN "organizationId" UUID;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "Notification_organizationId_userId_createdAt_idx" ON "Notification"("organizationId", "userId", "createdAt");

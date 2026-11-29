CREATE TYPE "OrganizationDocumentLifecycleStatus" AS ENUM ('QUARANTINED', 'SCANNING', 'CLEAN', 'REJECTED', 'APPROVED', 'ACTION_REQUIRED', 'SUPERSEDED');
CREATE TYPE "OrganizationDocumentScanStatus" AS ENUM ('PENDING', 'SCANNING', 'CLEAN', 'INFECTED', 'UNAVAILABLE', 'FAILED');

ALTER TABLE "OrganizationVerificationDocument"
  ADD COLUMN "lifecycleStatus" "OrganizationDocumentLifecycleStatus" NOT NULL DEFAULT 'QUARANTINED',
  ADD COLUMN "scanStatus" "OrganizationDocumentScanStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "scannerName" VARCHAR(80),
  ADD COLUMN "scannerVersion" VARCHAR(120),
  ADD COLUMN "scanFailureCode" VARCHAR(80),
  ADD COLUMN "scanStartedAt" TIMESTAMPTZ(6),
  ADD COLUMN "scannedAt" TIMESTAMPTZ(6),
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "replacesDocumentId" UUID;

CREATE UNIQUE INDEX "OrganizationVerificationDocument_replacesDocumentId_key" ON "OrganizationVerificationDocument"("replacesDocumentId");
CREATE INDEX "OrganizationVerificationDocument_organizationId_documentType_lifecycleStatus_version_idx"
  ON "OrganizationVerificationDocument"("organizationId", "documentType", "lifecycleStatus", "version");
CREATE UNIQUE INDEX "OrganizationVerificationDocument_organizationId_documentType_version_key"
  ON "OrganizationVerificationDocument"("organizationId", "documentType", "version");
ALTER TABLE "OrganizationVerificationDocument"
  ADD CONSTRAINT "OrganizationVerificationDocument_replacesDocumentId_fkey"
  FOREIGN KEY ("replacesDocumentId") REFERENCES "OrganizationVerificationDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "OrganizationVerificationDocumentEvent" (
  "id" UUID NOT NULL,
  "documentId" UUID NOT NULL,
  "actorUserId" UUID,
  "action" VARCHAR(60) NOT NULL,
  "fromLifecycle" "OrganizationDocumentLifecycleStatus",
  "toLifecycle" "OrganizationDocumentLifecycleStatus",
  "scanStatus" "OrganizationDocumentScanStatus",
  "reason" VARCHAR(1000),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrganizationVerificationDocumentEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OrganizationVerificationDocumentEvent_documentId_createdAt_idx" ON "OrganizationVerificationDocumentEvent"("documentId", "createdAt");
CREATE INDEX "OrganizationVerificationDocumentEvent_actorUserId_createdAt_idx" ON "OrganizationVerificationDocumentEvent"("actorUserId", "createdAt");
ALTER TABLE "OrganizationVerificationDocumentEvent"
  ADD CONSTRAINT "OrganizationVerificationDocumentEvent_documentId_fkey"
  FOREIGN KEY ("documentId") REFERENCES "OrganizationVerificationDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "OrganizationVerificationDocumentEvent_actorUserId_fkey"
  FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

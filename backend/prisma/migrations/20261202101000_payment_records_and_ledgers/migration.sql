ALTER TABLE "Donation" ADD COLUMN "organizationId" UUID;
CREATE INDEX "Donation_organizationId_status_idx" ON "Donation"("organizationId", "status");
ALTER TABLE "Donation" ADD CONSTRAINT "Donation_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PaymentTransaction" ALTER COLUMN "donationId" DROP NOT NULL;
ALTER TABLE "PaymentTransaction" ADD COLUMN "marketplaceOrderId" UUID;
ALTER TABLE "PaymentTransaction" ADD COLUMN "workflow" "FinancialWorkflow" NOT NULL DEFAULT 'DONATION';
ALTER TABLE "PaymentTransaction" ADD COLUMN "idempotencyKey" UUID;
ALTER TABLE "PaymentTransaction" DROP CONSTRAINT "PaymentTransaction_donationId_fkey";
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_donationId_fkey" FOREIGN KEY ("donationId") REFERENCES "Donation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_marketplaceOrderId_fkey" FOREIGN KEY ("marketplaceOrderId") REFERENCES "MarketplaceOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentTransaction" ADD CONSTRAINT "PaymentTransaction_workflow_target_check" CHECK (
  ("workflow" = 'DONATION' AND "donationId" IS NOT NULL AND "marketplaceOrderId" IS NULL) OR
  ("workflow" = 'MARKETPLACE' AND "marketplaceOrderId" IS NOT NULL AND "donationId" IS NULL)
);
CREATE UNIQUE INDEX "PaymentTransaction_workflow_idempotencyKey_key" ON "PaymentTransaction"("workflow", "idempotencyKey");
CREATE INDEX "PaymentTransaction_marketplaceOrderId_status_idx" ON "PaymentTransaction"("marketplaceOrderId", "status");

ALTER TABLE "MarketplaceOrder" ADD CONSTRAINT "MarketplaceOrder_paymentStatus_default_pending" CHECK ("paymentStatus" <> 'SUCCESSFUL' OR "status" IN ('PAID', 'PAYMENT_REVIEW', 'PARTIALLY_REFUNDED', 'REFUNDED'));

CREATE TABLE "PaymentAttempt" (
  "id" UUID NOT NULL,
  "paymentTransactionId" UUID NOT NULL,
  "attemptNumber" INTEGER NOT NULL,
  "idempotencyKey" UUID NOT NULL,
  "status" "PaymentAttemptStatus" NOT NULL DEFAULT 'CREATED',
  "providerOrderId" VARCHAR(150),
  "providerPaymentId" VARCHAR(150),
  "failureCode" VARCHAR(80),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "PaymentAttempt_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PaymentAttempt_paymentTransactionId_attemptNumber_key" ON "PaymentAttempt"("paymentTransactionId", "attemptNumber");
CREATE UNIQUE INDEX "PaymentAttempt_paymentTransactionId_idempotencyKey_key" ON "PaymentAttempt"("paymentTransactionId", "idempotencyKey");
CREATE INDEX "PaymentAttempt_status_createdAt_idx" ON "PaymentAttempt"("status", "createdAt");
ALTER TABLE "PaymentAttempt" ADD CONSTRAINT "PaymentAttempt_paymentTransactionId_fkey" FOREIGN KEY ("paymentTransactionId") REFERENCES "PaymentTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PaymentWebhookEvent" (
  "id" UUID NOT NULL,
  "provider" VARCHAR(80) NOT NULL,
  "providerEventId" VARCHAR(200) NOT NULL,
  "eventType" VARCHAR(120) NOT NULL,
  "payloadHash" CHAR(64) NOT NULL,
  "signatureVerified" BOOLEAN NOT NULL,
  "status" "WebhookEventStatus" NOT NULL DEFAULT 'RECEIVED',
  "errorCode" VARCHAR(80),
  "paymentTransactionId" UUID,
  "receivedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processedAt" TIMESTAMPTZ(6),
  CONSTRAINT "PaymentWebhookEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PaymentWebhookEvent_provider_providerEventId_key" ON "PaymentWebhookEvent"("provider", "providerEventId");
CREATE INDEX "PaymentWebhookEvent_status_receivedAt_idx" ON "PaymentWebhookEvent"("status", "receivedAt");
CREATE INDEX "PaymentWebhookEvent_paymentTransactionId_receivedAt_idx" ON "PaymentWebhookEvent"("paymentTransactionId", "receivedAt");
ALTER TABLE "PaymentWebhookEvent" ADD CONSTRAINT "PaymentWebhookEvent_paymentTransactionId_fkey" FOREIGN KEY ("paymentTransactionId") REFERENCES "PaymentTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "RefundRecord" (
  "id" UUID NOT NULL,
  "paymentTransactionId" UUID NOT NULL,
  "sellerOrderId" UUID,
  "idempotencyKey" UUID NOT NULL,
  "providerRefundId" VARCHAR(150),
  "amount" DECIMAL(12,2) NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "status" "RefundStatus" NOT NULL DEFAULT 'REQUESTED',
  "reason" VARCHAR(500),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "RefundRecord_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RefundRecord_amount_check" CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX "RefundRecord_providerRefundId_key" ON "RefundRecord"("providerRefundId");
CREATE UNIQUE INDEX "RefundRecord_paymentTransactionId_idempotencyKey_key" ON "RefundRecord"("paymentTransactionId", "idempotencyKey");
CREATE INDEX "RefundRecord_paymentTransactionId_status_idx" ON "RefundRecord"("paymentTransactionId", "status");
CREATE INDEX "RefundRecord_sellerOrderId_status_idx" ON "RefundRecord"("sellerOrderId", "status");
ALTER TABLE "RefundRecord" ADD CONSTRAINT "RefundRecord_paymentTransactionId_fkey" FOREIGN KEY ("paymentTransactionId") REFERENCES "PaymentTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RefundRecord" ADD CONSTRAINT "RefundRecord_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "SellerSettlement" (
  "id" UUID NOT NULL,
  "sellerOrderId" UUID NOT NULL,
  "paymentTransactionId" UUID NOT NULL,
  "provider" VARCHAR(80),
  "providerSettlementId" VARCHAR(150),
  "amount" DECIMAL(12,2) NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "status" "SellerSettlementStatus" NOT NULL DEFAULT 'NOT_STARTED',
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "SellerSettlement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SellerSettlement_amount_check" CHECK ("amount" >= 0)
);
CREATE UNIQUE INDEX "SellerSettlement_sellerOrderId_paymentTransactionId_key" ON "SellerSettlement"("sellerOrderId", "paymentTransactionId");
CREATE UNIQUE INDEX "SellerSettlement_provider_providerSettlementId_key" ON "SellerSettlement"("provider", "providerSettlementId");
CREATE INDEX "SellerSettlement_status_updatedAt_idx" ON "SellerSettlement"("status", "updatedAt");
ALTER TABLE "SellerSettlement" ADD CONSTRAINT "SellerSettlement_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SellerSettlement" ADD CONSTRAINT "SellerSettlement_paymentTransactionId_fkey" FOREIGN KEY ("paymentTransactionId") REFERENCES "PaymentTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PaymentReconciliationRecord" (
  "id" UUID NOT NULL,
  "provider" VARCHAR(80) NOT NULL,
  "externalReference" VARCHAR(200) NOT NULL,
  "recordType" VARCHAR(80) NOT NULL,
  "localReference" VARCHAR(200),
  "amount" DECIMAL(12,2),
  "currency" VARCHAR(3),
  "status" "ReconciliationStatus" NOT NULL DEFAULT 'UNMATCHED',
  "discrepancyCode" VARCHAR(100),
  "reconciledAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentReconciliationRecord_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PaymentReconciliationRecord_provider_externalReference_key" ON "PaymentReconciliationRecord"("provider", "externalReference");
CREATE INDEX "PaymentReconciliationRecord_status_createdAt_idx" ON "PaymentReconciliationRecord"("status", "createdAt");

CREATE TABLE "PaymentAuditEvent" (
  "id" UUID NOT NULL,
  "paymentTransactionId" UUID NOT NULL,
  "actorUserId" UUID,
  "action" VARCHAR(80) NOT NULL,
  "fromStatus" VARCHAR(40),
  "toStatus" VARCHAR(40),
  "reasonCode" VARCHAR(100),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentAuditEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PaymentAuditEvent_paymentTransactionId_createdAt_idx" ON "PaymentAuditEvent"("paymentTransactionId", "createdAt");
CREATE INDEX "PaymentAuditEvent_actorUserId_createdAt_idx" ON "PaymentAuditEvent"("actorUserId", "createdAt");
ALTER TABLE "PaymentAuditEvent" ADD CONSTRAINT "PaymentAuditEvent_paymentTransactionId_fkey" FOREIGN KEY ("paymentTransactionId") REFERENCES "PaymentTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentAuditEvent" ADD CONSTRAINT "PaymentAuditEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

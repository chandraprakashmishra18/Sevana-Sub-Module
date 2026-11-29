ALTER TABLE "MarketplaceOrder"
  ADD COLUMN "commissionRatePercent" DECIMAL(5,2),
  ADD COLUMN "eligibleProductSubtotal" DECIMAL(12,2),
  ADD COLUMN "commissionAmount" DECIMAL(12,2),
  ADD COLUMN "sellerNetProceeds" DECIMAL(12,2);
ALTER TABLE "MarketplaceOrder" ADD CONSTRAINT "MarketplaceOrder_commission_snapshot_check" CHECK (
  ("commissionRatePercent" IS NULL AND "eligibleProductSubtotal" IS NULL AND "commissionAmount" IS NULL AND "sellerNetProceeds" IS NULL) OR
  ("commissionRatePercent" IS NOT NULL AND "eligibleProductSubtotal" IS NOT NULL AND "commissionAmount" IS NOT NULL AND "sellerNetProceeds" IS NOT NULL AND "commissionRatePercent" BETWEEN 0 AND 100 AND "eligibleProductSubtotal" >= 0 AND "commissionAmount" >= 0 AND "sellerNetProceeds" >= 0 AND "commissionAmount" + "sellerNetProceeds" = "eligibleProductSubtotal")
);

ALTER TABLE "SellerOrder"
  ADD COLUMN "commissionRatePercent" DECIMAL(5,2),
  ADD COLUMN "commissionAmount" DECIMAL(12,2),
  ADD COLUMN "netProceeds" DECIMAL(12,2);
ALTER TABLE "SellerOrder" ADD CONSTRAINT "SellerOrder_commission_snapshot_check" CHECK (
  ("commissionRatePercent" IS NULL AND "commissionAmount" IS NULL AND "netProceeds" IS NULL) OR
  ("commissionRatePercent" IS NOT NULL AND "commissionAmount" IS NOT NULL AND "netProceeds" IS NOT NULL AND "commissionRatePercent" BETWEEN 0 AND 100 AND "commissionAmount" >= 0 AND "netProceeds" >= 0 AND "commissionAmount" + "netProceeds" = "sellerTotal")
);

CREATE TABLE "MarketplaceCommissionConfig" (
  "key" VARCHAR(40) NOT NULL DEFAULT 'MARKETPLACE',
  "ratePercent" DECIMAL(5,2) NOT NULL DEFAULT 10.00,
  "updatedByUserId" UUID,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MarketplaceCommissionConfig_pkey" PRIMARY KEY ("key"),
  CONSTRAINT "MarketplaceCommissionConfig_rate_check" CHECK ("ratePercent" BETWEEN 0 AND 100)
);
ALTER TABLE "MarketplaceCommissionConfig" ADD CONSTRAINT "MarketplaceCommissionConfig_updatedByUserId_fkey"
  FOREIGN KEY ("updatedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
INSERT INTO "MarketplaceCommissionConfig" ("key", "ratePercent", "updatedAt") VALUES ('MARKETPLACE', 10.00, CURRENT_TIMESTAMP)
  ON CONFLICT ("key") DO NOTHING;

CREATE TABLE "RefundCommissionAllocation" (
  "id" UUID NOT NULL,
  "refundRecordId" UUID NOT NULL,
  "sellerOrderId" UUID NOT NULL,
  "eligibleRefundAmount" DECIMAL(12,2) NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RefundCommissionAllocation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RefundCommissionAllocation_amount_check" CHECK ("eligibleRefundAmount" > 0)
);
CREATE UNIQUE INDEX "RefundCommissionAllocation_refundRecordId_sellerOrderId_key" ON "RefundCommissionAllocation"("refundRecordId", "sellerOrderId");
CREATE INDEX "RefundCommissionAllocation_sellerOrderId_createdAt_idx" ON "RefundCommissionAllocation"("sellerOrderId", "createdAt");
ALTER TABLE "RefundCommissionAllocation" ADD CONSTRAINT "RefundCommissionAllocation_refundRecordId_fkey"
  FOREIGN KEY ("refundRecordId") REFERENCES "RefundRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RefundCommissionAllocation" ADD CONSTRAINT "RefundCommissionAllocation_sellerOrderId_fkey"
  FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "CommissionRefundReversal" (
  "id" UUID NOT NULL,
  "refundRecordId" UUID NOT NULL,
  "allocationId" UUID NOT NULL,
  "sellerOrderId" UUID NOT NULL,
  "eligibleRefundAmount" DECIMAL(12,2) NOT NULL,
  "commissionAmount" DECIMAL(12,2) NOT NULL,
  "sellerNetProceedsAmount" DECIMAL(12,2) NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CommissionRefundReversal_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CommissionRefundReversal_amount_check" CHECK (
    "eligibleRefundAmount" > 0 AND "commissionAmount" >= 0 AND "sellerNetProceedsAmount" >= 0 AND
    "commissionAmount" + "sellerNetProceedsAmount" = "eligibleRefundAmount"
  )
);
CREATE UNIQUE INDEX "CommissionRefundReversal_allocationId_key" ON "CommissionRefundReversal"("allocationId");
CREATE UNIQUE INDEX "CommissionRefundReversal_refundRecordId_sellerOrderId_key" ON "CommissionRefundReversal"("refundRecordId", "sellerOrderId");
CREATE INDEX "CommissionRefundReversal_sellerOrderId_createdAt_idx" ON "CommissionRefundReversal"("sellerOrderId", "createdAt");
ALTER TABLE "CommissionRefundReversal" ADD CONSTRAINT "CommissionRefundReversal_refundRecordId_fkey"
  FOREIGN KEY ("refundRecordId") REFERENCES "RefundRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CommissionRefundReversal" ADD CONSTRAINT "CommissionRefundReversal_allocationId_fkey"
  FOREIGN KEY ("allocationId") REFERENCES "RefundCommissionAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CommissionRefundReversal" ADD CONSTRAINT "CommissionRefundReversal_sellerOrderId_fkey"
  FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

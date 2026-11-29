CREATE TYPE "MarketplaceOrderStatus" AS ENUM ('AWAITING_PAYMENT', 'CANCELLED', 'EXPIRED');
CREATE TYPE "SellerOrderStatus" AS ENUM ('AWAITING_PAYMENT', 'CANCELLED');

ALTER TABLE "Product" ADD COLUMN "reservedInventory" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Product" ADD CONSTRAINT "Product_reserved_inventory_check"
  CHECK ("reservedInventory" >= 0 AND "reservedInventory" <= "inventory");

CREATE TABLE "Cart" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "Cart_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "CartItem" (
  "id" UUID NOT NULL,
  "cartId" UUID NOT NULL,
  "productId" UUID NOT NULL,
  "quantity" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "CartItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CartItem_quantity_check" CHECK ("quantity" > 0)
);
CREATE TABLE "MarketplaceOrder" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "idempotencyKey" UUID NOT NULL,
  "status" "MarketplaceOrderStatus" NOT NULL DEFAULT 'AWAITING_PAYMENT',
  "paymentStatus" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
  "totalAmount" DECIMAL(12,2) NOT NULL,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
  "reservationExpiresAt" TIMESTAMPTZ(6) NOT NULL,
  "cancelledAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "MarketplaceOrder_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MarketplaceOrder_total_nonnegative_check" CHECK ("totalAmount" >= 0)
);
CREATE TABLE "SellerOrder" (
  "id" UUID NOT NULL,
  "orderId" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "organizationNameSnapshot" VARCHAR(180) NOT NULL,
  "status" "SellerOrderStatus" NOT NULL DEFAULT 'AWAITING_PAYMENT',
  "sellerTotal" DECIMAL(12,2) NOT NULL,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "SellerOrder_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SellerOrder_total_nonnegative_check" CHECK ("sellerTotal" >= 0)
);
CREATE TABLE "MarketplaceOrderItem" (
  "id" UUID NOT NULL,
  "sellerOrderId" UUID NOT NULL,
  "productId" UUID NOT NULL,
  "productNameSnapshot" VARCHAR(120) NOT NULL,
  "organizationNameSnapshot" VARCHAR(180) NOT NULL,
  "unitPrice" DECIMAL(12,2) NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "quantity" INTEGER NOT NULL,
  "lineTotal" DECIMAL(12,2) NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MarketplaceOrderItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MarketplaceOrderItem_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "MarketplaceOrderItem_prices_nonnegative_check" CHECK ("unitPrice" >= 0 AND "lineTotal" >= 0)
);
CREATE TABLE "MarketplaceOrderEvent" (
  "id" UUID NOT NULL,
  "orderId" UUID NOT NULL,
  "sellerOrderId" UUID,
  "actorUserId" UUID,
  "action" VARCHAR(60) NOT NULL,
  "fromStatus" VARCHAR(40),
  "toStatus" VARCHAR(40) NOT NULL,
  "reason" VARCHAR(500),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MarketplaceOrderEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Cart_userId_key" ON "Cart"("userId");
CREATE UNIQUE INDEX "CartItem_cartId_productId_key" ON "CartItem"("cartId", "productId");
CREATE INDEX "CartItem_productId_idx" ON "CartItem"("productId");
CREATE UNIQUE INDEX "MarketplaceOrder_userId_idempotencyKey_key" ON "MarketplaceOrder"("userId", "idempotencyKey");
CREATE INDEX "MarketplaceOrder_userId_createdAt_idx" ON "MarketplaceOrder"("userId", "createdAt");
CREATE INDEX "MarketplaceOrder_status_reservationExpiresAt_idx" ON "MarketplaceOrder"("status", "reservationExpiresAt");
CREATE UNIQUE INDEX "SellerOrder_orderId_organizationId_key" ON "SellerOrder"("orderId", "organizationId");
CREATE INDEX "SellerOrder_organizationId_status_createdAt_idx" ON "SellerOrder"("organizationId", "status", "createdAt");
CREATE INDEX "MarketplaceOrderItem_productId_idx" ON "MarketplaceOrderItem"("productId");
CREATE INDEX "MarketplaceOrderEvent_orderId_createdAt_idx" ON "MarketplaceOrderEvent"("orderId", "createdAt");
CREATE INDEX "MarketplaceOrderEvent_sellerOrderId_createdAt_idx" ON "MarketplaceOrderEvent"("sellerOrderId", "createdAt");

ALTER TABLE "Cart" ADD CONSTRAINT "Cart_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CartItem" ADD CONSTRAINT "CartItem_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "Cart"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CartItem" ADD CONSTRAINT "CartItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MarketplaceOrder" ADD CONSTRAINT "MarketplaceOrder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SellerOrder" ADD CONSTRAINT "SellerOrder_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketplaceOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SellerOrder" ADD CONSTRAINT "SellerOrder_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MarketplaceOrderItem" ADD CONSTRAINT "MarketplaceOrderItem_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MarketplaceOrderItem" ADD CONSTRAINT "MarketplaceOrderItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MarketplaceOrderEvent" ADD CONSTRAINT "MarketplaceOrderEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "MarketplaceOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MarketplaceOrderEvent" ADD CONSTRAINT "MarketplaceOrderEvent_sellerOrderId_fkey" FOREIGN KEY ("sellerOrderId") REFERENCES "SellerOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MarketplaceOrderEvent" ADD CONSTRAINT "MarketplaceOrderEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

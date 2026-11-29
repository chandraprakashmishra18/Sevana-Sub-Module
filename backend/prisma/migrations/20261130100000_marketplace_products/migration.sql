CREATE TABLE "ProductCategory" (
  "id" UUID NOT NULL,
  "slug" VARCHAR(80) NOT NULL,
  "name" VARCHAR(100) NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "ProductCategory_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Product" (
  "id" UUID NOT NULL,
  "organizationId" UUID NOT NULL,
  "categoryId" UUID NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "description" TEXT NOT NULL,
  "price" DECIMAL(12,2) NOT NULL,
  "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
  "inventory" INTEGER NOT NULL DEFAULT 0,
  "imagePath" VARCHAR(500),
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "Product_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Product_price_nonnegative_check" CHECK ("price" >= 0),
  CONSTRAINT "Product_inventory_nonnegative_check" CHECK ("inventory" >= 0)
);

CREATE UNIQUE INDEX "ProductCategory_slug_key" ON "ProductCategory"("slug");
CREATE UNIQUE INDEX "ProductCategory_name_key" ON "ProductCategory"("name");
CREATE INDEX "Product_organizationId_isActive_updatedAt_idx" ON "Product"("organizationId", "isActive", "updatedAt");
CREATE INDEX "Product_categoryId_isActive_createdAt_idx" ON "Product"("categoryId", "isActive", "createdAt");
CREATE INDEX "Product_isActive_createdAt_idx" ON "Product"("isActive", "createdAt");

ALTER TABLE "Product"
  ADD CONSTRAINT "Product_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Product"
  ADD CONSTRAINT "Product_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ProductCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "ProductCategory" ("id", "slug", "name", "updatedAt") VALUES
  ('9d9216a3-4a7f-46df-8fc9-87e63fae0001', 'stationery', 'Stationery', CURRENT_TIMESTAMP),
  ('9d9216a3-4a7f-46df-8fc9-87e63fae0002', 'bags', 'Bags', CURRENT_TIMESTAMP),
  ('9d9216a3-4a7f-46df-8fc9-87e63fae0003', 'home-decor', 'Home & decor', CURRENT_TIMESTAMP),
  ('9d9216a3-4a7f-46df-8fc9-87e63fae0004', 'jewellery', 'Jewellery', CURRENT_TIMESTAMP),
  ('9d9216a3-4a7f-46df-8fc9-87e63fae0005', 'crafts', 'Crafts', CURRENT_TIMESTAMP);

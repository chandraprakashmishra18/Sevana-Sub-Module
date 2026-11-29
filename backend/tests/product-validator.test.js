const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createProductSchema, updateProductSchema, browseProductQuerySchema } = require("../src/validators/product.validator");

const valid = { name: "Handmade bowl", description: "A synthetic handmade product description.", categoryId: "9d9216a3-4a7f-46df-8fc9-87e63fae0001", price: "125.5", inventory: "0" };

test("product prices are exact decimal strings and inventory is a non-negative integer", () => {
  const parsed = createProductSchema.parse(valid);
  assert.equal(parsed.price, "125.50");
  assert.equal(parsed.inventory, 0);
  for (const price of ["-1.00", "1.999", "1e2", "10000000000.00"]) {
    assert.equal(createProductSchema.safeParse({ ...valid, price }).success, false);
  }
  assert.equal(createProductSchema.safeParse({ ...valid, inventory: -1 }).success, false);
  assert.equal(createProductSchema.safeParse({ ...valid, inventory: 1.5 }).success, false);
});

test("product write schema rejects client ownership, role, and unsafe image URLs", () => {
  assert.equal(createProductSchema.safeParse({ ...valid, organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }).success, false);
  assert.equal(createProductSchema.safeParse({ ...valid, role: "OWNER" }).success, false);
  assert.equal(createProductSchema.safeParse({ ...valid, imagePath: "https://untrusted.example/image.jpg" }).success, false);
  assert.equal(createProductSchema.safeParse({ ...valid, imagePath: "/images/marketplace/hand-bound-journal.jpg" }).success, true);
  assert.equal(updateProductSchema.safeParse({ inventory: -4 }).success, false);
});

test("product browse query bounds search, category, page, and result size", () => {
  assert.deepEqual(browseProductQuerySchema.parse({ page: "2", limit: "10", category: "Crafts" }), { category: "Crafts", page: 2, limit: 10 });
  assert.equal(browseProductQuerySchema.safeParse({ page: 0 }).success, false);
  assert.equal(browseProductQuerySchema.safeParse({ limit: 100 }).success, false);
});

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { cartAddSchema, cartQuantitySchema, cartItemParamsSchema, checkoutKeySchema, sellerOrderStatusSchema } = require("../src/validators/marketplaceOrder.validator");

test("cart validation requires UUID product ids and bounded positive quantities", () => {
  assert.equal(cartAddSchema.safeParse({ productId: "not-a-uuid", quantity: 1 }).success, false);
  assert.equal(cartAddSchema.safeParse({ productId: "22f70ffc-bde3-4126-8dc5-6494aa2b6f00", quantity: 101 }).success, false);
  assert.equal(cartAddSchema.safeParse({ productId: "22f70ffc-bde3-4126-8dc5-6494aa2b6f00", quantity: 2, price: 0 }).success, false);
  assert.equal(cartQuantitySchema.safeParse({ quantity: 0 }).success, false);
  assert.equal(cartItemParamsSchema.safeParse({ productId: "not-a-uuid" }).success, false);
});

test("checkout keys must be UUIDs and seller status payloads reject unknown fields", () => {
  assert.equal(checkoutKeySchema.safeParse("not-a-key").success, false);
  assert.equal(checkoutKeySchema.safeParse("22f70ffc-bde3-4126-8dc5-6494aa2b6f00").success, true);
  assert.equal(sellerOrderStatusSchema.safeParse({ status: "FULFILLED" }).success, true);
  assert.equal(sellerOrderStatusSchema.safeParse({ status: "FULFILLED", organizationId: "client-controlled" }).success, false);
});

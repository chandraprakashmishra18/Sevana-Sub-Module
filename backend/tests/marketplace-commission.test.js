const assert = require("node:assert/strict");
const { test } = require("node:test");
const commission = require("../src/services/marketplaceCommission");

test("10 percent commission gives exact ₹100 on ₹1,000 and ₹900 net", () => {
  const result = commission.calculateSellerSnapshot("1000.00", "10.00");
  assert.deepEqual({ gross: commission.centsText(result.grossCents), commission: commission.centsText(result.commissionCents), net: commission.centsText(result.netCents) }, { gross: "1000.00", commission: "100.00", net: "900.00" });
});

test("seller commissions round independently with exact decimal arithmetic", () => {
  const a = commission.calculateSellerSnapshot("5.35", "10.00");
  const b = commission.calculateSellerSnapshot("8.40", "10.00");
  assert.equal(commission.centsText(a.commissionCents), "0.54");
  assert.equal(commission.centsText(a.netCents), "4.81");
  assert.equal(commission.centsText(b.commissionCents), "0.84");
  assert.equal(commission.centsText(a.commissionCents + b.commissionCents), "1.38");
});

test("proportional commission reversals preserve cent totals through multiple partial refunds", () => {
  const originalCommission = commission.toCents("100.00");
  const subtotal = commission.toCents("1000.00");
  const first = commission.proportionalCommissionReversal(originalCommission, commission.toCents("333.33"), subtotal);
  const secondCumulative = commission.proportionalCommissionReversal(originalCommission, commission.toCents("666.67"), subtotal);
  const final = commission.proportionalCommissionReversal(originalCommission, subtotal, subtotal);
  assert.equal(commission.centsText(first), "33.33");
  assert.equal(commission.centsText(secondCumulative - first), "33.34");
  assert.equal(commission.centsText(final - secondCumulative), "33.33");
  assert.equal(commission.centsText(final), "100.00");
  assert.throws(() => commission.proportionalCommissionReversal(originalCommission, commission.toCents("1000.01"), subtotal), RangeError);
});

test("money and rate parsers reject malformed and out-of-range input", () => {
  for (const value of ["-1.00", "1.234", "1e2", "NaN", 12.5]) assert.throws(() => commission.toCents(value));
  for (const value of ["-1", "100.01", "1.234", "1e2", 10]) assert.throws(() => commission.rateUnits(value));
  assert.equal(commission.rateUnits("100.00"), 10000n);
});

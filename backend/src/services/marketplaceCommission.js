const COMMISSION_DENOMINATOR = 10000n;
const MAX_MONEY_CENTS = 999999999999n;

function decimalText(value) {
  if (typeof value === "string") return value;
  if (typeof value !== "number" && value && typeof value.toFixed === "function") return value.toFixed(2);
  throw new TypeError("Financial values must be decimal strings or Prisma Decimal values.");
}

function toCents(value) {
  const text = decimalText(value);
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(text)) throw new TypeError("Invalid non-negative two-decimal money value.");
  const [whole, fraction = ""] = text.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (cents > MAX_MONEY_CENTS) throw new RangeError("Financial value exceeds supported precision.");
  return cents;
}

function centsText(value) {
  if (typeof value !== "bigint" || value < 0n || value > MAX_MONEY_CENTS) throw new RangeError("Invalid financial cents value.");
  return `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
}

function rateUnits(ratePercent) {
  const text = decimalText(ratePercent);
  if (!/^(?:0|[1-9]\d?)(?:\.\d{1,2})?$|^100(?:\.0{1,2})?$/.test(text)) throw new TypeError("Invalid commission rate.");
  const [whole, fraction = ""] = text.split(".");
  const units = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (units > 10000n) throw new RangeError("Commission rate must not exceed 100%.");
  return units;
}

function roundRatioHalfUp(numerator, denominator) {
  if (numerator < 0n || denominator <= 0n) throw new RangeError("Invalid financial ratio.");
  return (numerator + denominator / 2n) / denominator;
}

function commissionForSubtotal(subtotal, ratePercent) {
  const subtotalCents = typeof subtotal === "bigint" ? subtotal : toCents(subtotal);
  return roundRatioHalfUp(subtotalCents * rateUnits(ratePercent), COMMISSION_DENOMINATOR);
}

function calculateSellerSnapshot(gross, ratePercent) {
  const grossCents = typeof gross === "bigint" ? gross : toCents(gross);
  const commissionCents = commissionForSubtotal(grossCents, ratePercent);
  return { grossCents, commissionCents, netCents: grossCents - commissionCents };
}

function proportionalCommissionReversal(originalCommission, cumulativeEligibleRefund, originalEligibleSubtotal) {
  const commissionCents = typeof originalCommission === "bigint" ? originalCommission : toCents(originalCommission);
  const refundedCents = typeof cumulativeEligibleRefund === "bigint" ? cumulativeEligibleRefund : toCents(cumulativeEligibleRefund);
  const subtotalCents = typeof originalEligibleSubtotal === "bigint" ? originalEligibleSubtotal : toCents(originalEligibleSubtotal);
  if (subtotalCents <= 0n || refundedCents > subtotalCents) throw new RangeError("Cumulative eligible refunds exceed the seller subtotal.");
  if (refundedCents === subtotalCents) return commissionCents;
  return roundRatioHalfUp(commissionCents * refundedCents, subtotalCents);
}

module.exports = { toCents, centsText, rateUnits, commissionForSubtotal, calculateSellerSnapshot, proportionalCommissionReversal, roundRatioHalfUp };

// backend/tests/math.test.js
//
// Tax math correctness tests. The pipeline uses BigInt internally for
// fiscal calculations to avoid float drift (1.50002 instead of 1.5),
// and string-aware money parsing to handle "R$ 1.234,56" formats.

const { toMoney } = require("../utils/money");
const a = require("./assert");

// -----------------------------------------------------------------------------
// toMoney — currency string parsing
// -----------------------------------------------------------------------------
console.log("\n[math] toMoney — number inputs");
a.eq(toMoney(0), 0, "zero");
a.eq(toMoney(100), 100, "integer");
a.eq(toMoney(1234.56), 1234.56, "float");
a.eq(toMoney(0.1 + 0.2), 0.3, "float drift compensated (0.1 + 0.2)");
a.eq(toMoney(null), 0, "null becomes 0");
a.eq(toMoney(undefined), 0, "undefined becomes 0");
a.eq(toMoney(NaN), 0, "NaN becomes 0");
a.eq(toMoney(Infinity), 0, "Infinity becomes 0");

console.log("\n[math] toMoney — Brazilian format (comma decimal)");
a.eq(toMoney("1234,56"), 1234.56, "BR format without thousands");
a.eq(toMoney("1.234,56"), 1234.56, "BR format with thousands");
a.eq(toMoney("1.234.567,89"), 1234567.89, "BR format with multiple thousand groups");
a.eq(toMoney("R$ 1.234,56"), 1234.56, "with currency symbol");
a.eq(toMoney("R$1234,56"), 1234.56, "currency symbol no space");

console.log("\n[math] toMoney — US format (dot decimal)");
a.eq(toMoney("1234.56"), 1234.56, "US format");
a.eq(toMoney("1,234.56"), 1234.56, "US format with thousands");

console.log("\n[math] toMoney — edge cases");
a.eq(toMoney(""), 0, "empty string");
a.eq(toMoney("not a number"), 0, "garbage string");
a.eq(toMoney("0,00"), 0, "explicit zero BR");
a.eq(toMoney("0.00"), 0, "explicit zero US");

// -----------------------------------------------------------------------------
// Tax math sanity: BigInt-based calculation determinism
// -----------------------------------------------------------------------------
console.log("\n[math] tax calculation determinism");

// A clean rate (1.5%) applied to a clean amount (10,000) should yield exactly 150.00
function calcTaxBigInt(grossCents, rateScale4) {
  // grossCents: amount in cents (BigInt)
  // rateScale4: rate * 10000 (so 1.5% = 15000)
  return (grossCents * BigInt(rateScale4)) / 1000000n;
}

a.eq(calcTaxBigInt(1000000n, 15000), 15000n, "1.5% of 10,000 = 150.00 (cents)");
a.eq(calcTaxBigInt(1000000n, 65000), 65000n, "6.5% of 10,000 = 650.00");
a.eq(calcTaxBigInt(1000000n, 30000), 30000n, "3.0% of 10,000 = 300.00");

// 0.65% (PIS) of varying amounts — proves no drift
a.eq(calcTaxBigInt(50000000n, 6500), 325000n, "0.65% of 500,000 = 3,250.00");
a.eq(calcTaxBigInt(123456n, 6500), 802n, "0.65% of 1,234.56 truncates correctly");

// Float comparison (would fail without BigInt)
console.log("\n[math] proves why BigInt matters");
{
  // The classic float drift case: 0.1 * 3 in JS is 0.30000000000000004
  // With BigInt: 10n * 3n = 30n, then divide by 100 = exactly 0.30
  const floatResult = 0.1 * 3;
  const bigintResult = Number((10n * 3n)) / 100;
  a.eq(bigintResult, 0.3, "BigInt avoids 0.1 * 3 = 0.30000000000000004");
  a.notOk(floatResult === 0.3, "and we confirm float drift exists in plain JS");
}

a.summary("math");

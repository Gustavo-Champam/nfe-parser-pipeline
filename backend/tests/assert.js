// backend/tests/assert.js
//
// Tiny assertion helper used by all test suites.
// Keeps stats (passed/failed) for the suite and prints a summary at the end.

let passed = 0;
let failed = 0;
const failures = [];

function eq(actual, expected, label) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    failures.push({ label, actual, expected });
    console.error(`  ✗ ${label}\n      expected: ${JSON.stringify(expected)}\n      actual:   ${JSON.stringify(actual)}`);
  }
}

function near(actual, expected, label, tolerance = 0.01) {
  const diff = Math.abs(Number(actual) - Number(expected));
  if (diff <= tolerance) {
    passed++;
  } else {
    failed++;
    failures.push({ label, actual, expected, diff });
    console.error(`  ✗ ${label}\n      expected: ~${expected} (±${tolerance})\n      actual:   ${actual} (diff ${diff})`);
  }
}

function ok(value, label) {
  if (value) {
    passed++;
  } else {
    failed++;
    failures.push({ label, value });
    console.error(`  ✗ ${label} — falsy value: ${JSON.stringify(value)}`);
  }
}

function notOk(value, label) {
  if (!value) {
    passed++;
  } else {
    failed++;
    failures.push({ label, value });
    console.error(`  ✗ ${label} — expected falsy, got: ${JSON.stringify(value)}`);
  }
}

function throws(fn, label) {
  try {
    fn();
    failed++;
    failures.push({ label });
    console.error(`  ✗ ${label} — expected throw, but no error was thrown`);
  } catch {
    passed++;
  }
}

function summary(suiteName) {
  const total = passed + failed;
  console.log(`\n[${suiteName}] Passed: ${passed}/${total}, Failed: ${failed}`);
  if (failed > 0) process.exit(1);
}

module.exports = { eq, near, ok, notOk, throws, summary };

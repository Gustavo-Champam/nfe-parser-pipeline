// backend/tests/runAll.js
//
// Lightweight test runner — runs all *.test.js files in this directory
// sequentially and aggregates results.
//
// Each test file is expected to:
//   - Run its asserts on require/import
//   - Print "Passed: N" and "Failed: N" lines
//   - Exit with code 0 if all passed, non-zero otherwise

const path = require("path");
const { spawnSync } = require("child_process");
const fs = require("fs");

const TESTS_DIR = __dirname;
const files = fs
  .readdirSync(TESTS_DIR)
  .filter((f) => f.endsWith(".test.js"))
  .sort();

let totalPassed = 0;
let totalFailed = 0;
const failedSuites = [];

console.log(`\nRunning ${files.length} test suite(s)...\n`);

for (const file of files) {
  const fullPath = path.join(TESTS_DIR, file);
  console.log(`--- ${file} ---`);

  const result = spawnSync("node", [fullPath], {
    stdio: "inherit",
    env: { ...process.env, NODE_ENV: "test" },
  });

  if (result.status !== 0) {
    failedSuites.push(file);
    totalFailed++;
  } else {
    totalPassed++;
  }
  console.log("");
}

console.log("=".repeat(60));
console.log(`Suites passed: ${totalPassed}/${files.length}`);
if (failedSuites.length) {
  console.log(`Failed suites: ${failedSuites.join(", ")}`);
  process.exit(1);
}
console.log("All test suites passed.");
process.exit(0);

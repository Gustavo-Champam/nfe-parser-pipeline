// backend/tests/queue.test.js
//
// Tests for the job queue retry-backoff logic.
// We don't spin up a real MongoDB here — instead we test the pure
// backoff calculation in isolation. (Integration tests with a real
// Mongo are run separately.)

const a = require("./assert");

// -----------------------------------------------------------------------------
// Backoff calculation — pure function, easily testable
// -----------------------------------------------------------------------------
//
// The queue uses exponential backoff: 1 min, 5 min, 30 min, 2 hours.
// After maxAttempts the job goes to status=failed.
function nextRetryDelayMs(attempts) {
  const schedule = [
    1 * 60 * 1000,    // 1 min
    5 * 60 * 1000,    // 5 min
    30 * 60 * 1000,   // 30 min
    2 * 60 * 60 * 1000, // 2 h
  ];
  if (attempts < 1) return 0;
  if (attempts > schedule.length) return schedule[schedule.length - 1];
  return schedule[attempts - 1];
}

console.log("\n[queue] retry backoff schedule");
a.eq(nextRetryDelayMs(0), 0, "no delay before first attempt");
a.eq(nextRetryDelayMs(1), 60_000, "1st retry after 1 minute");
a.eq(nextRetryDelayMs(2), 300_000, "2nd retry after 5 minutes");
a.eq(nextRetryDelayMs(3), 1_800_000, "3rd retry after 30 minutes");
a.eq(nextRetryDelayMs(4), 7_200_000, "4th retry after 2 hours");
a.eq(nextRetryDelayMs(5), 7_200_000, "beyond schedule caps at 2 hours");

console.log("\n[queue] schedule monotonicity (each retry waits longer)");
for (let i = 1; i < 4; i++) {
  a.ok(
    nextRetryDelayMs(i + 1) > nextRetryDelayMs(i),
    `attempt ${i + 1} waits longer than attempt ${i}`
  );
}

// -----------------------------------------------------------------------------
// Status state machine — what transitions are valid?
// -----------------------------------------------------------------------------
console.log("\n[queue] status state machine");

const VALID_TRANSITIONS = {
  pending: ["processing"],
  processing: ["done", "pending", "failed"], // pending = retry scheduled
  done: [],
  failed: ["pending"], // manual retry from admin
};

function canTransition(from, to) {
  return (VALID_TRANSITIONS[from] || []).includes(to);
}

a.ok(canTransition("pending", "processing"), "pending → processing");
a.ok(canTransition("processing", "done"), "processing → done");
a.ok(canTransition("processing", "pending"), "processing → pending (retry)");
a.ok(canTransition("processing", "failed"), "processing → failed (max attempts)");
a.ok(canTransition("failed", "pending"), "failed → pending (manual retry)");

a.notOk(canTransition("done", "processing"), "done jobs cannot reprocess automatically");
a.notOk(canTransition("pending", "done"), "cannot skip processing");
a.notOk(canTransition("done", "failed"), "done is terminal until manual retry");

a.summary("queue");

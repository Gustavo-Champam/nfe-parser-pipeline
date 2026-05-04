# MongoDB-backed job queue

A persistent, atomic, retry-with-backoff job queue built on a single
MongoDB collection. No Redis, no BullMQ, no extra infrastructure.

## Why not Redis + BullMQ?

BullMQ is a great library, but adopting it means:

- Running a Redis instance (extra hosting cost, extra failure mode).
- A second source of truth that has to stay consistent with the primary
  database (Mongo, in this case).
- Extra latency for cross-store coordination.
- Operational complexity at deploy time (Redis persistence config, eviction
  policy, backup strategy).

For this system's load (low thousands of jobs per day, each taking 1-30
seconds), Mongo is more than fast enough, and the queue benefits from being
in the same database as the documents themselves: the audit trail of "what
job ran on what document" is just a JOIN-equivalent query.

## Schema

```js
const JobSchema = new mongoose.Schema({
  type:        { type: String, required: true, index: true },
  payload:     { type: Object, default: {} },
  status:      { type: String, default: "pending", index: true },
  attempts:    { type: Number, default: 0 },
  maxAttempts: { type: Number, default: 4 },
  nextRunAt:   { type: Date, default: () => new Date(), index: true },
  startedAt:   { type: Date, default: null },
  finishedAt:  { type: Date, default: null },
  lastError:   { type: String, default: null },
  result:      { type: Object, default: null },
}, { timestamps: true });
```

The compound query `{ status: "pending", nextRunAt: { $lte: now } }` hits
two indexes and returns instantly even with millions of historical jobs.

## States

```
       enqueue()
          │
          ▼
      ┌────────┐
      │pending │◄───┐
      └────┬───┘    │
           │        │
   atomic claim    backoff retry
           │        │
           ▼        │
      ┌──────────┐  │
      │processing├──┘ (failed, attempts < maxAttempts)
      └────┬─────┘
           │
       success
           │
           ▼
      ┌────────┐
      │  done  │   (terminal, kept for audit)
      └────────┘

      processing ──── failed ────► failed (terminal until manual retry)
                  attempts ≥ max
```

Manual retry from admin: `failed → pending`.

## Atomic claim

```js
const job = await Job.findOneAndUpdate(
  { status: "pending", nextRunAt: { $lte: new Date() } },
  { $set: { status: "processing", startedAt: new Date() }, $inc: { attempts: 1 } },
  { sort: { nextRunAt: 1 }, new: true }
);
```

`findOneAndUpdate` is atomic in MongoDB, so two workers running
concurrently will never claim the same job. If you scale to 10 workers,
each `findOneAndUpdate` returns a different document (or `null`, meaning
the queue is empty).

## Exponential backoff

```js
const RETRY_SCHEDULE_MS = [
  1 * 60_000,        //  1 min — transient network hiccup
  5 * 60_000,        //  5 min — short ERP outage
  30 * 60_000,       // 30 min — longer ERP outage
  2 * 60 * 60_000,   //  2 hr  — give the ERP team time to react
];
```

Each schedule slot is roughly **5x** the previous one, which is the
standard "thundering herd avoidance" multiplier used by AWS SDK, Stripe,
etc. After 4 attempts (~2.5 hours total), the job is marked `failed` and
sits there for an admin to investigate.

## Stale-job recovery

If a worker crashes mid-job, the job is stuck in `processing`. On boot,
`recoverStaleJobs()` runs:

```js
await Job.updateMany(
  { status: "processing", startedAt: { $lt: new Date(Date.now() - 10 * 60_000) } },
  { $set: { status: "pending", nextRunAt: new Date() }, $unset: { startedAt: "" } }
);
```

10 minutes is a reasonable cutoff: any legitimate job longer than that
should be split into smaller jobs.

## Handler registry

Job handlers register themselves into a single map:

```js
// lib/queue/handlers.js
const HANDLERS = new Map();

function register(type, handler) {
  HANDLERS.set(type, handler);
}

register("send-to-erp", async (payload, job) => {
  const doc = await Document.findById(payload.documentId);
  return await erpClient.postInclusaoParcela(doc);
});

register("retry-failed-24h", async () => {
  const failed = await Document.find({
    status: "error",
    createdAt: { $gte: new Date(Date.now() - 24 * 3600_000) }
  });
  for (const d of failed) await enqueue({ type: "send-to-erp", payload: { documentId: d._id }});
});
```

The worker loop just looks up the handler by `type` and calls it.

## Observability

Every job carries a request ID from the originating HTTP request, so you
can grep the logs for one ID and see:

1. The HTTP request that triggered enqueue.
2. The worker pickup.
3. The handler execution.
4. The ERP call.
5. The response that came back.

This makes debugging "this one document didn't post" a 30-second task
instead of a 30-minute log archaeology session.

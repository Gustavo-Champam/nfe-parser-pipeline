// backend/lib/queue/jobQueue.js
//
// Fila de jobs em MongoDB (sem Redis/BullMQ).
//
// Vantagens desta abordagem:
//   - Zero infraestrutura nova (reusa o Mongo que já temos)
//   - Persistente por natureza (sobrevive a restart do servidor)
//   - Visibilidade: consultável via Mongo Compass se der problema
//   - TTL automático via timestamps
//
// Como funciona:
//   1. enqueue({ type, payload }) → cria job com status=pending
//   2. Worker consome com findOneAndUpdate (atomic) → status=processing
//   3. Handler roda o job, atualiza status=done ou retryAfter (se falhou)
//   4. Retry backoff: 1min, 5min, 30min, 2h (até maxAttempts)
//   5. Depois de maxAttempts, status=failed (fica pra revisão manual)

const mongoose = require("mongoose");

const JobSchema = new mongoose.Schema({
  type:        { type: String, required: true, index: true }, // "enviar-externalErp", "reprocessar", etc
  payload:     { type: Object, default: {} },
  status:      { type: String, default: "pending", index: true }, // pending|processing|done|failed
  attempts:    { type: Number, default: 0 },
  maxAttempts: { type: Number, default: 4 },
  nextRunAt:   { type: Date, default: () => new Date(), index: true },
  startedAt:   { type: Date, default: null },
  finishedAt:  { type: Date, default: null },
  lastError:   { type: String, default: null },
  result:      { type: Object, default: null },
  notaId:      { type: String, default: null, index: true }, // link pra nota (se aplicável)
  lockedBy:    { type: String, default: null }, // id do worker que pegou
}, { timestamps: true });

JobSchema.index({ status: 1, nextRunAt: 1 }); // worker query principal

const Job = mongoose.models.Job || mongoose.model("Job", JobSchema, "jobs");

// ============================================================
// Enqueue
// ============================================================

async function enqueue({ type, payload = {}, notaId = null, delayMs = 0, maxAttempts = 4 }) {
  if (!type) throw new Error("enqueue: type é obrigatório");
  const nextRunAt = new Date(Date.now() + delayMs);
  const job = await Job.create({
    type,
    payload,
    notaId,
    maxAttempts,
    nextRunAt,
  });
  return job;
}

// ============================================================
// Worker loop
// ============================================================

const HANDLERS = {}; // type → async (job, context) => result

function registerHandler(type, fn) {
  if (typeof fn !== "function") throw new Error("handler deve ser função");
  HANDLERS[type] = fn;
}

const WORKER_ID = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const POLL_INTERVAL_MS = 5000;
const BACKOFF_SEQ_MS = [60 * 1000, 5 * 60 * 1000, 30 * 60 * 1000, 2 * 60 * 60 * 1000]; // 1m, 5m, 30m, 2h

let workerRunning = false;

async function processOne() {
  const now = new Date();
  // findOneAndUpdate atomic: pega um job pending com nextRunAt <= agora
  const job = await Job.findOneAndUpdate(
    { status: "pending", nextRunAt: { $lte: now } },
    {
      $set: {
        status: "processing",
        startedAt: now,
        lockedBy: WORKER_ID,
      },
      $inc: { attempts: 1 },
    },
    { new: true, sort: { nextRunAt: 1 } }
  );

  if (!job) return false;

  const handler = HANDLERS[job.type];
  if (!handler) {
    // Tipo desconhecido — marca como failed pra não ficar reprocessando
    job.status = "failed";
    job.finishedAt = new Date();
    job.lastError = `handler não registrado para tipo "${job.type}"`;
    await job.save();
    return true;
  }

  try {
    const result = await handler(job, { Job });
    job.status = "done";
    job.result = result || null;
    job.finishedAt = new Date();
    await job.save();
  } catch (e) {
    const erroMsg = String(e?.message || e).slice(0, 500);
    const isFatal = e?.fatal === true; // handler pode lançar { fatal: true } pra não tentar de novo

    if (isFatal || job.attempts >= job.maxAttempts) {
      job.status = "failed";
      job.finishedAt = new Date();
      job.lastError = erroMsg;
    } else {
      // Re-schedule com backoff
      const idx = Math.min(job.attempts - 1, BACKOFF_SEQ_MS.length - 1);
      const delay = BACKOFF_SEQ_MS[idx];
      job.status = "pending";
      job.nextRunAt = new Date(Date.now() + delay);
      job.lastError = erroMsg;
      job.lockedBy = null;
    }
    await job.save();
  }
  return true;
}

async function workerLoop() {
  if (workerRunning) return;
  workerRunning = true;
  console.log(`[jobQueue] worker ${WORKER_ID} iniciado`);

  while (workerRunning) {
    try {
      let processed = true;
      while (processed) {
        processed = await processOne();
      }
    } catch (e) {
      console.error("[jobQueue] erro no worker loop:", e.message);
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

function stopWorker() {
  workerRunning = false;
}

// ============================================================
// Recovery: jobs travados em "processing" há mais de 10 min
// são reenfileirados. Protege contra crashes de worker.
// ============================================================

async function recoverStaleJobs() {
  const cutoff = new Date(Date.now() - 10 * 60 * 1000);
  const result = await Job.updateMany(
    { status: "processing", startedAt: { $lt: cutoff } },
    {
      $set: {
        status: "pending",
        nextRunAt: new Date(),
        lockedBy: null,
      },
    }
  );
  if (result.modifiedCount > 0) {
    console.log(`[jobQueue] recuperou ${result.modifiedCount} jobs travados`);
  }
}

// ============================================================
// Consultas úteis
// ============================================================

async function getJobStats() {
  const counts = await Job.aggregate([
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]);
  const out = { pending: 0, processing: 0, done: 0, failed: 0 };
  for (const c of counts) out[c._id] = c.count;
  return out;
}

async function getJobsByNota(notaId) {
  return Job.find({ notaId }).sort({ createdAt: -1 }).limit(20).lean();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = {
  Job,
  enqueue,
  registerHandler,
  workerLoop,
  stopWorker,
  recoverStaleJobs,
  getJobStats,
  getJobsByNota,
};

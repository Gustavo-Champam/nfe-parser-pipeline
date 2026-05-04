// backend/routes/admin.js
//
// Rotas administrativas para observabilidade.
//
// Endpoints:
//   GET  /api/admin/health              → healthcheck completo (mongo, externalErp, ai)
//   GET  /api/admin/jobs/stats          → contagem de jobs por status
//   GET  /api/admin/jobs/:id            → detalhe de um job
//   GET  /api/admin/nota/:id/jobs       → jobs relacionados a uma nota
//   GET  /api/admin/metrics             → métricas gerais (últimos 30 dias)

const express = require("express");
const mongoose = require("mongoose");
const Nota = require("../models/Document");
const { Job, getJobStats, getJobsByNota } = require("../lib/queue/jobQueue");
const requireAuth = require("../middleware/auth");

const router = express.Router();

// ============================================================
// GET /api/admin/health
// ============================================================
router.get("/health", async (_req, res) => {
  const status = {
    ok: true,
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    checks: {},
  };

  // Mongo
  try {
    const state = mongoose.connection.readyState;
    status.checks.mongo = {
      ok: state === 1,
      readyState: state, // 0=disconnected, 1=connected, 2=connecting, 3=disconnecting
    };
    if (state !== 1) status.ok = false;
  } catch (e) {
    status.checks.mongo = { ok: false, error: e.message };
    status.ok = false;
  }

  // Job queue
  try {
    const jobStats = await getJobStats();
    status.checks.queue = {
      ok: true,
      ...jobStats,
    };
  } catch (e) {
    status.checks.queue = { ok: false, error: e.message };
  }

  // Env vars críticas
  const envRequired = ["ERP_USER", "ERP_PWD", "MONGO_URI"];
  const envMissing = envRequired.filter((k) => !process.env[k]);
  status.checks.env = {
    ok: envMissing.length === 0,
    missing: envMissing,
  };
  if (envMissing.length > 0) status.ok = false;

  res.status(status.ok ? 200 : 503).json(status);
});

// ============================================================
// GET /api/admin/jobs/stats (autenticado)
// ============================================================
router.get("/jobs/stats", requireAuth, async (_req, res) => {
  try {
    const stats = await getJobStats();
    // Últimas 24h
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const last24h = await Job.aggregate([
      { $match: { createdAt: { $gte: cutoff } } },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]);
    const last24hObj = {};
    for (const x of last24h) last24hObj[x._id] = x.count;

    res.json({
      current: stats,
      last24h: last24hObj,
    });
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// ============================================================
// GET /api/admin/jobs/:id
// ============================================================
router.get("/jobs/:id", requireAuth, async (req, res) => {
  try {
    const job = await Job.findById(req.params.id).lean();
    if (!job) return res.status(404).json({ erro: "job não encontrado" });
    res.json(job);
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// ============================================================
// GET /api/admin/nota/:id/jobs
// ============================================================
router.get("/nota/:id/jobs", requireAuth, async (req, res) => {
  try {
    const jobs = await getJobsByNota(req.params.id);
    res.json(jobs);
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

// ============================================================
// GET /api/admin/metrics
// ============================================================
router.get("/metrics", requireAuth, async (_req, res) => {
  try {
    const cutoff30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const [byStatus, totalRetido, porDia] = await Promise.all([
      Nota.aggregate([
        { $match: { createdAt: { $gte: cutoff30 } } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      Nota.aggregate([
        { $match: { createdAt: { $gte: cutoff30 } } },
        {
          $group: {
            _id: null,
            totalBruto: { $sum: "$resumo.valor" },
            totalRetido: { $sum: "$resumo.retencoesTotal" },
          },
        },
      ]),
      Nota.aggregate([
        { $match: { createdAt: { $gte: cutoff30 } } },
        {
          $group: {
            _id: {
              $dateToString: { format: "%Y-%m-%d", date: "$createdAt" },
            },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
    ]);

    res.json({
      periodoDias: 30,
      statusCounts: byStatus.reduce((a, c) => {
        a[c._id || "sem-status"] = c.count;
        return a;
      }, {}),
      totais: totalRetido[0] || { totalBruto: 0, totalRetido: 0 },
      porDia: porDia.map((d) => ({ dia: d._id, count: d.count })),
    });
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

module.exports = router;

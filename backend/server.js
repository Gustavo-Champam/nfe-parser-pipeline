// backend/server.js
const path = require("path");
const fs = require("fs");

// Load .env from backend/.env or project root
const envBackend = path.join(__dirname, ".env");
const envRoot = path.join(__dirname, "..", ".env");
const envPath = fs.existsSync(envBackend) ? envBackend : envRoot;
require("dotenv").config({ path: envPath });

const express = require("express");
const cors = require("cors");
const morgan = require("morgan");

const app = express();

// CORS — the cors() middleware handles OPTIONS preflight automatically,
// so no separate app.options() route is needed (and using app.options("*", ...)
// breaks Express 5's stricter path matcher).
app.use(
  cors({
    origin: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

// Standard middlewares
app.use(require("./middleware/requestId"));
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan("dev"));

// ----------------------------------------------------------------------------
// Demo mode: parsing-only, no DB required
// ----------------------------------------------------------------------------
// The /api/demo/* routes work standalone — anyone can clone the repo,
// `npm install`, run the server, and try the parser without setting up Mongo.
app.use("/api/demo", require("./routes/demo"));

// Serve the static frontend demo page from /frontend
const FRONTEND_DIR = path.join(__dirname, "..", "frontend");
if (fs.existsSync(FRONTEND_DIR)) {
  app.use(express.static(FRONTEND_DIR));
}

// ----------------------------------------------------------------------------
// Full mode: requires MongoDB connection
// ----------------------------------------------------------------------------
// These routes power the full pipeline (auth, persistence, queue, ERP forwarding).
// If MONGO_URI is not set, the server still boots but these routes return 503.
async function bootFullMode() {
  if (!process.env.MONGO_URI) {
    console.log("[server] MONGO_URI not set — running in demo-only mode");
    console.log("[server] Set MONGO_URI in .env to enable full pipeline (auth, queue, ERP)");
    app.use("/api/auth", notAvailable);
    app.use("/api/document", notAvailable);
    app.use("/api/admin", notAvailable);
    app.use("/api/export", notAvailable);
    app.use("/api/supplier", notAvailable);
    return;
  }

  const { connectMongo } = require("./utils/db");
  const startGarbageCollector = require("./utils/garbageCollector");

  try {
    await connectMongo();
    console.log("[db] MongoDB connected");
  } catch (err) {
    console.error("[db] Mongo connection failed:", err?.message || err);
    console.log("[server] continuing in demo-only mode");
    return;
  }

  // Full routes (require DB)
  app.use("/api/auth", require("./routes/auth"));
  app.use("/api/document", require("./routes/document"));
  app.use("/api/document", require("./routes/reprocess"));
  app.use("/api/document", require("./routes/manual"));
  app.use("/api/document", require("./routes/audit"));
  app.use("/api/admin", require("./routes/admin"));
  app.use("/api/export", require("./routes/export"));
  app.use("/api/supplier", require("./routes/supplier"));

  // Background workers
  require("./lib/queue/handlers");
  startGarbageCollector();
  const { workerLoop, recoverStaleJobs, enqueue } = require("./lib/queue/jobQueue");
  recoverStaleJobs().catch((e) => console.error("[queue] recovery failed:", e.message));
  workerLoop().catch((e) => console.error("[queue] worker crashed:", e.message));
  setInterval(() => {
    enqueue({ type: "retry-failed-24h", maxAttempts: 1 }).catch(() => {});
  }, 60 * 60 * 1000);
}

function notAvailable(_req, res) {
  res.status(503).json({
    error: "db_required",
    message: "This route requires a MongoDB connection. Set MONGO_URI in .env to enable.",
    demo_url: "/api/demo/parse",
  });
}

// Health check
app.get("/health", (_req, res) =>
  res.json({
    ok: true,
    ts: Date.now(),
    mode: process.env.MONGO_URI ? "full" : "demo-only",
  })
);

// Central error handler (must be last route registered)
// Note: we register it after async boot so routes added there are caught too.
function registerErrorHandler() {
  app.use(require("./middleware/errorHandler"));
}

const PORT = process.env.PORT || 3011;
bootFullMode().finally(() => {
  registerErrorHandler();
  app.listen(PORT, () => {
    console.log(`[server] listening on http://localhost:${PORT}`);
    console.log(`[server] open http://localhost:${PORT}/ to use the demo UI`);
  });
});

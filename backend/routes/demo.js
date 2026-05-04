// backend/routes/demo.js
//
// Standalone demo route — accepts an XML upload (or URL to a fixture),
// runs it through the parser dispatcher, and returns the canonical doc.
// Does NOT require authentication or MongoDB. Used by frontend/index.html.
//
// This exists so anyone can clone the repo, `npm install`, `node server.js`,
// and immediately try the parser without having to set up Mongo or create
// a user account.

const express = require("express");
const router = express.Router();
const multer = require("multer");
const path = require("path");
const fs = require("fs");

const { parseFiscalDocument, detectFormat } = require("../lib/parsers");

// In-memory storage (no disk writes — demo is stateless)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
});

/**
 * POST /api/demo/parse
 * Accepts: multipart/form-data with field "file" (XML)
 *      OR: application/json with body { xml: "<?xml ..." }
 * Returns: { format, doc, timing }
 */
router.post("/parse", upload.single("file"), async (req, res) => {
  const t0 = Date.now();
  try {
    let xml;

    if (req.file) {
      xml = req.file.buffer.toString("utf8");
    } else if (req.body && typeof req.body.xml === "string") {
      xml = req.body.xml;
    } else {
      return res.status(400).json({
        error: "no_input",
        hint: "POST a file in 'file' (multipart) or 'xml' (JSON body)",
      });
    }

    if (!xml.trim()) {
      return res.status(400).json({ error: "empty_input" });
    }

    const format = detectFormat(xml);
    const doc = parseFiscalDocument(xml);
    const elapsedMs = Date.now() - t0;

    res.json({
      ok: true,
      format,
      timing: { elapsedMs },
      doc,
    });
  } catch (err) {
    res.status(500).json({
      error: "parse_failed",
      message: String(err?.message || err),
    });
  }
});

/**
 * GET /api/demo/fixtures
 * Lists the synthetic XML fixtures bundled with the repo.
 */
router.get("/fixtures", (_req, res) => {
  const fixturesDir = path.join(__dirname, "..", "tests", "fixtures");
  try {
    const files = fs
      .readdirSync(fixturesDir)
      .filter((f) => f.endsWith(".xml"))
      .map((name) => {
        const full = path.join(fixturesDir, name);
        const stat = fs.statSync(full);
        return {
          name,
          size: stat.size,
          url: `/api/demo/fixtures/${name}`,
        };
      });
    res.json({ fixtures: files });
  } catch (err) {
    res.status(500).json({ error: "fixtures_unavailable", message: String(err.message) });
  }
});

/**
 * GET /api/demo/fixtures/:name
 * Returns the raw XML of a specific fixture (for the frontend to display
 * the source alongside the parsed output).
 */
router.get("/fixtures/:name", (req, res) => {
  const safe = path.basename(req.params.name);
  const full = path.join(__dirname, "..", "tests", "fixtures", safe);
  if (!full.endsWith(".xml") || !fs.existsSync(full)) {
    return res.status(404).json({ error: "not_found" });
  }
  res.type("application/xml").sendFile(full);
});

module.exports = router;

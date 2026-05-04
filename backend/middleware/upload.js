const multer = require("multer");
const path = require("path");
const fs = require("fs");

const dir = path.join(__dirname, "..", "uploads");
fs.mkdirSync(dir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, dir),
  filename: (_, file, cb) => {
    const ext = path.extname(file.originalname || "");
    const base = (file.originalname || "file").replace(/[^\w\-.]+/g, "_").slice(0,50);
    cb(null, `${Date.now()}-${Math.round(Math.random()*1e9)}-${base}${ext}`);
  }
});

const upload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 } });

// aceita .any() e helpers
function any(req, res, next) { return upload.any()(req, res, next); }
any.single = (field) => upload.single(field);
any.array  = (field, max) => upload.array(field, max);
any.singleArquivo = upload.single("arquivo");
any.singleNota    = upload.single("nota");

module.exports = any;

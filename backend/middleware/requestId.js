// backend/middleware/requestId.js
//
// Adiciona um X-Request-Id em cada requisição.
// Útil pra rastrear uma ação específica nos logs quando acontece problema.
//
// Uso:
//   - Cliente pode enviar X-Request-Id no header (se já tem seu próprio)
//   - Se não enviar, geramos um UUID v4 short (12 chars)
//   - req.id fica acessível em todos os middlewares/rotas
//   - Response sempre devolve X-Request-Id
//
// Logs estruturados (lib/logger.js) aceitam { reqId } no contexto pra
// correlacionar linhas de uma mesma requisição.

const crypto = require("crypto");

function shortId() {
  // 12 chars hex ~ 48 bits de entropia, colisão improvável por janela de uso
  return crypto.randomBytes(6).toString("hex");
}

function requestId(req, res, next) {
  const incoming = req.headers["x-request-id"];
  const id = typeof incoming === "string" && /^[a-z0-9-]{6,64}$/i.test(incoming)
    ? incoming
    : shortId();
  req.id = id;
  res.setHeader("X-Request-Id", id);
  next();
}

module.exports = requestId;

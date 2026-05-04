// backend/middleware/rateLimit.js
//
// Rate limiting simples em memória (sem Redis).
//
// Limites:
//   - Upload de nota: 10 req/min por usuário
//   - Envio manual: 20 req/min por usuário
//   - Admin/metrics: 60 req/min (mais leve)
//
// Limitações desta implementação:
//   - Memória local (se rodar mais de 1 instância, cada uma tem seu próprio contador)
//   - Sobrevive a restart? Não. Mas isso é OK pra esse caso — rate limit conservador.
//   - Pra produção com múltiplas instâncias, trocar por Redis depois.

const buckets = new Map();
const CLEANUP_INTERVAL_MS = 60 * 1000;

function cleanup() {
  const now = Date.now();
  for (const [key, bucket] of buckets.entries()) {
    if (bucket.resetAt < now) buckets.delete(key);
  }
}

setInterval(cleanup, CLEANUP_INTERVAL_MS).unref();

function rateLimit({ windowMs = 60000, max = 60, keyFn } = {}) {
  return function (req, res, next) {
    const key = typeof keyFn === "function"
      ? keyFn(req)
      : req.user?.email || req.user?._id || req.ip || "anon";

    const fullKey = `${req.baseUrl || req.path}:${key}`;
    const now = Date.now();
    let bucket = buckets.get(fullKey);

    if (!bucket || bucket.resetAt < now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(fullKey, bucket);
    }

    bucket.count++;

    const remaining = Math.max(0, max - bucket.count);
    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.floor(bucket.resetAt / 1000)));

    if (bucket.count > max) {
      const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
      res.setHeader("Retry-After", String(retryAfter));
      return res.status(429).json({
        erro: "rate limit excedido",
        limite: max,
        janela: windowMs / 1000 + "s",
        tenteNovamenteEm: retryAfter + "s",
      });
    }
    next();
  };
}

module.exports = rateLimit;

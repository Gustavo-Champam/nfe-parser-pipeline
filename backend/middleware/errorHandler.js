// backend/middleware/errorHandler.js
//
// Handler de erro centralizado.
//
// Comportamento:
//   - Logs sempre incluem reqId + stack completo
//   - Resposta ao cliente em dev: { error, details, stack }
//   - Resposta ao cliente em prod: { error, reqId } (não vaza stack)
//   - Respeita err.statusCode se definido (pra 400/404/etc explícitos)
//   - Respeita err.fatal pra destaque nos logs (erros irreparáveis)
//
// Uso: sempre o ÚLTIMO middleware do app, logo antes de app.listen.

const logger = require("../lib/logger");

function errorHandler(err, req, res, _next) {
  const isProd = process.env.NODE_ENV === "production";

  // v9: tradução de erros do multer para mensagens amigáveis ao usuário
  let statusCode = err.statusCode || err.status || 500;
  let mensagem = err.message || "Erro interno";
  let expose = err.expose === true;

  if (err.code === "LIMIT_FILE_SIZE") {
    statusCode = 413;
    mensagem = "Arquivo muito grande. Limite de 15 MB por arquivo.";
    expose = true;
  } else if (err.code === "LIMIT_FILE_COUNT") {
    statusCode = 400;
    mensagem = "Muitos arquivos. Envie no máximo 2 por vez.";
    expose = true;
  } else if (err.code === "LIMIT_UNEXPECTED_FILE") {
    statusCode = 400;
    mensagem = "Campo de arquivo inesperado.";
    expose = true;
  } else if (err.code && err.code.startsWith("LIMIT_")) {
    statusCode = 400;
    mensagem = "Upload inválido: " + err.code;
    expose = true;
  }

  const reqId = req.id || "-";

  const logContext = {
    reqId,
    method: req.method,
    path: req.path,
    statusCode,
    userId: req.user?._id || null,
  };

  if (err.fatal) {
    logger.error("erro FATAL na requisição: " + err.message, {
      ...logContext,
      stack: err.stack,
    });
  } else if (statusCode >= 500) {
    logger.error("erro interno: " + err.message, {
      ...logContext,
      stack: err.stack,
    });
  } else {
    logger.warn("erro de cliente: " + mensagem, logContext);
  }

  // Se já enviou resposta (ex: depois de streaming), não pode reenviar
  if (res.headersSent) return;

  const body = {
    error: expose ? mensagem : (statusCode < 500 ? mensagem : "Erro interno"),
    reqId,
  };

  if (!isProd && statusCode >= 500) {
    body.message = err.message;
    body.stack = err.stack;
  }

  res.status(statusCode).json(body);
}

module.exports = errorHandler;

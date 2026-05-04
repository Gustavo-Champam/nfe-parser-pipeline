// backend/lib/queue/handlers.js
//
// Handlers concretos registrados na fila.
//
// Tipos de job:
//   - "enviar-externalErp": pega payload do banco, envia ao ExternalErp, atualiza nota
//   - "reprocessar-nota": relê o arquivo, extrai de novo, envia (rota antiga)
//   - "reenviar-erros-24h": varre notas em erro das últimas 24h e reenfileira

const { registerHandler } = require("./jobQueue");
const Nota = require("../../models/Document");
const { postInclusaoParcela } = require("../externalErp/client");
const {
  buildExternalErpPayload,
  validatePayload,
} = require("../externalErp/payload");

// ============================================================
// enviar-externalErp
// ============================================================
registerHandler("enviar-externalErp", async (job) => {
  const { notaId } = job.payload;
  if (!notaId) {
    const err = new Error("notaId obrigatório no payload");
    err.fatal = true;
    throw err;
  }

  const nota = await Nota.findById(notaId);
  if (!nota) {
    const err = new Error(`nota ${notaId} não encontrada`);
    err.fatal = true;
    throw err;
  }

  // Se já integrado, não envia de novo (evita duplicidade)
  if (nota.status === "integrado" && !job.payload.force) {
    return { skipped: true, reason: "já integrada no ExternalErp" };
  }

  // Usa payload salvo ou monta agora
  let payload = nota.externalErp?.payload;
  if (!payload) {
    payload = buildExternalErpPayload(nota.dados || {});
    const faltas = validatePayload(payload);
    if (faltas.length > 0) {
      const err = new Error(`payload inválido: ${faltas.join("|")}`);
      err.fatal = true; // não adianta tentar de novo
      throw err;
    }
  }

  nota.status = "enviando";
  nota.externalErp = nota.externalErp || {};
  nota.externalErp.payload = payload;
  nota.externalErp.tentativas = (nota.externalErp.tentativas || 0) + 1;
  await nota.save();

  try {
    const retorno = await postInclusaoParcela(payload);
    nota.externalErp.retorno = retorno;
    nota.externalErp.ultimaConsulta = new Date().toISOString();
    if (retorno?.tokenId) nota.externalErp.tokenId = retorno.tokenId;
    nota.status = retorno?.tokenId ? "enviada" : "erro";
    if (!retorno?.tokenId) {
      nota.externalErp.motivoErro = retorno?.message || retorno?.error || "retorno ExternalErp sem tokenId";
    }
    await nota.save();
    return { tokenId: retorno?.tokenId, status: nota.status };
  } catch (e) {
    nota.externalErp.retorno = { erro: e.message };
    nota.externalErp.motivoErro = e.message;
    // Não salva como "erro" ainda — deixa o retry da fila decidir
    await nota.save();
    throw e; // rejoga pra fila fazer backoff
  }
});

// ============================================================
// reenviar-erros-24h (tarefa periódica)
// ============================================================
registerHandler("reenviar-erros-24h", async (job, { Job }) => {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const notasComErro = await Nota.find({
    status: "erro",
    updatedAt: { $gte: cutoff },
  }).limit(100);

  let enfileiradas = 0;
  for (const n of notasComErro) {
    // Não reenfileira se o motivo do erro é validação (não adianta tentar de novo)
    const motivo = String(n.externalErp?.motivoErro || "").toLowerCase();
    if (motivo.includes("payload inválido") || motivo.includes("validacao")) continue;
    // Não reenfileira se já tentou mais de 3x
    if ((n.externalErp?.tentativas || 0) >= 3) continue;

    await Job.create({
      type: "enviar-externalErp",
      payload: { notaId: String(n._id) },
      notaId: String(n._id),
      status: "pending",
      nextRunAt: new Date(),
      maxAttempts: 2, // menos agressivo pro retry automático
    });
    enfileiradas++;
  }
  return { enfileiradas, totalErros: notasComErro.length };
});

module.exports = {};

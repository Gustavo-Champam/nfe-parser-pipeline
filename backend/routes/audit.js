// backend/routes/audit.js
//
// Rota de auditoria — mostra histórico de alterações manuais nas notas.
//
// Dados vêm de:
//   - nota.dados._dadosAntesEdicao (backup criado na rota manual)
//   - nota.dados._editadoEm, _editadoPor
//   - jobs relacionados à nota

const express = require("express");
const Nota = require("../models/Document");
const { getJobsByNota } = require("../lib/queue/jobQueue");
const requireAuth = require("../middleware/auth");

const router = express.Router();

// ============================================================
// GET /api/nota/:id/auditoria
// Retorna histórico consolidado: edições, envios, jobs
// ============================================================
router.get("/:id/auditoria", requireAuth, async (req, res) => {
  try {
    const nota = await Nota.findById(req.params.id);
    if (!nota) return res.status(404).json({ erro: "nota não encontrada" });

    const eventos = [];

    // Evento de criação
    eventos.push({
      tipo: "criada",
      data: nota.createdAt,
      titulo: "Nota recebida no sistema",
      detalhes: {
        status: "recebida",
        nArquivos: (nota.filesMeta || []).length,
      },
    });

    // Edição manual
    const d = nota.dados || {};
    if (d._editadoManualmente) {
      const antes = d._dadosAntesEdicao || {};
      const diffs = compararDados(antes, d);
      eventos.push({
        tipo: "edicao-manual",
        data: d._editadoEm,
        titulo: "Editada manualmente",
        usuario: d._editadoPor || "desconhecido",
        alteracoes: diffs,
      });
    }

    // Envios ao ExternalErp (via jobs)
    const jobs = await getJobsByNota(req.params.id);
    for (const j of jobs) {
      if (j.type === "enviar-externalErp") {
        eventos.push({
          tipo: "envio-externalErp",
          data: j.finishedAt || j.startedAt || j.createdAt,
          titulo: j.status === "done" ? "Enviada ao ExternalErp com sucesso" :
                  j.status === "failed" ? `Falha ao enviar (${j.attempts} tentativas)` :
                  j.status === "pending" ? "Aguardando envio" :
                  `Envio em andamento (tentativa ${j.attempts})`,
          detalhes: {
            tentativas: j.attempts,
            status: j.status,
            erro: j.lastError,
            tokenId: j.result?.tokenId,
          },
        });
      }
    }

    // Resultado final do ExternalErp
    if (nota.externalErp?.retorno) {
      eventos.push({
        tipo: "retorno-externalErp",
        data: nota.externalErp.ultimaConsulta || nota.updatedAt,
        titulo: nota.externalErp.tokenId ? "ExternalErp confirmou recebimento" : "ExternalErp retornou erro",
        detalhes: {
          tokenId: nota.externalErp.tokenId,
          motivoErro: nota.externalErp.motivoErro,
        },
      });
    }

    // Ordenar por data desc
    eventos.sort((a, b) => new Date(b.data) - new Date(a.data));

    res.json({
      notaId: String(nota._id),
      statusAtual: nota.status,
      totalEventos: eventos.length,
      eventos,
    });
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

/**
 * Compara dados antes/depois e retorna lista de diferenças legíveis.
 */
function compararDados(antes, depois) {
  const camposImportantes = [
    "pessoaCnpjCpf",
    "prestadorCnpj",
    "numeroDocumento",
    "valorNominal",
    "valorLiquido",
    "dataEmissao",
    "dataVencimento",
  ];
  const alteracoes = [];

  for (const campo of camposImportantes) {
    const a = antes[campo];
    const d = depois[campo];
    if (a !== d && !(a == null && d == null)) {
      alteracoes.push({ campo, de: a, para: d });
    }
  }

  // Comparar retenções separadamente (array)
  const retA = antes.retencoesDetalhes || antes.retencoes || [];
  const retD = depois.retencoesDetalhes || depois.retencoes || [];
  if (retA.length !== retD.length) {
    alteracoes.push({ campo: "retencoes", de: `${retA.length} retenções`, para: `${retD.length} retenções` });
  }

  return alteracoes;
}

module.exports = router;

// backend/routes/reprocess.js
//
// Rota de reprocessamento manual (NOVA).
//
// Endpoints:
//   POST /api/nota/:id/reprocessar            → reprocessa UMA nota sem reenviar
//   POST /api/nota/:id/reprocessar-e-enviar   → reprocessa E reenvia ao ExternalErp
//   GET  /api/nota/:id/diff-reprocessar       → mostra o que MUDARIA sem aplicar
//
// Por quê: depois de corrigir bugs de extração de retenções, notas antigas
// continuam no banco com dados ruins. Esta rota relê os arquivos salvos em
// uploads/store/, extrai de novo com os parsers NOVOS, e permite comparar
// antes/depois.
//
// IMPORTANTE:
//   - Nunca reprocessa se a nota já está "concluida" no ExternalErp, a menos
//     que `?force=1` seja passado.
//   - Mantém uma cópia dos `dados` antigos em `dados._antesReprocess`
//     para rollback.

const express = require("express");
const fs = require("fs");
const path = require("path");
const pdfParse = require("pdf-parse");

const { parseFiscalDocument } = require("../lib/parsers");
const { arbitrarComIA } = require("../lib/aiArbiter/arbiter");
const {
  buildExternalErpPayload,
  validatePayload,
} = require("../lib/externalErp/payload");
const { postInclusaoParcela } = require("../lib/externalErp/client");
const {
  sanitizeRetencoes,
  summarizeRetencoes,
  classificarDocumentoFiscal,
} = require("../utils/retencoes");
const { extractFiscalDataFromPdf } = require("../utils/fiscalPdfExtractor");

const Nota = require("../models/Document");
const requireAuth = require("../middleware/auth");

const router = express.Router();

function canonicalToDados(doc) {
  return {
    ...doc,
    pessoaCnpjCpf: doc.prestadorCnpj,
    fornecedorCnpj: doc.prestadorCnpj,
    prestadorCnpj: doc.prestadorCnpj,
    cnpjEmitente: doc.prestadorCnpj,
    cnpjTomador: doc.tomadorCnpj,
    beneficiarioNome: doc.prestadorNome,
    numeroDocumento: doc.numeroDocumento,
    serieDocumento: doc.serieDocumento,
    dataEmissao: doc.dataEmissao
      ? new Date(doc.dataEmissao + "T00:00:00Z").toISOString()
      : null,
    dataVencimento: doc.dataVencimento
      ? new Date(doc.dataVencimento + "T00:00:00Z").toISOString()
      : null,
    valorNominal: doc.valorNominal,
    valorLiquido: doc.valorLiquido,
    valorRetido: doc.valorRetidoTotal,
    valorRetidoTotal: doc.valorRetidoTotal,
    retencoes: doc.retencoes,
    retencoesDetalhes: doc.retencoes,
    listaRetencoes: doc.retencoes,
    issRetido: doc.issRetido ? "1" : "0",
    historico:
      doc.historico ||
      `DOC FISCAL ${doc.prestadorNome || ""} ${doc.numeroDocumento || ""}`.trim(),
    _rawText: doc._rawText,
    _auditoriaParser: doc._auditoria,
  };
}

/**
 * Recarrega os dados da nota a partir dos arquivos em disco.
 * Retorna novo objeto `dados` (não salva no banco).
 */
async function reprocessarNota(nota) {
  const filesMeta = nota.filesMeta || [];
  const xmlMeta = filesMeta.find((f) => f.kind === "xml");
  const pdfMeta = filesMeta.find((f) => f.kind === "pdf");

  if (xmlMeta) {
    const abs = path.isAbsolute(xmlMeta.storedPath)
      ? xmlMeta.storedPath
      : path.join(__dirname, "..", xmlMeta.storedPath);
    if (!fs.existsSync(abs)) {
      throw new Error(
        `Arquivo XML original não encontrado em disco: ${xmlMeta.storedPath}`
      );
    }
    const buf = fs.readFileSync(abs);
    const doc = parseFiscalDocument(buf);

    if (doc.formatoOrigem === "unknown" || doc.formatoOrigem === "erp_layout") {
      throw new Error(
        `XML não reconhecido no reprocess: ${doc._auditoria.warnings.join(" | ")}`
      );
    }

    // Árbitro IA se matemática não fecha
    try {
      await arbitrarComIA(doc);
    } catch (_e) {}

    return canonicalToDados(doc);
  }

  if (pdfMeta) {
    const abs = path.isAbsolute(pdfMeta.storedPath)
      ? pdfMeta.storedPath
      : path.join(__dirname, "..", pdfMeta.storedPath);
    if (!fs.existsSync(abs)) {
      throw new Error("PDF original não encontrado em disco");
    }
    const buf = fs.readFileSync(abs);
    const parsed = await pdfParse(buf);
    const extractedText = parsed.text || "";
    const dados = extractFiscalDataFromPdf({
      text: extractedText,
      fileName: pdfMeta.name || "",
      defaults: {},
    });
    // Normaliza retenções
    const listaSanit = sanitizeRetencoes(dados.retencoesDetalhes || [], {
      valorNominal: Number(dados.valorNominal) || 0,
      valorLiquido: Number(dados.valorLiquido) || 0,
    });
    const resumo = summarizeRetencoes(listaSanit);
    dados.retencoes = listaSanit;
    dados.retencoesDetalhes = listaSanit;
    dados.valorRetido = resumo.total;
    dados.valorRetidoTotal = resumo.total;
    return dados;
  }

  throw new Error("Nota não tem XML nem PDF armazenado — impossível reprocessar");
}

function buildDiff(antes, depois) {
  const listaAntes = antes?.retencoes || antes?.retencoesDetalhes || [];
  const listaDepois = depois?.retencoes || depois?.retencoesDetalhes || [];
  const resumoAntes = summarizeRetencoes(listaAntes);
  const resumoDepois = summarizeRetencoes(listaDepois);

  return {
    antes: {
      valorNominal: Number(antes?.valorNominal) || 0,
      valorLiquido: Number(antes?.valorLiquido) || 0,
      valorRetidoTotal: resumoAntes.total,
      retencoesQuantidade: resumoAntes.quantidade,
      retencoesByCode: resumoAntes.byCode,
      classificacao: antes?.classificacaoFiscal || null,
    },
    depois: {
      valorNominal: Number(depois?.valorNominal) || 0,
      valorLiquido: Number(depois?.valorLiquido) || 0,
      valorRetidoTotal: resumoDepois.total,
      retencoesQuantidade: resumoDepois.quantidade,
      retencoesByCode: resumoDepois.byCode,
      classificacao: depois?.classificacaoFiscal || null,
    },
    mudou: {
      valorNominal:
        Math.abs(
          (Number(antes?.valorNominal) || 0) -
            (Number(depois?.valorNominal) || 0)
        ) > 0.01,
      valorLiquido:
        Math.abs(
          (Number(antes?.valorLiquido) || 0) -
            (Number(depois?.valorLiquido) || 0)
        ) > 0.01,
      valorRetidoTotal:
        Math.abs(resumoAntes.total - resumoDepois.total) > 0.01,
      quantidadeRetencoes: resumoAntes.quantidade !== resumoDepois.quantidade,
    },
  };
}

// ============= ENDPOINTS =============

router.get("/:id/diff-reprocessar", requireAuth, async (req, res) => {
  try {
    const nota = await Nota.findOne({
      _id: req.params.id,
      userId: req.user?.uid,
    }).lean();
    if (!nota)
      return res.status(404).json({ ok: false, error: "Não encontrada" });

    const novosDados = await reprocessarNota(nota);
    const diff = buildDiff(nota.dados, novosDados);
    return res.json({ ok: true, diff });
  } catch (e) {
    return res.status(200).json({
      ok: false,
      error: "Falha ao reprocessar",
      detail: String(e?.message || e),
    });
  }
});

router.post("/:id/reprocessar", requireAuth, async (req, res) => {
  try {
    const nota = await Nota.findOne({
      _id: req.params.id,
      userId: req.user?.uid,
    });
    if (!nota)
      return res.status(404).json({ ok: false, error: "Não encontrada" });

    const force = String(req.query?.force || "").trim() === "1";
    if (nota.status === "concluida" && !force) {
      return res.status(200).json({
        ok: false,
        error: "Nota já concluída. Use ?force=1 para reprocessar mesmo assim.",
      });
    }

    const dadosAntigos = JSON.parse(JSON.stringify(nota.dados || {}));
    const novosDados = await reprocessarNota(nota);

    novosDados._antesReprocess = dadosAntigos;
    novosDados._reprocessadoEm = new Date().toISOString();

    nota.dados = novosDados;

    // Atualiza resumo
    const resumoRet = summarizeRetencoes(novosDados.retencoes || []);
    nota.resumo = {
      ...(nota.resumo || {}),
      valor: Number(novosDados.valorLiquido) || Number(novosDados.valorNominal) || 0,
      lancamento: novosDados.classificacaoFiscal || nota.resumo?.lancamento || "",
      retencoesTotal: resumoRet.total,
      retencoesQtd: resumoRet.quantidade,
    };
    nota.markModified("dados");
    nota.markModified("resumo");

    await nota.save();

    const diff = buildDiff(dadosAntigos, novosDados);
    return res.json({ ok: true, nota: nota.toJSON(), diff });
  } catch (e) {
    return res.status(200).json({
      ok: false,
      error: "Falha ao reprocessar",
      detail: String(e?.message || e),
    });
  }
});

router.post("/:id/reprocessar-e-enviar", requireAuth, async (req, res) => {
  try {
    const nota = await Nota.findOne({
      _id: req.params.id,
      userId: req.user?.uid,
    });
    if (!nota)
      return res.status(404).json({ ok: false, error: "Não encontrada" });

    const dadosAntigos = JSON.parse(JSON.stringify(nota.dados || {}));
    const novosDados = await reprocessarNota(nota);
    novosDados._antesReprocess = dadosAntigos;
    novosDados._reprocessadoEm = new Date().toISOString();

    const payload = buildExternalErpPayload(novosDados);
    const payloadEnvio = JSON.parse(JSON.stringify(payload || {}));
    delete payloadEnvio.__meta;

    const faltas = validatePayload(payload) || [];
    if (faltas.length) {
      nota.dados = novosDados;
      nota.status = "erro";
      nota.externalErp = { payload, retorno: { error: "VALIDACAO", campos: faltas } };
      nota.markModified("dados");
      nota.markModified("externalErp");
      await nota.save();
      return res.json({
        ok: false,
        nota: nota.toJSON(),
        error: "VALIDACAO",
        campos: faltas,
      });
    }

    try {
      const { data } = await postInclusaoParcela(payloadEnvio);
      nota.dados = novosDados;
      nota.status = "enviada";
      nota.externalErp = { payload, retorno: data };
      nota.markModified("dados");
      nota.markModified("externalErp");

      const resumoRet = summarizeRetencoes(novosDados.retencoes || []);
      nota.resumo = {
        ...(nota.resumo || {}),
        valor: Number(novosDados.valorLiquido) || 0,
        lancamento: novosDados.classificacaoFiscal || "",
        retencoesTotal: resumoRet.total,
        retencoesQtd: resumoRet.quantidade,
      };
      nota.markModified("resumo");
      await nota.save();
      return res.json({ ok: true, nota: nota.toJSON() });
    } catch (e) {
      nota.dados = novosDados;
      nota.status = "erro";
      nota.externalErp = {
        payload,
        retorno: {
          error: String(e?.response?.status || e?.code || "ERR"),
          message: String(e?.response?.data || e?.message || e),
          meta: e?.response?.data || null,
        },
      };
      nota.markModified("dados");
      nota.markModified("externalErp");
      await nota.save();
      return res.json({ ok: false, nota: nota.toJSON(), error: "ENVIO" });
    }
  } catch (e) {
    return res.status(200).json({
      ok: false,
      error: "Falha ao reprocessar-e-enviar",
      detail: String(e?.message || e),
    });
  }
});

module.exports = router;

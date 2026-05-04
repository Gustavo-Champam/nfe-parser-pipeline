// backend/routes/nota.js
//
// Rota principal da automação fiscal.
//
// REFATORAÇÕES DESTA VERSÃO:
//   1. Caminho XML agora usa parseFiscalDocument (dispatcher de parsers).
//      O antigo normalizador + parseXmlToDoc foi substituído.
//      XML ABRASF/PrefSP/NFe SEFAZ/Pinhais agora preserva retenções corretamente.
//
//   2. AI arbiter híbrido: só é chamado se a matemática não bater,
//      OU se o texto sugere retenção mas o parser não pegou nada.
//      Não adiciona custo em notas consistentes.
//
//   3. REMOVIDO o "escudo anti-falso positivo" que filtrava mensagens de
//      "alíquota não fecha no valor exato". Agora a verificação é confiável
//      porque pickSafestAliquotaForExternalErp sempre devolve alíquota exata.
//
//   4. Mantida API pública:
//        POST /api/nota/enviar
//        GET  /api/nota/minhas
//        GET  /api/nota/:id
//        GET  /api/nota/:id/arquivo/:fileId
//        GET  /api/nota/poll/:id
//        GET  /api/nota/ping
//        GET  /api/nota/consulta/:tokenId
//        POST /api/nota/reenviar/:id
//
// NOTA SOBRE COMPATIBILIDADE:
//    O canônico novo preenche `retencoes` (sem "Detalhes").
//    O código legado usa `retencoesDetalhes`. Mantemos AMBOS preenchidos
//    em `dados` pra que qualquer consumidor funcione.

const logger = require("../lib/logger");
const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const crypto = require("crypto");
const pdfParse = require("pdf-parse");

const UPLOAD_TMP = path.join(__dirname, "..", "uploads", "tmp");
const UPLOAD_STORE = path.join(__dirname, "..", "uploads", "store");

if (!fs.existsSync(UPLOAD_TMP)) fs.mkdirSync(UPLOAD_TMP, { recursive: true });
if (!fs.existsSync(UPLOAD_STORE)) fs.mkdirSync(UPLOAD_STORE, { recursive: true });

const upload = multer({
  dest: UPLOAD_TMP,
  // v9: limites de proteção
  limits: {
    fileSize: 15 * 1024 * 1024,   // 15 MB por arquivo
    files: 2,                     // máximo 2 arquivos por request (XML + PDF, ou 2 PDFs)
    fields: 10,                   // campos de texto
  },
  // Filtro de tipo: só aceita PDF, XML, ZIP (e variações de case)
  fileFilter: (_req, file, cb) => {
    const nome = String(file.originalname || "").toLowerCase();
    const ok = /\.(pdf|xml|zip)$/i.test(nome) ||
               /^application\/(pdf|xml|x-zip-compressed|zip)$/i.test(file.mimetype) ||
               /^text\/xml$/i.test(file.mimetype);
    if (!ok) {
      const err = new Error(`tipo de arquivo não permitido: ${nome}. Aceita apenas PDF, XML ou ZIP.`);
      err.statusCode = 400;
      return cb(err, false);
    }
    cb(null, true);
  },
});

// ==================== PARSERS (novo módulo) ====================
const { parseFiscalDocument } = require("../lib/parsers");
const { arbitrarComIA } = require("../lib/aiArbiter/arbiter");

// ==================== ERP ====================
const {
  buildExternalErpPayload,
  validatePayload,
  onlyDigits,
} = require("../lib/externalErp/payload");
const erpClient = require("../lib/externalErp/client");
const { postInclusaoParcela, getToken, consultarDocumento } = erpClient;

// ==================== OCR / BOLETO ====================
const { extractBoletoFromPdfBuffer } = require("../lib/aiArbiter/boletoExtractor");
const {
  validateNotaWithAI,
  extractFiscalDataWithAI,
} = require("../lib/aiArbiter/documentValidator");
const { fallbackExtractBoleto } = require("../utils/boletoFallback");

// ==================== RETENÇÕES (compat) ====================
const {
  sanitizeRetencoes,
  extractRetencoesFromText,
  summarizeRetencoes,
  toMoney,
  classificarDocumentoFiscal,
  validateRetencaoConsistency,
} = require("../utils/retencoes");

// ==================== FORMA DE PAGAMENTO ====================
const formaPagamentoUtils = require("../utils/formaPagamento");
const classifyFormaPagamento =
  formaPagamentoUtils.classifyFormaPagamento ||
  formaPagamentoUtils.classificarFormaPagamento ||
  (() => "outros_bancos");
const mapFormaPagamentoToExternalErpCodigo =
  formaPagamentoUtils.mapFormaPagamentoToExternalErpCodigo ||
  formaPagamentoUtils.mapearFormaPagamentoParaCodigo ||
  (() => null);

// ==================== CLASSIFICADOR PDF ====================
const { pickBestPdfCandidates } = require("../utils/documentClassifier");
const { extractFiscalDataFromPdf } = require("../utils/fiscalPdfExtractor");

// ==================== MODELOS / AUTH ====================
const Nota = require("../models/Document");
const requireAuth = require("../middleware/auth");
const optionalAuth = require("../middleware/optionalAuth");

const router = express.Router();

// ==================== HELPERS DE ROTA ====================

const first = (...vals) =>
  vals.find((v) => v !== undefined && v !== null && String(v).trim() !== "");

function isCnpjMismatch(cnpjNota, cnpjBoleto) {
  const c1 = onlyDigits(cnpjNota || "");
  const c2 = onlyDigits(cnpjBoleto || "");
  return c1.length >= 14 && c2.length >= 14 && c1 !== c2;
}

function extractErrorMessage(nota) {
  if (nota.status !== "erro" && nota.status !== "revisao") return null;
  const msgConsulta =
    nota.externalErp?.consulta?.Mensagem || nota.externalErp?.consulta?.mensagem;
  if (msgConsulta) return String(msgConsulta);
  const campos = nota.externalErp?.retorno?.campos;
  if (Array.isArray(campos) && campos.length > 0)
    return "Campos inválidos: " + campos.join(" | ");
  const msgRetorno =
    nota.externalErp?.retorno?.message ||
    nota.externalErp?.retorno?.Mensagem ||
    nota.externalErp?.retorno?.error;
  if (msgRetorno && typeof msgRetorno === "string") return msgRetorno;
  return "Erro ao processar integração no ERP ExternalErp.";
}

function buildResumo(dados, payload, tipo) {
  const numero =
    first(
      dados?.numeroDocumento,
      payload?.NumeroDocumento,
      dados?.numero
    ) || "-";

  const valor =
    Number(
      first(
        dados?.valorLiquido,
        dados?.valorNominal,
        payload?.ValorLiquido,
        payload?.ValorNominal,
        0
      )
    ) || 0;

  const cnpj =
    onlyDigits(
      first(
        dados?.prestadorCnpj,
        dados?.pessoaCnpjCpf,
        dados?.cnpjEmitente,
        payload?.PessoaCnpjCpf
      )
    ) || "-";

  const confRet = String(
    process.env.ERP_CONF_DOC_RETENCAO || "INCLUSAO_CPA_RETENCAO"
  );

  const lancamento =
    dados?.classificacaoFiscal ||
    dados?.lancamentoTipo ||
    (String(payload?.CodigoConfiguracao) === confRet ? "RETENCAO" : "NORMAL");

  // Usa retencoes (canônico) OU retencoesDetalhes (legado)
  const listaRet = dados?.retencoes || dados?.retencoesDetalhes || [];
  const resumoRet = summarizeRetencoes(listaRet);

  return {
    numero,
    valor,
    cnpj,
    tipo: tipo || "",
    lancamento,
    retencoesTotal: resumoRet.total,
    retencoesQtd: resumoRet.quantidade,
  };
}

function normalizeStatus(s) {
  const x = (s || "").toLowerCase();
  if (x === "enviada" || x === "enviado") return "enviando";
  if (x === "ok" || x === "concluido" || x === "concluida") return "concluida";
  if (x === "erro" || x === "error") return "erro";
  if (
    x === "revisao" ||
    x === "revisão" ||
    x === "pendencia" ||
    x === "pendência"
  )
    return "revisao";
  if (x === "processando") return "processando";
  if (x === "recebida") return "recebida";
  return x || "-";
}

function getNotaTokenId(nota) {
  return (
    nota?.externalErp?.retorno?.TokenId ||
    nota?.externalErp?.TokenId ||
    nota?.externalErp?.retorno?.ObjetoIntegrado?.TokenId ||
    null
  );
}

function isFinalConsultaSucesso(data) {
  return Number(data?.CodigoRetorno || 0) === 1;
}

function isFinalConsultaErro(data) {
  const code = Number(data?.CodigoRetorno || 0);
  if (!Number.isNaN(code) && code > 1) return true;
  const msg = String(data?.Mensagem || data?.mensagem || "").toLowerCase();
  return (
    msg.includes("erro") ||
    msg.includes("rejeit") ||
    msg.includes("falha") ||
    msg.includes("já cadastrado")
  );
}

async function reconcileNotaStatus(nota) {
  const tokenId = getNotaTokenId(nota);
  if (!tokenId) return nota;

  const statusAtual = normalizeStatus(nota.status);
  if (["concluida", "erro", "revisao"].includes(statusAtual)) return nota;

  try {
    const data = await consultarDocumento(String(tokenId));
    nota.externalErp = nota.externalErp || {};
    nota.externalErp.consulta = data;
    nota.externalErp.conciliacao = {
      brutoNota: Number(nota?.dados?.valorNominal || 0),
      liquidoNota: Number(nota?.dados?.valorLiquido || 0),
      retidoNota: Number(nota?.dados?.valorRetidoTotal || nota?.dados?.valorRetido || 0),
      codigoRetorno: Number(data?.CodigoRetorno || 0),
      sucesso: isFinalConsultaSucesso(data),
    };
    nota.markModified("externalErp");

    if (isFinalConsultaSucesso(data)) {
      nota.status = "concluida";
      await nota.save();
    } else if (isFinalConsultaErro(data)) {
      nota.status = "erro";
      await nota.save();
    }
  } catch (_e) {
    // Silencioso — rec concilia de novo no próximo poll
  }

  return nota;
}

/**
 * Converte o DocumentoFiscalCanonico para o shape esperado pelo
 * buildExternalErpPayload e pelo resto do sistema (que usa campos legados).
 *
 * Preenche AMBOS os nomes (canônico + legado) pra retrocompat.
 */
function canonicalToDados(doc) {
  return {
    // Canônicos
    ...doc,
    // Legados (nomes antigos)
    tipo: doc.tipo,
    _rawText: doc._rawText,
    pessoaCnpjCpf: doc.prestadorCnpj,
    fornecedorCnpj: doc.prestadorCnpj,
    prestadorCnpj: doc.prestadorCnpj,
    cnpjEmitente: doc.prestadorCnpj,
    cnpjTomador: doc.tomadorCnpj,
    beneficiarioNome: doc.prestadorNome,
    fornecedorNome: doc.prestadorNome,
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
    // Mantém ambos pra compat total
    retencoes: doc.retencoes,
    retencoesDetalhes: doc.retencoes,
    listaRetencoes: doc.retencoes,
    issRetido: doc.issRetido ? "1" : "0",
    historico: doc.historico || `DOC FISCAL ${doc.prestadorNome || ""} ${doc.numeroDocumento || ""}`.trim(),
  };
}

function mergeSafeAjustesIA(dados, ajustes = {}) {
  const out = { ...dados };
  if (ajustes.valorNominal && !Number(out.valorNominal)) {
    out.valorNominal = ajustes.valorNominal;
  }
  if (ajustes.valorLiquido && !Number(out.valorLiquido)) {
    out.valorLiquido = ajustes.valorLiquido;
  }
  if (ajustes.linhaDigitavel && !out.linhaDigitavel) {
    out.linhaDigitavel = ajustes.linhaDigitavel;
  }
  if (ajustes.codigoBarras && !out.codigoBarras) {
    out.codigoBarras = ajustes.codigoBarras;
  }
  return out;
}

function consolidarRetencoes(dados, aiRetencoes = []) {
  const valorNominal = toMoney(dados?.valorNominal || dados?.valorBruto || 0);
  const valorLiquido = toMoney(dados?.valorLiquido || 0);
  const coletor = dados?._coletorIssForcado || dados?.coletorCpfCnpj || "";
  const tipoLancamentoOriginal = String(dados?.tipoLancamento || "auto").toLowerCase();

  // Prioridade: retencoes (canônico) > retencoesDetalhes (legado) > listaRetencoes
  const listaInicial =
    dados?.retencoes ||
    dados?.retencoesDetalhes ||
    dados?.listaRetencoes ||
    [];

  const listaAtual = sanitizeRetencoes(listaInicial, {
    valorNominal,
    valorLiquido,
    coletorCpfCnpj: coletor,
  });

  const listaTexto =
    !listaAtual.length && dados?._rawText
      ? extractRetencoesFromText(dados._rawText, {
          valorNominal,
          valorLiquido,
          coletorCpfCnpj: coletor,
        })
      : [];

  const allowAi =
    String(process.env.ERP_AI_ALLOW_RETENTION_OVERRIDE || "0") === "1";
  const listaIa =
    allowAi && !listaAtual.length && !listaTexto.length
      ? sanitizeRetencoes(aiRetencoes, {
          valorNominal,
          valorLiquido,
          coletorCpfCnpj: coletor,
        })
      : [];

  let finalList = listaAtual.length
    ? listaAtual
    : listaTexto.length
    ? listaTexto
    : listaIa;
  let resumo = summarizeRetencoes(finalList);

  const diferencaReal = toMoney(valorNominal - valorLiquido);
  if (
    finalList === listaIa &&
    diferencaReal > 0 &&
    Math.abs(resumo.total - diferencaReal) > 1.0
  ) {
    finalList = [];
    resumo.total = 0;
  }

  let consistencia = validateRetencaoConsistency({
    valorNominal,
    valorLiquido,
    retencoesDetalhes: finalList,
  });

  const classificacao = classificarDocumentoFiscal({
    dados: { ...dados, valorNominal, valorLiquido },
    retencoesDetalhes: finalList,
    preferencia: tipoLancamentoOriginal,
  });

  if (
    (!finalList.length || resumo.total <= 0) &&
    Array.isArray(classificacao.retencoesDetalhes) &&
    classificacao.retencoesDetalhes.length
  ) {
    finalList = sanitizeRetencoes(classificacao.retencoesDetalhes, {
      valorNominal,
      valorLiquido,
      coletorCpfCnpj: coletor,
    });
    resumo = summarizeRetencoes(finalList);
    consistencia = validateRetencaoConsistency({
      valorNominal,
      valorLiquido,
      retencoesDetalhes: finalList,
    });
  }

  // Preenche AMBOS os nomes
  dados.retencoes = finalList;
  dados.retencoesDetalhes = finalList;
  dados.valorRetido = resumo.total || 0;
  dados.valorRetidoTotal = resumo.total || 0;
  dados.classificacaoFiscal = classificacao.classificacao;
  dados.motivoClassificacaoFiscal = classificacao.motivo;
  dados._auditoriaRetencao = {
    origem: listaAtual.length
      ? "estrutura"
      : listaTexto.length
      ? "texto"
      : listaIa.length
      ? "ia"
      : "nenhuma",
    quantidade: resumo.quantidade,
    totalRetido: resumo.total,
    diferencaValores: consistencia.diferenca,
    consistente: consistencia.status === "ok",
    classificacao: classificacao.classificacao,
    motivo: classificacao.motivo,
    liquidoEsperado: consistencia.liquidoEsperado,
  };

  if (tipoLancamentoOriginal === "auto") {
    dados.tipoLancamento =
      classificacao.classificacao === "RETENCAO" ? "retencao" : "normal";
  }

  return dados;
}

function mergeBoletoIntoDados(dados, extraido) {
  const doc = extraido?.documento || {};
  const beneficiario = extraido?.beneficiario || {};
  const pagador = extraido?.pagador || {};

  const linhaDigitavel = doc.linhaDigitavel || null;
  const codigoBarras = doc.codigoBarras || null;
  const valorBoleto = Number(doc.valor) || 0;

  const formaPagamento =
    linhaDigitavel || codigoBarras
      ? classifyFormaPagamento(linhaDigitavel || codigoBarras)
      : dados.formaPagamento;
  const formaPagamentoCodigo = formaPagamento
    ? mapFormaPagamentoToExternalErpCodigo(formaPagamento)
    : null;

  let valorLiquidoAjustado = Number(dados.valorLiquido) || 0;
  if (valorBoleto > 0 && Number(dados.valorNominal) >= valorBoleto) {
    valorLiquidoAjustado = valorBoleto;
  }

  const dVenc = doc.dataVencimento;
  const dEmiss = doc.dataEmissao;
  const isoVencimento = dVenc
    ? dVenc.includes("T")
      ? dVenc
      : new Date(dVenc + "T12:00:00Z").toISOString()
    : null;
  const isoEmissao = dEmiss
    ? dEmiss.includes("T")
      ? dEmiss
      : new Date(dEmiss + "T12:00:00Z").toISOString()
    : null;

  return {
    ...dados,
    linhaDigitavel: dados.linhaDigitavel || linhaDigitavel,
    codigoBarras: dados.codigoBarras || codigoBarras,
    valorLiquido: valorLiquidoAjustado,
    dataVencimento: dados.dataVencimento || isoVencimento || null,
    dataEmissao: dados.dataEmissao || isoEmissao || null,
    formaPagamento: formaPagamento || dados.formaPagamento || null,
    formaPagamentoCodigo: formaPagamentoCodigo ?? dados.formaPagamentoCodigo ?? null,
    banco: dados.banco || doc.banco || null,
    nossoNumero: dados.nossoNumero || doc.nossoNumero || null,
    beneficiarioNome: dados.beneficiarioNome || beneficiario.nome || null,
    pagadorNome: dados.pagadorNome || pagador.nome || null,
  };
}

async function extractBoletoSafe(pdf) {
  try {
    return await extractBoletoFromPdfBuffer(pdf.buf);
  } catch (_e) {
    return await fallbackExtractBoleto(pdf.buf);
  }
}

// ==================== ROTAS UTILITÁRIAS ====================

router.get("/ping", async (_req, res) => {
  try {
    const t = await getToken();
    res.json({ ok: true, token: !!t, endpoints: erpClient.__urls });
  } catch (e) {
    res.status(200).json({
      ok: false,
      error: "Falha no OAuth ExternalErp",
      detail: String(e?.response?.data || e?.message || e),
      endpoints: erpClient.__urls,
    });
  }
});

router.get("/consulta/:tokenId", async (req, res) => {
  try {
    const data = await consultarDocumento(req.params.tokenId);
    res.json({ ok: true, data });
  } catch (e) {
    res.status(200).json({
      ok: false,
      error: "Falha ao consultar",
      detail: String(e?.response?.data || e?.message || e),
    });
  }
});

// ==================== ROTA PRINCIPAL: ENVIAR ====================

router.post("/enviar", optionalAuth, upload.any(), async (req, res) => {
  try {
    let dados = req.body || {};
    const tipoLancamento = String(
      dados.tipoLancamento || dados.lancamentoTipo || dados.lancamento || "auto"
    )
      .trim()
      .toLowerCase();
    dados.tipoLancamento = tipoLancamento || "auto";
    let tipo = "";

    const files = Array.isArray(req.files) ? req.files : [];
    const filesMeta = [];
    const storedFiles = [];

    for (const f of files) {
      const id = crypto.randomUUID
        ? crypto.randomUUID()
        : crypto.randomBytes(16).toString("hex");
      const ext = path.extname(f.originalname || "").toLowerCase();
      const storedName = `${id}${ext || ""}`;
      const storedPath = path.join(UPLOAD_STORE, storedName);

      try {
        fs.renameSync(f.path, storedPath);
      } catch (_e) {
        fs.copyFileSync(f.path, storedPath);
        try {
          fs.unlinkSync(f.path);
        } catch (_e2) {}
      }

      const buf = fs.readFileSync(storedPath);
      const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
      const lowerName = String(f.originalname || "").toLowerCase();
      let kind = "outro";
      if (lowerName.endsWith(".xml")) kind = "xml";
      else if (lowerName.includes("boleto")) kind = "boleto";
      else if (lowerName.endsWith(".pdf")) kind = "pdf";

      storedFiles.push({ ...f, id, storedName, storedPath, sha256, kind, buf });
      filesMeta.push({
        id,
        name: f.originalname,
        mime: f.mimetype,
        size: f.size,
        sha256,
        storedName,
        storedPath: path.relative(path.join(__dirname, ".."), storedPath),
        kind,
      });
    }

    const xmlFile = storedFiles.find((x) =>
      String(x.originalname || "").toLowerCase().endsWith(".xml")
    );
    const pdfFiles = storedFiles.filter((x) =>
      String(x.originalname || "").toLowerCase().endsWith(".pdf")
    );

    // Parseia PDFs (texto + OCR de fallback quando necessário)
    const parsedPdfDocs = [];
    for (const pdf of pdfFiles) {
      const parsed = await pdfParse(pdf.buf);
      let extractedText = parsed.text || "";
      let aiData = null;

      const isPadraoNacional =
        /(Documento Auxiliar da NFS|DANFSe)/i.test(extractedText) ||
        /\d{44,55}/.test(extractedText);

      if (extractedText.length < 50 || isPadraoNacional) {
        if (pdf.kind === "boleto") {
          aiData = await extractBoletoSafe({ buf: pdf.buf });
        } else {
          aiData = await extractFiscalDataWithAI(pdf.buf);
          if (aiData) {
            extractedText = `[OCR_AI] CNPJ Prestador: ${aiData.pessoaCnpjCpf} Valor Total: R$ ${aiData.valorNominal} Valor Liquido: R$ ${aiData.valorLiquido} Numero: ${aiData.numeroDocumento}`;
          }
        }
      }
      parsedPdfDocs.push({ ...pdf, text: extractedText, aiFallback: aiData });
    }

    const { classified, boletoPdf, fiscalPdf } = pickBestPdfCandidates(parsedPdfDocs);

    // ==================== CAMINHO 1: XML ====================
    if (xmlFile) {
      // NOVO: usa parseFiscalDocument em vez de parseXmlToDoc + xmlNormalize
      const docCanonico = parseFiscalDocument(xmlFile.buf);

      if (
        docCanonico.formatoOrigem === "unknown" ||
        docCanonico.formatoOrigem === "erp_layout"
      ) {
        return res.status(200).json({
          ok: false,
          status: "erro",
          error: "XML não reconhecido",
          detail: docCanonico._auditoria.warnings.join(" | "),
        });
      }

      dados = canonicalToDados(docCanonico);
      tipo = docCanonico.tipo; // NFSE / NFE
      dados.tipoLancamento = tipoLancamento || "auto";

      // Se veio boleto junto, verifica divergência de CNPJ e incorpora
      if (boletoPdf && (!dados.linhaDigitavel || !dados.codigoBarras)) {
        try {
          const extraidoBoleto = await extractBoletoSafe(boletoPdf);
          const cnpjBoleto = extraidoBoleto?.beneficiario?.documento;
          const cnpjNota = dados.prestadorCnpj || dados.cnpjEmitente;
          if (isCnpjMismatch(cnpjNota, cnpjBoleto)) {
            return res.status(200).json({
              ok: false,
              status: "erro",
              error: "Divergência de Fornecedor",
              detail: "Upload Bloqueado: CNPJ da Nota ≠ CNPJ do Boleto.",
            });
          }
          dados = mergeBoletoIntoDados(dados, extraidoBoleto);
        } catch (_e) {}
      }

      // AI ARBITER: só chama se necessário
      try {
        const arbitragem = await arbitrarComIA(docCanonico);
        if (arbitragem.arbitrado && arbitragem.motivo === "ia_aplicou") {
          dados.retencoes = docCanonico.retencoes;
          dados.retencoesDetalhes = docCanonico.retencoes;
          dados.valorRetidoTotal = docCanonico.valorRetidoTotal;
          dados._arbitragemIA = arbitragem.motivo;
        }
      } catch (_e) {
        // Árbitro nunca quebra o fluxo
      }
    }
    // ==================== CAMINHO 2: PDF ====================
    else if (pdfFiles.length) {
      tipo = "PDF";

      if (fiscalPdf) {
        dados = extractFiscalDataFromPdf({
          text: fiscalPdf.text || "",
          fileName: fiscalPdf.originalname || "",
          defaults: req.body || {},
        });

        if (fiscalPdf.aiFallback) {
          const g = fiscalPdf.aiFallback;
          dados.pessoaCnpjCpf = g.pessoaCnpjCpf || dados.pessoaCnpjCpf;
          dados.numeroDocumento = g.numeroDocumento || dados.numeroDocumento;
          dados.valorNominal = g.valorNominal || dados.valorNominal;
          dados.valorLiquido = g.valorLiquido || dados.valorLiquido;

          if (g.dataEmissao) {
            dados.dataEmissao = g.dataEmissao.includes("T")
              ? g.dataEmissao
              : new Date(g.dataEmissao + "T12:00:00Z").toISOString();
          }

          const aiTaxes = [];
          if (g.irrf > 0)
            aiTaxes.push({
              impostoCodigo: 14,
              impostoNome: "IRRF",
              valor: g.irrf,
              baseCalculo: g.valorNominal,
              travarValor: true,
              origem: "ia",
            });
          if (g.pis > 0)
            aiTaxes.push({
              impostoCodigo: 46,
              impostoNome: "PIS",
              valor: g.pis,
              baseCalculo: g.valorNominal,
              travarValor: true,
              origem: "ia",
            });
          if (g.cofins > 0)
            aiTaxes.push({
              impostoCodigo: 45,
              impostoNome: "COFINS",
              valor: g.cofins,
              baseCalculo: g.valorNominal,
              travarValor: true,
              origem: "ia",
            });
          if (g.csll > 0)
            aiTaxes.push({
              impostoCodigo: 48,
              impostoNome: "CSLL",
              valor: g.csll,
              baseCalculo: g.valorNominal,
              travarValor: true,
              origem: "ia",
            });
          if (g.inss > 0)
            aiTaxes.push({
              impostoCodigo: Number(process.env.ERP_CODIGO_INSS || 47),
              impostoNome: "INSS",
              valor: g.inss,
              baseCalculo: g.valorNominal,
              travarValor: true,
              origem: "ia",
            });
          if (g.iss > 0)
            aiTaxes.push({
              impostoCodigo: 101,
              impostoNome: "ISS",
              valor: g.iss,
              baseCalculo: g.valorNominal,
              travarValor: true,
              origem: "ia",
            });

          if (aiTaxes.length > 0) {
            dados.retencoesDetalhes = aiTaxes;
            dados.retencoes = aiTaxes;
            dados.listaRetencoes = aiTaxes;
          }
        }
      } else {
        dados = { ...(req.body || {}), tipo: "PDF", _rawText: "" };
      }

      if (boletoPdf && fiscalPdf) {
        try {
          const extraidoBoleto = await extractBoletoSafe(boletoPdf);
          const cnpjBoleto = extraidoBoleto?.beneficiario?.documento;
          const cnpjNota = dados?.pessoaCnpjCpf || dados?.cnpjEmitente;
          if (isCnpjMismatch(cnpjNota, cnpjBoleto)) {
            return res.status(200).json({
              ok: false,
              status: "erro",
              error: "Divergência de Fornecedor",
              detail: "Upload Bloqueado: CNPJ da Nota ≠ CNPJ do Boleto.",
            });
          }
          dados = mergeBoletoIntoDados(dados, extraidoBoleto);
        } catch (_e) {}
      }

      if (!fiscalPdf && boletoPdf) {
        const extraidoBoleto = await extractBoletoSafe(boletoPdf);
        const doc = extraidoBoleto?.documento || {};
        const beneficiario = extraidoBoleto?.beneficiario || {};
        const pagador = extraidoBoleto?.pagador || {};

        const numeroBoleto = first(
          doc.numeroDocumento,
          doc.nossoNumero,
          doc.linhaDigitavel,
          doc.codigoBarras
        );
        const valor = Number(doc.valor || 0) || 0;
        const linhaDigitavel = doc.linhaDigitavel || null;
        const codigoBarras = doc.codigoBarras || null;
        const formaPagamento = classifyFormaPagamento(linhaDigitavel || codigoBarras);
        const formaPagamentoCodigo = mapFormaPagamentoToExternalErpCodigo(formaPagamento);

        const isoVencimento = doc.dataVencimento
          ? doc.dataVencimento.includes("T")
            ? doc.dataVencimento
            : new Date(doc.dataVencimento + "T12:00:00Z").toISOString()
          : null;
        const isoEmissao = doc.dataEmissao
          ? doc.dataEmissao.includes("T")
            ? doc.dataEmissao
            : new Date(doc.dataEmissao + "T12:00:00Z").toISOString()
          : null;

        dados = {
          tipo: "PDF",
          _rawText: boletoPdf.text || "",
          pessoaCnpjCpf: first(
            beneficiario.documento,
            pagador.documento,
            req.body?.pessoaCnpjCpf
          ),
          numeroDocumento: numeroBoleto,
          valorNominal: valor,
          valorLiquido: valor,
          dataEmissao: first(isoEmissao, req.body?.dataEmissao),
          dataVencimento: first(isoVencimento, req.body?.dataVencimento),
          linhaDigitavel,
          codigoBarras,
          banco: doc.banco || null,
          formaPagamento,
          formaPagamentoCodigo,
          beneficiarioNome: beneficiario.nome || null,
          pagadorNome: pagador.nome || null,
          historico: first(
            req.body?.historico,
            numeroBoleto
              ? `BOLETO ${beneficiario.nome || ""} ${numeroBoleto}`.trim()
              : "BOLETO (PDF)"
          ),
        };
      }

      dados._pdfClassificados = classified.map((item) => ({
        name: item.originalname,
        role: item.role,
        fiscalModel: item.fiscalModel,
        boletoScore: item.boletoScore,
        fiscalScore: item.fiscalScore,
      }));
    } else if (req.is("application/json")) {
      tipo = dados?.tipo || "JSON";
    }

    dados.tipoLancamento = tipoLancamento || "auto";
    let retencoesIa = [];

    // Validador IA (leve): ajusta campos de boleto, tipoLancamentoSugerido
    try {
      const validacaoIA = await validateNotaWithAI(dados);
      if (validacaoIA && !validacaoIA.error) {
        if (validacaoIA.ajustes && Object.keys(validacaoIA.ajustes).length) {
          dados = mergeSafeAjustesIA(dados, validacaoIA.ajustes);
          retencoesIa = validacaoIA.ajustes?.retencoesDetalhes || [];
        }
        if (dados.tipoLancamento === "auto" && validacaoIA.tipoLancamentoSugerido) {
          dados._tipoLancamentoSugeridoIa = validacaoIA.tipoLancamentoSugerido;
        }
        dados._validacaoIa = {
          ok: validacaoIA.ok,
          motivo: validacaoIA.motivo,
          tipoLancamentoSugerido: validacaoIA.tipoLancamentoSugerido,
        };
      } else if (validacaoIA?.error) {
        dados._validacaoIa = { error: validacaoIA.error };
      }
    } catch (_e) {}

    dados = consolidarRetencoes(dados, retencoesIa);

    if (!dados.formaPagamento && (dados.linhaDigitavel || dados.codigoBarras)) {
      const fp = classifyFormaPagamento(dados.linhaDigitavel || dados.codigoBarras);
      dados.formaPagamento = fp;
      dados.formaPagamentoCodigo = mapFormaPagamentoToExternalErpCodigo(fp);
    }

    // v13: Resolve mapa REINF (CódigoServiço → R-4000/R-2000/R-2003)
    // Só faz sentido se a nota for de retenção E tiver código de serviço extraído.
    // Silencia erro se Mongo/coleção não estiverem disponíveis — buildExternalErpPayload
    // monta com CamposAdicionais vazios e buildCamposAdicionaisREINF filtra.
    let reinfResolucao = null;
    try {
      const { resolverEAplicar } = require("../lib/externalErp/reinfResolver");
      reinfResolucao = await resolverEAplicar(dados);
      if (reinfResolucao && !reinfResolucao.ok) {
        logger.warn(
          `[v13-reinf] ${reinfResolucao.motivo} — ${reinfResolucao.mensagem}`
        );
      }
    } catch (e) {
      logger.warn("[v13-reinf] falha ao resolver:", e.message);
    }

    const payload = buildExternalErpPayload(dados);
    const confRet = String(
      process.env.ERP_CONF_DOC_RETENCAO || "INCLUSAO_CPA_RETENCAO"
    );

    dados.lancamentoTipo =
      payload?.__meta?.classificacaoFiscal === "REVISAO"
        ? "REVISAO"
        : String(payload?.CodigoConfiguracao) === confRet
        ? "RETENCAO"
        : "NORMAL";

    const payloadEnvio = JSON.parse(JSON.stringify(payload || {}));
    delete payloadEnvio.__meta;

    // IMPORTANTE: não filtra mais "não fecha no valor exato"!
    // Com a matemática BigInt do pickSafestAliquotaForExternalErp, esse erro
    // só aparece quando há bug real.
    const faltas = validatePayload(payload) || [];

    let retorno = null;
    let situacao = "enviada";

    if (payload?.__meta?.classificacaoFiscal === "REVISAO") {
      situacao = "revisao";
      retorno = {
        error: "REVISAO_MANUAL",
        campos: faltas,
        motivo: dados?.motivoClassificacaoFiscal || payload?.__meta?.motivoClassificacao,
      };
    } else if (faltas.length) {
      situacao = "erro";
      retorno = { error: "VALIDACAO", campos: faltas };
    } else {
      try {
        const { data } = await postInclusaoParcela(payloadEnvio);
        retorno = data;
        situacao = "enviada";
      } catch (e) {
        situacao = "erro";
        retorno = {
          error: String(e?.response?.status || e?.code || "ERR"),
          message: String(
            typeof e?.response?.data === "string"
              ? e.response.data
              : e?.message || e
          ),
          meta: e?.response?.data || null,
        };
      }
    }

    const resumo = buildResumo(dados, payload, tipo);
    const nota = await Nota.create({
      userId: req.user?.uid || null,
      status: situacao,
      dados,
      externalErp: { payload, retorno },
      filesMeta,
      resumo,
    });

    return res.json({
      ok: situacao !== "erro",
      id: String(nota._id),
      createdAt: nota.createdAt,
      status: situacao,
      numero: resumo.numero,
      valor: resumo.valor,
      cnpj: resumo.cnpj,
      externalErp: retorno,
    });
  } catch (e) {
    return res.status(200).json({
      ok: false,
      status: "erro",
      error: "Falha ao processar",
      detail: String(e?.message || e),
    });
  }
});

// ==================== ROTAS DE CONSULTA ====================

router.get("/minhas", requireAuth, async (req, res) => {
  try {
    const itens = await Nota.find({ userId: req.user?.uid })
      .sort({ createdAt: -1 })
      .limit(200);
    const reconciliaveis = itens
      .filter((n) =>
        ["enviada", "enviado", "enviando", "processando"].includes(
          normalizeStatus(n.status)
        )
      )
      .slice(0, 12);
    for (const nota of reconciliaveis) await reconcileNotaStatus(nota);

    const mapped = itens.map((n) => {
      const r = n.resumo || {};
      return {
        id: String(n._id),
        createdAt: n.createdAt,
        numero: r.numero || "-",
        valor: Number(r.valor || 0),
        cnpj: r.cnpj || "-",
        status: normalizeStatus(n.status),
        lancamento:
          r.lancamento ||
          n?.dados?.lancamentoTipo ||
          n?.dados?.tipoLancamento ||
          "",
        tokenId: getNotaTokenId(n) || null,
        motivoErro: extractErrorMessage(n),
      };
    });
    res.json(mapped);
  } catch (e) {
    res.status(200).json({
      ok: false,
      error: "Falha",
      detail: String(e?.message || e),
    });
  }
});

router.get("/:id/arquivo/:fileId", requireAuth, async (req, res) => {
  try {
    const n = await Nota.findOne({
      _id: req.params.id,
      userId: req.user?.uid,
    }).lean();
    if (!n) return res.status(404).json({ ok: false, error: "Não encontrada" });
    const meta = (n.filesMeta || []).find(
      (f) => String(f.id) === String(req.params.fileId)
    );
    if (!meta)
      return res.status(404).json({ ok: false, error: "Arquivo não encontrado" });
    const abs = path.isAbsolute(meta.storedPath)
      ? meta.storedPath
      : path.join(__dirname, "..", meta.storedPath);
    if (!fs.existsSync(abs))
      return res.status(404).json({ ok: false, error: "Arquivo não disponível" });
    return res.download(abs, meta.name || "anexo");
  } catch (e) {
    return res.status(200).json({
      ok: false,
      error: "Falha",
      detail: String(e?.message || e),
    });
  }
});

router.get("/:id", requireAuth, async (req, res) => {
  try {
    const n = await Nota.findOne({
      _id: req.params.id,
      userId: req.user?.uid,
    }).lean();
    if (!n) return res.status(404).json({ ok: false, error: "Não encontrada" });
    return res.json({ ok: true, nota: n });
  } catch (e) {
    res.status(200).json({
      ok: false,
      error: "Falha",
      detail: String(e?.message || e),
    });
  }
});

router.get("/poll/:id", requireAuth, async (req, res) => {
  try {
    const n = await Nota.findOne({
      _id: req.params.id,
      userId: req.user?.uid,
    });
    if (!n) return res.status(404).json({ ok: false, error: "Não encontrada" });
    const tokenId = getNotaTokenId(n);
    if (!tokenId) return res.json({ ok: true, nota: n });
    await reconcileNotaStatus(n);
    res.json({ ok: true, nota: n.toJSON() });
  } catch (e) {
    res.status(200).json({
      ok: false,
      error: "Falha",
      detail: String(e?.response?.data || e?.message || e),
    });
  }
});

router.post("/reenviar/:id", requireAuth, async (req, res) => {
  try {
    const n = await Nota.findOne({
      _id: req.params.id,
      userId: req.user?.uid,
    });
    if (!n) return res.status(404).json({ ok: false, error: "Não encontrada" });
    const payload = buildExternalErpPayload(n.dados || {});
    const payloadEnvio = JSON.parse(JSON.stringify(payload || {}));
    delete payloadEnvio.__meta;
    const faltas = validatePayload(payload) || [];

    if (faltas.length) {
      n.status = "erro";
      n.externalErp = { payload, retorno: { error: "VALIDACAO", campos: faltas } };
      await n.save();
      return res.json({
        ok: false,
        nota: n.toJSON(),
        error: "VALIDACAO",
        campos: faltas,
      });
    }

    try {
      const { data } = await postInclusaoParcela(payloadEnvio);
      n.status = "enviada";
      n.externalErp = { payload, retorno: data };
      await n.save();
      return res.json({ ok: true, nota: n.toJSON() });
    } catch (e) {
      n.status = "erro";
      n.externalErp = {
        payload,
        retorno: {
          error: String(e?.response?.status || e?.code || "ERR"),
          message: String(e?.response?.data || e?.message || e),
          meta: e?.response?.data || null,
        },
      };
      await n.save();
      return res.json({ ok: false, nota: n.toJSON(), error: "ENVIO" });
    }
  } catch (e) {
    res.status(200).json({
      ok: false,
      error: "Falha",
      detail: String(e?.message || e),
    });
  }
});

module.exports = router;

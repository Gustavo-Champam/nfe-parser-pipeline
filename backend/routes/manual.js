// backend/routes/manual.js
//
// Rota de EDIÇÃO MANUAL — permite ao usuário revisar/corrigir dados extraídos
// antes de enviar ao ExternalErp.
//
// Fluxo:
//   1. Nota cai em erro ou "revisar" (extração falhou / árbitro pediu revisão)
//   2. Usuário abre /nota/:id/editar na UI
//   3. Frontend chama GET /api/nota/:id/manual → recebe dados pré-preenchidos
//   4. Usuário edita campos (bruto, líquido, retenções, etc)
//   5. Frontend chama POST /api/nota/:id/manual-enviar com dados editados
//   6. Backend valida, monta payload ExternalErp, envia, atualiza nota.
//
// Diferenças pra rota reprocess:
//   - reprocess reextrai do arquivo original; esta aceita dados DO USUÁRIO
//   - Sempre reenviará ao ExternalErp (sem opção de rascunho por ora)
//   - Valida inputs com rigor (dinheiro, CNPJ, datas)

const logger = require("../lib/logger");
const express = require("express");
const {
  buildExternalErpPayload,
  validatePayload,
} = require("../lib/externalErp/payload");
const { postInclusaoParcela } = require("../lib/externalErp/client");
const { sanitizeRetencoes } = require("../utils/retencoes");
const Nota = require("../models/Document");
const requireAuth = require("../middleware/auth");

const router = express.Router();

// -----------------------------------------------------------------------------
// Helpers de validação / sanitização
// -----------------------------------------------------------------------------

function onlyDigits(s) {
  return String(s || "").replace(/\D/g, "");
}

function parseMoney(v) {
  if (typeof v === "number") return v;
  if (!v) return 0;
  let s = String(v).replace(/R\$/gi, "").replace(/\s/g, "");
  // Se tem vírgula, é formato BR: "1.875,00" → remove pontos de milhar, troca vírgula por ponto
  // Se NÃO tem vírgula, é formato US: "1875.00" → mantém o ponto como decimal
  if (s.includes(",")) {
    s = s.replace(/\./g, "").replace(",", ".");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function parsePercent(v) {
  if (typeof v === "number") return v;
  if (!v) return 0;
  const cleaned = String(v).replace(/%/g, "").replace(",", ".").trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Valida e sanitiza payload da requisição POST /manual-enviar.
 * Retorna { ok: true, dados } ou { ok: false, erros: [...] }.
 */
function validarEntradaManual(body) {
  const erros = [];
  if (!body || typeof body !== "object") {
    return { ok: false, erros: ["corpo da requisição inválido"] };
  }

  const cnpj = onlyDigits(body.prestadorCnpj);
  if (cnpj.length !== 14) erros.push("CNPJ do prestador deve ter 14 dígitos");

  const numero = String(body.numeroDocumento || "").trim();
  if (!numero) erros.push("número do documento é obrigatório");

  const valorNominal = parseMoney(body.valorNominal);
  if (!(valorNominal > 0)) erros.push("valor nominal deve ser maior que zero");

  const valorLiquido = parseMoney(body.valorLiquido);
  if (!(valorLiquido > 0)) erros.push("valor líquido deve ser maior que zero");
  if (valorLiquido > valorNominal + 0.01) {
    erros.push("valor líquido não pode ser maior que valor nominal");
  }

  const dataEmissao = String(body.dataEmissao || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(dataEmissao)) {
    erros.push("data de emissão em formato inválido (esperado YYYY-MM-DD)");
  }

  const dataVencimento = String(body.dataVencimento || dataEmissao).trim();
  if (!/^\d{4}-\d{2}-\d{2}/.test(dataVencimento)) {
    erros.push("data de vencimento em formato inválido");
  }

  const retencoesIn = Array.isArray(body.retencoes) ? body.retencoes : [];
  const retencoes = [];
  let totalRetencoes = 0;

  for (const r of retencoesIn) {
    const valor = parseMoney(r.valor);
    if (!(valor > 0)) continue; // ignora retenção zerada
    const aliquota = parsePercent(r.aliquota);
    const baseCalculo = parseMoney(r.baseCalculo) || valorNominal;
    const nomeImposto = String(r.impostoNome || "").trim().toUpperCase();

    if (!nomeImposto) {
      erros.push(`retenção sem nome do imposto (valor R$ ${valor.toFixed(2)})`);
      continue;
    }
    if (aliquota < 0 || aliquota > 50) {
      erros.push(`alíquota de ${nomeImposto} fora do intervalo plausível (0-50%)`);
    }
    if (valor > valorNominal * 0.5) {
      erros.push(`retenção de ${nomeImposto} maior que 50% do bruto parece incorreta`);
    }

    retencoes.push({
      impostoNome: nomeImposto,
      impostoCodigo: Number(r.impostoCodigo) || undefined,
      valor,
      aliquota,
      baseCalculo,
      codigoReceita: r.codigoReceita || "0000",
      coletorCpfCnpj: r.coletorCpfCnpj || "",
      origem: "manual_usuario",
      evidencia: "revisão manual",
      travarValor: true,
    });
    totalRetencoes += valor;
  }

  // Consistência: bruto - retenções ≈ líquido (tolerância R$ 0,02)
  if (retencoes.length > 0) {
    const esperado = valorNominal - totalRetencoes;
    if (Math.abs(esperado - valorLiquido) > 0.02) {
      erros.push(
        `matemática não fecha: ${valorNominal.toFixed(2)} - ${totalRetencoes.toFixed(2)} = ${esperado.toFixed(2)}, mas líquido informado é ${valorLiquido.toFixed(2)}`
      );
    }
  }

  if (erros.length) return { ok: false, erros };

  return {
    ok: true,
    dados: {
      prestadorCnpj: cnpj,
      prestadorNome: String(body.prestadorNome || "").trim(),
      numeroDocumento: numero,
      serieDocumento: String(body.serieDocumento || "1").trim(),
      dataEmissao,
      dataVencimento,
      valorNominal,
      valorLiquido,
      retencoes,
      valorRetidoTotal: totalRetencoes,
      historico: String(body.historico || `DOC FISCAL ${numero}`).trim(),
      tipoLancamento: retencoes.length > 0 ? "retencao" : "normal",
    },
  };
}

// -----------------------------------------------------------------------------
// GET /api/nota/:id/manual
// Retorna dados pré-preenchidos para a tela de edição manual.
// -----------------------------------------------------------------------------
router.get("/:id/manual", requireAuth, async (req, res) => {
  try {
    const nota = await Nota.findById(req.params.id);
    if (!nota) return res.status(404).json({ erro: "nota não encontrada" });

    const d = nota.dados || {};
    const retencoes = Array.isArray(d.retencoesDetalhes)
      ? d.retencoesDetalhes
      : Array.isArray(d.retencoes)
      ? d.retencoes
      : [];

    // Separar campos editáveis dos metadados
    res.json({
      notaId: String(nota._id),
      status: nota.status,
      motivoRevisao:
        d._motivoRevisao || d._auditoria?.warnings?.[0] || null,

      editaveis: {
        prestadorCnpj: onlyDigits(d.pessoaCnpjCpf || d.prestadorCnpj || d.fornecedorCnpj || ""),
        prestadorNome: d.fornecedorNome || d.prestadorNome || d.beneficiarioNome || "",
        numeroDocumento: d.numeroDocumento || "",
        serieDocumento: d.serieDocumento || "1",
        dataEmissao: d.dataEmissao
          ? String(d.dataEmissao).slice(0, 10)
          : "",
        dataVencimento: d.dataVencimento
          ? String(d.dataVencimento).slice(0, 10)
          : "",
        valorNominal: d.valorNominal || 0,
        valorLiquido: d.valorLiquido || 0,
        historico: d.historico || "",
        retencoes: retencoes.map((r) => ({
          impostoNome: r.impostoNome || "",
          impostoCodigo: r.impostoCodigo || null,
          valor: r.valor || 0,
          aliquota: r.aliquota || 0,
          baseCalculo: r.baseCalculo || d.valorNominal || 0,
          codigoReceita: r.codigoReceita || "0000",
          coletorCpfCnpj: r.coletorCpfCnpj || "",
        })),
      },

      anexos: (nota.filesMeta || []).map((f) => ({
        id: f.id,
        name: f.name,
        mime: f.mime,
        size: f.size,
        kind: f.kind,
      })),

      enviosAnteriores: {
        ultimoStatus: nota.externalErp?.status || null,
        ultimoPayloadEnviado: nota.externalErp?.payload || null,
        ultimoRetorno: nota.externalErp?.retorno || null,
      },
    });
  } catch (e) {
    logger.error("[manual GET]", { error: String(e?.message || e) });
    res.status(500).json({ erro: "erro interno: " + e.message });
  }
});

// -----------------------------------------------------------------------------
// POST /api/nota/:id/manual-enviar
// Salva edições do usuário e envia ao ExternalErp.
// -----------------------------------------------------------------------------
router.post("/:id/manual-enviar", requireAuth, async (req, res) => {
  try {
    const nota = await Nota.findById(req.params.id);
    if (!nota) return res.status(404).json({ erro: "nota não encontrada" });

    // Bloqueio de segurança: não permite reenviar nota já integrada,
    // a menos que passe ?force=1 explicitamente.
    if (nota.status === "integrado" && req.query.force !== "1") {
      return res.status(409).json({
        erro: "esta nota já foi integrada ao ExternalErp. Use ?force=1 se realmente quer duplicar.",
      });
    }

    const validacao = validarEntradaManual(req.body);
    if (!validacao.ok) {
      return res.status(400).json({ erro: "dados inválidos", detalhes: validacao.erros });
    }

    const d = validacao.dados;

    // Sanitizar retenções (aplica alíquotas limpas quando consistente com valor)
    const retencoesSanitizadas = sanitizeRetencoes(d.retencoes, {
      valorNominal: d.valorNominal,
      valorLiquido: d.valorLiquido,
    });

    // Salvar backup dos dados antigos antes de sobrescrever
    const dadosAntigos = { ...(nota.dados || {}) };

    // Atualizar dados da nota com o que o usuário editou
    nota.dados = {
      ...nota.dados,
      pessoaCnpjCpf: d.prestadorCnpj,
      fornecedorCnpj: d.prestadorCnpj,
      prestadorCnpj: d.prestadorCnpj,
      cnpjEmitente: d.prestadorCnpj,
      fornecedorNome: d.prestadorNome,
      prestadorNome: d.prestadorNome,
      beneficiarioNome: d.prestadorNome,
      numeroDocumento: d.numeroDocumento,
      serieDocumento: d.serieDocumento,
      dataEmissao: d.dataEmissao + "T00:00:00Z",
      dataVencimento: d.dataVencimento + "T00:00:00Z",
      valorNominal: d.valorNominal,
      valorLiquido: d.valorLiquido,
      valorRetido: d.valorRetidoTotal,
      valorRetidoTotal: d.valorRetidoTotal,
      retencoes: retencoesSanitizadas,
      retencoesDetalhes: retencoesSanitizadas,
      listaRetencoes: retencoesSanitizadas,
      historico: d.historico,
      tipoLancamento: d.tipoLancamento,
      _editadoManualmente: true,
      _editadoEm: new Date().toISOString(),
      _editadoPor: req.user?.email || req.user?._id || "desconhecido",
      _dadosAntesEdicao: dadosAntigos, // backup pra auditoria
    };

    // Resumo pra listagem
    nota.resumo = {
      numero: d.numeroDocumento,
      valor: d.valorNominal,
      cnpj: d.prestadorCnpj,
      tipo: "PDF",
      lancamento: d.tipoLancamento,
      retencoesTotal: d.valorRetidoTotal,
      retencoesQtd: retencoesSanitizadas.length,
    };

    // Montar payload ExternalErp
    const payload = buildExternalErpPayload(nota.dados);
    const faltas = validatePayload(payload);
    if (faltas.length > 0) {
      return res.status(400).json({
        erro: "payload ExternalErp inválido",
        detalhes: faltas,
        payloadPreview: payload,
      });
    }

    // Marcar como processando, salvar, e enviar
    nota.status = "enviando";
    nota.externalErp = nota.externalErp || {};
    nota.externalErp.payload = payload;
    await nota.save();

    let retornoExternalErp;
    try {
      retornoExternalErp = await postInclusaoParcela(payload);
    } catch (e) {
      nota.status = "erro";
      nota.externalErp.retorno = { erro: e.message };
      await nota.save();
      return res.status(502).json({
        erro: "falha ao enviar ao ExternalErp: " + e.message,
        notaId: String(nota._id),
      });
    }

    nota.externalErp.retorno = retornoExternalErp;
    nota.externalErp.ultimaConsulta = new Date().toISOString();
    // tokenId/status dependem da resposta do ExternalErp
    if (retornoExternalErp?.tokenId) nota.externalErp.tokenId = retornoExternalErp.tokenId;
    nota.status = retornoExternalErp?.tokenId ? "enviada" : "erro";
    await nota.save();

    return res.json({
      ok: true,
      notaId: String(nota._id),
      status: nota.status,
      payload,
      retornoExternalErp,
    });
  } catch (e) {
    logger.error("[manual POST]", { error: String(e?.message || e) });
    res.status(500).json({ erro: "erro interno: " + e.message });
  }
});

// -----------------------------------------------------------------------------
// GET /api/nota/:id/manual/preview-payload
// Preview do payload que seria enviado, SEM salvar nada.
// Útil pra UI mostrar o payload antes de clicar "enviar".
// -----------------------------------------------------------------------------
router.post("/:id/manual/preview-payload", requireAuth, async (req, res) => {
  try {
    const validacao = validarEntradaManual(req.body);
    if (!validacao.ok) {
      return res.status(400).json({ erro: "dados inválidos", detalhes: validacao.erros });
    }
    const d = validacao.dados;
    const retencoesSanitizadas = sanitizeRetencoes(d.retencoes, {
      valorNominal: d.valorNominal,
      valorLiquido: d.valorLiquido,
    });
    const dadosCompletos = {
      pessoaCnpjCpf: d.prestadorCnpj,
      fornecedorCnpj: d.prestadorCnpj,
      prestadorCnpj: d.prestadorCnpj,
      fornecedorNome: d.prestadorNome,
      numeroDocumento: d.numeroDocumento,
      serieDocumento: d.serieDocumento,
      dataEmissao: d.dataEmissao + "T00:00:00Z",
      dataVencimento: d.dataVencimento + "T00:00:00Z",
      valorNominal: d.valorNominal,
      valorLiquido: d.valorLiquido,
      valorRetido: d.valorRetidoTotal,
      retencoes: retencoesSanitizadas,
      retencoesDetalhes: retencoesSanitizadas,
      historico: d.historico,
      tipoLancamento: d.tipoLancamento,
    };
    const payload = buildExternalErpPayload(dadosCompletos);
    const faltas = validatePayload(payload);
    return res.json({ payload, faltas, retencoesSanitizadas });
  } catch (e) {
    res.status(500).json({ erro: "erro interno: " + e.message });
  }
});

module.exports = router;

// Exports auxiliares para testes
module.exports.__test__ = {
  parseMoney,
  parsePercent,
  onlyDigits,
  validarEntradaManual,
};

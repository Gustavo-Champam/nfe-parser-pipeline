// backend/lib/parsers/canonical.js
//
// Contrato canônico de saída dos parsers fiscais.
//
// Qualquer parser (ABRASF, PrefSP, NFe SEFAZ, OCR AI, etc.) produz uma
// estrutura `DocumentoFiscalCanonico` com EXATAMENTE estes campos.
// Toda a camada seguinte (consolidação, classificação, montagem do payload
// ExternalErp) consome esta forma única.
//
// Regras:
//  - Campos não encontrados devem vir como null (ou 0 para valores monetários)
//  - NUNCA undefined — undefined quebra asserções de igualdade nos testes
//  - Retenções são sempre array (vazio se não houver)
//  - _rawText é o texto original do documento, usado por validadores ex-post

/**
 * @typedef {Object} RetencaoCanonica
 * @property {number} impostoCodigo       - código ExternalErp (14 IRRF, 45 COFINS, 46 PIS, 48 CSLL, 49 IRRF 1%, 101 ISS)
 * @property {string} impostoNome         - nome legível
 * @property {number} valor               - valor retido em reais (sempre > 0)
 * @property {number} aliquota            - alíquota em percentual (ex: 3.0, 0.65, 1.5)
 * @property {number} baseCalculo         - base de cálculo em reais
 * @property {string} origem              - "xml_abrasf" | "xml_prefsp" | "xml_nfe_sefaz" | "pdf_ocr" | "ia_llm" | "inferencia" | "texto"
 * @property {string|null} evidencia      - descrição curta da evidência (qual tag, qual label OCR, etc.)
 */

/**
 * @typedef {Object} DocumentoFiscalCanonico
 * @property {string} tipo                - "NFE" | "NFSE" | "PDF" | "JSON" | "XML"
 * @property {string} formatoOrigem       - "abrasf_1_00" | "abrasf_2_04" | "prefsp" | "pinhais" | "nfe_sefaz" | "unknown"
 * @property {string} numeroDocumento
 * @property {string} serieDocumento
 * @property {string|null} dataEmissao    - ISO "YYYY-MM-DD"
 * @property {string|null} dataVencimento - ISO "YYYY-MM-DD"
 * @property {string} prestadorCnpj       - 11 ou 14 dígitos (CPF ou CNPJ), só números
 * @property {string|null} prestadorNome
 * @property {string} tomadorCnpj
 * @property {string|null} tomadorNome
 * @property {number} valorNominal        - valor bruto dos serviços
 * @property {number} valorLiquido        - líquido a pagar (após retenções)
 * @property {number} valorRetidoTotal    - soma das retenções (calculado, não lido)
 * @property {RetencaoCanonica[]} retencoes
 * @property {boolean} issRetido          - se o ISS é retido pelo tomador
 * @property {number|null} aliquotaIss    - alíquota ISS em percentual (ex: 5.0)
 * @property {string|null} linhaDigitavel - se presente no documento
 * @property {string|null} codigoBarras   - se presente no documento
 * @property {string|null} historico      - texto livre (discriminação/descrição)
 * @property {string|null} observacoes    - outras informações
 * @property {string|null} codigoServico  - v13: código do serviço (LC 116 "01.05", ou código municipal "2684"). Usado pra resolver REINF.
 * @property {string} _rawText            - texto bruto original (para validador AI)
 * @property {Object} _auditoria          - rastreio do parse
 * @property {string} _auditoria.parser   - qual parser produziu o documento
 * @property {string[]} _auditoria.warnings - avisos não-fatais durante o parse
 */

/**
 * Cria um DocumentoFiscalCanonico vazio com defaults sãos.
 * Use como base e preencha só o que o parser souber.
 */
function createCanonicalDoc() {
  return {
    tipo: "XML",
    formatoOrigem: "unknown",
    numeroDocumento: "",
    serieDocumento: "1",
    dataEmissao: null,
    dataVencimento: null,
    prestadorCnpj: "",
    prestadorNome: null,
    tomadorCnpj: "",
    tomadorNome: null,
    valorNominal: 0,
    valorLiquido: 0,
    valorRetidoTotal: 0,
    retencoes: [],
    issRetido: false,
    aliquotaIss: null,
    linhaDigitavel: null,
    codigoBarras: null,
    historico: null,
    observacoes: null,
    codigoServico: null,
    _rawText: "",
    _auditoria: {
      parser: "unknown",
      warnings: [],
    },
  };
}

/**
 * Recalcula valorRetidoTotal com base nas retenções atuais.
 * Mantém consistência quando retenções são adicionadas/removidas externamente.
 */
function recalcRetencoesTotal(doc) {
  const total = (doc.retencoes || []).reduce(
    (acc, r) => acc + (Number(r.valor) || 0),
    0
  );
  doc.valorRetidoTotal = Number(total.toFixed(2));
  return doc;
}

/**
 * Verifica se o documento é matematicamente consistente.
 * Retorna { consistente: bool, motivo: string, diferenca: number }
 *
 * Tolerância de 1 centavo por retenção (truncamento do ExternalErp).
 */
function checkConsistenciaMatematica(doc) {
  const bruto = Number(doc.valorNominal) || 0;
  const liquido = Number(doc.valorLiquido) || 0;
  const retido = Number(doc.valorRetidoTotal) || 0;

  if (bruto <= 0) {
    return { consistente: false, motivo: "valor_nominal_zero", diferenca: 0 };
  }
  if (liquido > bruto + 0.01) {
    return {
      consistente: false,
      motivo: "liquido_maior_que_bruto",
      diferenca: Number((liquido - bruto).toFixed(2)),
    };
  }

  const liquidoEsperado = Number((bruto - retido).toFixed(2));
  const delta = Math.abs(liquidoEsperado - liquido);
  const tolerancia = Math.max(0.02, (doc.retencoes?.length || 0) * 0.01);

  if (delta > tolerancia) {
    return {
      consistente: false,
      motivo: "liquido_diverge_do_retido",
      diferenca: Number((liquido - liquidoEsperado).toFixed(2)),
    };
  }
  return { consistente: true, motivo: "ok", diferenca: 0 };
}

module.exports = {
  createCanonicalDoc,
  recalcRetencoesTotal,
  checkConsistenciaMatematica,
};

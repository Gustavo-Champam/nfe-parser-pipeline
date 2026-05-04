// backend/lib/externalErp/payload.js
//
// Monta o payload de DocumentoFinanceiroIntegracaoLayout para o ExternalErp.
//
// CORREÇÕES DESTA VERSÃO:
//  1. pickSafestAliquotaForExternalErp sem loop — matemática exata via BigInt
//  2. computeExternalErpTruncatedTaxCents sem bug de "alíquota inteira = scale5"
//  3. findAliquotaRangeForExactExternalErpValue com BigInt puro
//  4. formatDateToMidnightUTC usa getUTCFullYear (não local)
//  5. parseDateToIso só aceita formatos explícitos (DD/MM/YYYY, YYYY-MM-DD, ISO)
//  6. Consome DocumentoFiscalCanonico (novo contrato) como entrada principal
//  7. Mantém retrocompatibilidade com campos legados (valorNominal, retencoesDetalhes)

const {
  sanitizeRetencoes,
  classificarDocumentoFiscal,
} = require("../../utils/retencoes");

const asStr = (v) => (v === undefined || v === null ? "" : String(v));
const onlyDigits = (s) => (s || "").toString().replace(/\D+/g, "");

const DEFAULTS = {
  CONF_DOC_NORMAL: process.env.ERP_CONF_DOC || "INCLUSAO_CPA",
  CONF_DOC_RETENCAO:
    process.env.ERP_CONF_DOC_RETENCAO || "INCLUSAO_CPA_RETENCAO",
  CONF_PARC_NORMAL: process.env.ERP_CONF_PARC || "PARCELA_FINANCEIRA",
  CONF_PARC_RETENCAO:
    process.env.ERP_CONF_PARCELA_RETENCAO || "PARCELA_FINANCEIRA_RETENCAO",
  CONF_LANC_NORMAL: process.env.ERP_CONF_LANC || "LANCAMENTO_FINANCEIRO",
  CONF_LANC_RETENCAO:
    process.env.ERP_CONF_LANC_RETENCAO || "LANCTO_FINANCEIRO_RETENCAO",
  CONF_CC_NORMAL: process.env.ERP_CONF_CC || "LANC_FINANCEIRO_CC",
  CONF_CC_RETENCAO: process.env.ERP_CONF_CC_RETENCAO || "LANCTO_CC_RETENCAO",
  CONF_RETENCAO: String(process.env.ERP_CONF_TRIBUTOS_RETENCAO || "23"),
};

// ============================================================
// v10: Mapa ImpostoCodigo → CodigoReceita
//
// Descoberto em 22/04/2026 analisando lançamentos reais do ExternalErp
// (historical real-world cases):
//   - IRRF retido PJ → 1708
//   - PIS/COFINS/CSLL servicos tomados PJ → 5952
//   - ISS → código municipal (varia, fica 0000 se não informado)
//
// Por que isso importa:
//   Antes, todas as retenções saíam com CodigoReceita="0000" (vazio).
//   O ExternalErp não reconhecia e CRIAVA linhas duplicadas com código padrão
//   dele (IRRF 1% R$ 18,75 aparecia do lado de nossa linha correta 1,5%).
//   Com o código certo, o ExternalErp aceita nossa linha direto e não duplica.
//
// Override: se a retenção vier com codigoReceita explícito, respeitamos.
// ============================================================
const CODIGO_RECEITA_POR_IMPOSTO = {
  14: "1708",   // IRRF - Serviços tomados PJ
  45: "5952",   // COFINS - PIS/COFINS/CSLL serviços PJ (mesma rubrica)
  46: "5952",   // PIS
  48: "5952",   // CSLL
  // 101: ISS - não tem código federal, varia por município; fica 0000
  // 47 (INSS): tem código próprio, mas sem cadastrado na tabela ainda
};

function resolveCodigoReceita(ret) {
  // 1. Se vier explícito, respeita (override manual)
  const explicito = String(ret.codigoReceita || "").trim();
  if (explicito && explicito !== "0000") return explicito;

  // 2. Busca no mapa por impostoCodigo
  const imp = Number(ret.impostoCodigo);
  const codigo = CODIGO_RECEITA_POR_IMPOSTO[imp];
  if (codigo) return codigo;

  // 3. Fallback: mantém 0000 (comportamento antigo)
  return "0000";
}

// ==================== MATEMÁTICA FISCAL ====================

function parseDecimalInput(v) {
  if (v === undefined || v === null || v === "") return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const s = String(v).trim();
  if (!s) return 0;
  // "1.234,56" ou "1234,56" -> 1234.56 ; "1234.56" -> 1234.56
  let clean = s.replace(/R\$/gi, "").replace(/\s/g, "");
  if (clean.includes(",")) {
    clean = clean.replace(/\./g, "").replace(",", ".");
  }
  const n = Number(clean);
  return Number.isFinite(n) ? n : 0;
}

function toCents(v) {
  return Math.round((parseDecimalInput(v) + Number.EPSILON) * 100);
}

function centsToMoney(cents) {
  return Number((Number(cents || 0) / 100).toFixed(2));
}

function normalizeMoney(v) {
  return centsToMoney(toCents(v));
}

function toAliquotaScale5(v) {
  return Math.max(0, Math.round(parseDecimalInput(v) * 100000));
}

function scale5ToAliquota(scale5) {
  return Number((Number(scale5 || 0) / 100000).toFixed(5));
}

// ==========================================================================
// MODO DE CÁLCULO DO ERP
// ==========================================================================
//
// A ExternalErp respondeu no chamado 2546814 que:
//
//   1. O cálculo SEMPRE é: (base_acumulada * aliquota) - retido_acumulado_no_periodo.
//      Para a PRIMEIRA nota do período, equivale a base_atual * aliquota.
//      Para as seguintes, depende do histórico do imposto.
//
//   2. A tag <Valor> enviada NÃO é preservada — sempre é recalculada.
//      "Não existe parametrização para forçar o sistema a preservar
//       e gravar exatamente o valor enviado pela integração no XML."
//
//   3. O arredondamento é parametrizado no CADASTRO DO IMPOSTO no ERP.
//      Modo padrão atual do cliente: ARREDONDAMENTO (half-up, não truncamento).
//
// IMPLICAÇÃO NO NOSSO CÓDIGO:
//   - Não faz sentido "ajustar" a alíquota para forçar truncamento bater.
//     Mandamos a alíquota LIMPA da lei (1.5%, 3.0%, 0.65%, 1.0%).
//     Deixamos o ExternalErp calcular do jeito configurado lá.
//
//   - A função `computeExternalErpCalculatedTaxCents` reflete o modo configurado
//     no cliente (arredondamento). Se o cliente mudar pra truncamento, basta
//     trocar a env ERP_ROUNDING_MODE.
// ==========================================================================

const ERP_ROUNDING_MODE = (process.env.ERP_ROUNDING_MODE || "round").toLowerCase();
// "round" = half-up (padrão atual do cliente confirmado via chamado ExternalErp)
// "truncate" = floor (modo alternativo, se o cliente reconfigurar o ERP)

/**
 * Calcula o valor do imposto do mesmo jeito que o ExternalErp calcularia para
 * UMA nota isolada (sem acumulação do período).
 *
 * Use isso APENAS para validação local/referência.
 * O ExternalErp real usa acumulação por período e a matemática pode divergir
 * em até R$ 0,01 a partir da 2ª nota do período no ERP.
 *
 * HEURÍSTICA DE ENTRADA: se `aliquotaValueOrScale5` é inteiro > 100, é
 * scale5 (ex.: 300000 = 3%). Caso contrário é alíquota em percentual humano
 * (3.0, 1.5, 0.65). Corrige o bug em que 3.0 (inteiro) era tratado como
 * scale5=3 e truncava tudo pra zero.
 *
 * @param {number|string} baseValue - base em reais
 * @param {number|string} aliquotaValueOrScale5 - alíquota em % ou scale5
 * @param {string} [mode] - "round" (half-up) ou "truncate" (floor).
 *                         Default = ERP_ROUNDING_MODE
 */
function computeExternalErpCalculatedTaxCents(
  baseValue,
  aliquotaValueOrScale5,
  mode = ERP_ROUNDING_MODE
) {
  const baseCents = toCents(baseValue);
  const x = Number(aliquotaValueOrScale5);
  const aliquotaScale5 =
    Number.isInteger(x) && x > 100 ? x : toAliquotaScale5(aliquotaValueOrScale5);

  if (baseCents <= 0 || aliquotaScale5 <= 0) return 0;

  const numerator = BigInt(baseCents) * BigInt(aliquotaScale5);
  const denominator = 10000000n;
  const inteiro = numerator / denominator;
  const resto = numerator % denominator;

  if (mode === "truncate") {
    return Number(inteiro);
  }
  // "round" half-up (padrão): se resto >= metade, soma 1.
  return Number(inteiro + (resto * 2n >= denominator ? 1n : 0n));
}

// Alias retrocompatível (código antigo pode importar este nome).
// Apesar do nome "truncated", usa o modo configurado via env.
function computeExternalErpTruncatedTaxCents(baseValue, aliquotaValueOrScale5) {
  return computeExternalErpCalculatedTaxCents(baseValue, aliquotaValueOrScale5);
}

/**
 * Alias do cálculo arredondado — mantido pra compatibilidade.
 * Use computeExternalErpCalculatedTaxCents diretamente para clareza.
 */
function computeRoundedTaxCents(baseValue, aliquotaValue) {
  return computeExternalErpCalculatedTaxCents(baseValue, aliquotaValue, "round");
}

/**
 * Dado (base, target), devolve o range de alíquotas (em scale5) que,
 * com o arredondamento do ExternalErp, produzem exatamente `target`.
 *
 * Mantida pra diagnóstico / testes, mas NÃO é usada mais no fluxo principal
 * porque agora mandamos alíquota limpa (lei) e deixamos o ExternalErp calcular.
 */
function findAliquotaRangeForExactExternalErpValue(
  baseValue,
  targetValue,
  mode = ERP_ROUNDING_MODE
) {
  const baseCents = toCents(baseValue);
  const targetCents = toCents(targetValue);
  if (baseCents <= 0 || targetCents < 0) return null;

  const B = BigInt(baseCents);
  const T = BigInt(targetCents);
  const SCALE = 10000000n;

  if (mode === "truncate") {
    // floor(B*s/SCALE) == T  <=>  T*SCALE <= B*s < (T+1)*SCALE
    const minNum = T * SCALE;
    const minScale5 = Number(minNum / B + (minNum % B === 0n ? 0n : 1n));
    const maxNum = (T + 1n) * SCALE - 1n;
    const maxScale5 = Number(maxNum / B);
    if (minScale5 > maxScale5) return null;
    return { minScale5, maxScale5 };
  }

  // round half-up: round(B*s/SCALE) == T
  //   <=>  T - 0.5 <= B*s/SCALE < T + 0.5
  //   <=>  (2T - 1) * SCALE <= 2*B*s < (2T + 1) * SCALE
  // Trabalhamos em inteiros com B*s (em 2*SCALE):
  const minNum = (2n * T - 1n) * SCALE;
  const maxNum = (2n * T + 1n) * SCALE - 1n;
  const twoB = 2n * B;
  const minScale5 = Number(minNum / twoB + (minNum % twoB === 0n ? 0n : 1n));
  const maxScale5 = Number(maxNum / twoB);
  if (minScale5 > maxScale5) return null;
  return { minScale5, maxScale5 };
}

/**
 * Escolhe a alíquota pra enviar no payload ExternalErp.
 *
 * ESTRATÉGIA ATUAL (baseada no chamado 2546814):
 *   - Sempre mandamos a alíquota LIMPA (da lei): 1.5, 3.0, 0.65, 1.0, 2.5...
 *   - O ExternalErp recalcula de qualquer jeito, então "ajustar" pra forçar o
 *     valor bater é inútil e gera números feios (1.50002, 3.00003, etc.)
 *     que confundem contadores na conferência.
 *
 * Parâmetro `strictMatch=true` permite ligar o modo antigo (alíquota
 * ajustada pra bater com o target) — usado só em testes e validação.
 */
function pickSafestAliquotaForExternalErp(
  baseValue,
  targetValue,
  originalAliquota = 0,
  opts = {}
) {
  const strict = opts.strictMatch === true;
  const modo = opts.mode || ERP_ROUNDING_MODE;

  // Modo padrão: devolve a alíquota original sem mexer.
  // Alíquota boa é alíquota da lei, não alíquota que "engana" o ExternalErp.
  if (!strict) {
    return Number(originalAliquota) || 0;
  }

  // Modo strictMatch (opcional, legado): tenta ajustar para bater
  const targetCents = toCents(targetValue);
  if (targetCents <= 0) return originalAliquota;

  if (
    computeExternalErpCalculatedTaxCents(baseValue, originalAliquota, modo) ===
    targetCents
  ) {
    return originalAliquota;
  }

  const range = findAliquotaRangeForExactExternalErpValue(baseValue, targetValue, modo);
  if (!range) {
    const baseCents = toCents(baseValue);
    if (baseCents <= 0) return originalAliquota;
    return Number(((targetValue / baseValue) * 100).toFixed(5));
  }

  const originalScale5 = toAliquotaScale5(originalAliquota);
  if (originalScale5 >= range.minScale5 && originalScale5 <= range.maxScale5) {
    return originalAliquota;
  }
  return scale5ToAliquota(range.minScale5);
}

// ==================== HELPERS DE DOCUMENTO / DATAS ====================

function normalizePessoaDoc(raw) {
  const digits = onlyDigits(raw);
  if (!digits) return "";
  if (digits.length <= 11) return digits;
  if (digits.length < 14) return digits.padStart(14, "0");
  if (digits.length > 14) return digits.slice(-14);
  return digits;
}

function formatDateToMidnightUTC(dateObj) {
  const yyyy = dateObj.getUTCFullYear();
  const mm = String(dateObj.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dateObj.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}T00:00:00.000Z`;
}

function parseDateToIso(v, fallbackIso) {
  if (!v) return fallbackIso;
  const s = String(v).trim();

  // DD/MM/YYYY
  const mBr = /^([0-3]\d)\/([01]\d)\/(\d{4})$/.exec(s);
  if (mBr) return `${mBr[3]}-${mBr[2]}-${mBr[1]}T00:00:00.000Z`;

  // YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T00:00:00.000Z`;

  // ISO completo com hora / tz
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) return formatDateToMidnightUTC(d);
  }

  return fallbackIso;
}

// ==================== CLASSIFICAÇÃO ====================

function resolveLancamentoTipo(r = {}) {
  const preferencia = String(
    r.tipoLancamento || r.lancamentoTipo || "auto"
  )
    .trim()
    .toLowerCase();

  const classificacao = classificarDocumentoFiscal({
    dados: r,
    retencoesDetalhes:
      r.retencoes || r.retencoesDetalhes || r.listaRetencoes || [],
    preferencia,
  });

  return {
    isRetencao: classificacao.classificacao === "RETENCAO",
    isRevisao: classificacao.classificacao === "REVISAO",
    origem: preferencia === "auto" ? "auto" : "manual",
    classificacao,
  };
}

// ==================== BUILDERS ====================

function buildPayloadNormal(r, baseVars) {
  const {
    CNPJ_EMP,
    CNPJ_FIL,
    dataEmissao,
    dataEntrada,
    dataVenc,
    pessoaDoc,
    historicoDefault,
  } = baseVars;

  // Para nota NORMAL (sem retenção), o convencional no ExternalErp é líquido = bruto.
  // Se o chamador passou valorLiquido explícito E ele é MENOR que o nominal
  // (indicando desconto/abatimento real, não retenção), preservamos.
  // Se valorLiquido > valorNominal, é erro de dado — ignoramos e usamos nominal.
  const nominal = normalizeMoney(
    r.valorNominal ?? r.valorBruto ?? r.valor ?? r.valorLiquido ?? 0
  );
  const liquidoInformado = Number(r.valorLiquido) > 0 ? normalizeMoney(r.valorLiquido) : 0;
  const liquido =
    liquidoInformado > 0 && liquidoInformado <= nominal ? liquidoInformado : nominal;

  return {
    CnpjEmpresa: CNPJ_EMP,
    CodigoConfiguracao: DEFAULTS.CONF_DOC_NORMAL,
    Handle: 0,
    FilialCnpj: CNPJ_FIL,
    PessoaCnpjCpf: pessoaDoc,
    OperacaoCodigoReduzido: Number(process.env.ERP_OPERACAO_NORMAL || 0),
    TipoRegistro: 0,
    TipoMovimento: 0,
    EntradaSaida: "E",
    TipoDocumentoCodigo: Number(process.env.ERP_TIPO_DOC_DEFAULT || 1),
    DataEmissao: dataEmissao,
    DataEntrada: dataEntrada,
    ValorNominal: nominal,
    ValorLiquido: liquido,
    ValorMoeda: 0,
    NumeroDocumento: asStr(
      r.numeroDocumento || r.numero || r.nfNumero || `API-${Date.now()}`
    ),
    SerieDocumento: asStr(r.serieDocumento || r.serie || "1"),
    Historico: historicoDefault,
    ContaContabilEspecialCodigo: 0,
    Identificador: asStr(
      r.identificador ||
        r.numeroDocumento ||
        r.numero ||
        r.nfNumero ||
        `API-${Date.now()}`
    ),
    ParcelasFinanceiras: [
      (() => {
        const parcela = {
          CnpjEmpresa: CNPJ_EMP,
          CodigoConfiguracao: DEFAULTS.CONF_PARC_NORMAL,
          Handle: 0,
          NumeroParcela: 1,
          Valor: liquido,
          ValorMoeda: 0,
          DataVencimento: dataVenc,
          VencimentoProrrogado: dataVenc,
          DocumentoSuspenso: false,
          TipoCobrancaCodigo: Number(r.formaPagamentoCodigo || 0),
          ParcelaDigitada: "1",
          Status: String(process.env.ERP_STATUS_PARCELA || "EmAberto"),
        };

        // v11: FormaLiquidacaoCodigo + Boletos (igual retenção)
        const formaLiq = resolveFormaLiquidacaoCodigo(r);
        if (formaLiq) parcela.FormaLiquidacaoCodigo = formaLiq;

        const boletos = buildBoletosArray(r, { CNPJ_EMP, dataEmissao });
        if (boletos.length) parcela.Boletos = boletos;

        return parcela;
      })(),
    ],
    LancamentosFinanceiros: [
      {
        CnpjEmpresa: CNPJ_EMP,
        CodigoConfiguracao: DEFAULTS.CONF_LANC_NORMAL,
        Handle: 0,
        ContaFinanceiraCodigo: Number(
          r.contaFinanceiraCodigo ??
            process.env.ERP_CONTA_FINANCEIRA_DEFAULT ??
            111
        ),
        Natureza: 0,
        Valor: liquido,
        ValorMoeda: 0,
        Historico: "CONTA FINANCEIRA 1",
        LancamentosFinanceirosCC: [
          {
            CnpjEmpresa: CNPJ_EMP,
            CodigoConfiguracao: DEFAULTS.CONF_CC_NORMAL,
            Handle: 0,
            CentroCustoCodigo: Number(
              r.centroCustoCodigo ?? process.env.ERP_CC_DEFAULT ?? 1041
            ),
            ProjetoCodigoReduzido: 0,
            Percentual: 100,
            Valor: liquido,
            ValorMoeda: 0,
            Historico: historicoDefault,
          },
        ],
      },
    ],
  };
}

function buildPayloadRetencao(r, baseVars) {
  const {
    CNPJ_EMP,
    CNPJ_FIL,
    dataEmissao,
    dataEntrada,
    dataVenc,
    pessoaDoc,
    historicoDefault,
  } = baseVars;

  const valorNominalCents = toCents(r.valorNominal ?? 0);
  const valorLiquidoInformadoCents = toCents(r.valorLiquido ?? 0);

  // Aceita o novo campo `retencoes` (canônico) ou os antigos legados
  const listaRetencoesEntrada = sanitizeRetencoes(
    r.retencoes || r.retencoesDetalhes || r.listaRetencoes || []
  );

  const listaRetencoesCorrigida = listaRetencoesEntrada
    .map((ret) => {
      const baseCalculoCents =
        toCents(ret.baseCalculo) > 0 ? toCents(ret.baseCalculo) : valorNominalCents;

      if (baseCalculoCents <= 0) return null;

      const baseCalculo = centsToMoney(baseCalculoCents);
      const valorInformadoCents = toCents(ret.valor);

      const valorDesejadoCents =
        valorInformadoCents > 0
          ? valorInformadoCents
          : computeRoundedTaxCents(baseCalculo, ret.aliquota);

      if (valorDesejadoCents <= 0) return null;

      const valorDesejado = centsToMoney(valorDesejadoCents);

      const aliquotaFinal = pickSafestAliquotaForExternalErp(
        baseCalculo,
        valorDesejado,
        ret.aliquota
      );

      return {
        ...ret,
        baseCalculo,
        valor: valorDesejado,
        aliquota: aliquotaFinal,
        deducaoBase: centsToMoney(toCents(ret.deducaoBase || 0)),
      };
    })
    .filter(Boolean);

  const totalRetidoCents = listaRetencoesCorrigida.reduce(
    (acc, item) => acc + toCents(item.valor),
    0
  );

  const valorLiquidoCents =
    valorLiquidoInformadoCents > 0
      ? valorLiquidoInformadoCents
      : Math.max(0, valorNominalCents - totalRetidoCents);

  const valorNominal = centsToMoney(valorNominalCents);
  const valorLiquido = centsToMoney(valorLiquidoCents);

  return {
    CnpjEmpresa: CNPJ_EMP,
    CodigoConfiguracao: DEFAULTS.CONF_DOC_RETENCAO,
    Handle: 0,
    FilialCnpj: CNPJ_FIL,
    PessoaCnpjCpf: pessoaDoc,
    OperacaoCodigoReduzido: Number(process.env.ERP_OPERACAO_RETENCAO || 106),
    TipoRegistro: 0,
    TipoMovimento: 0,
    EntradaSaida: "E",
    TipoDocumentoCodigo: Number(process.env.ERP_TIPO_DOC_RETENCAO || 11),
    DataEmissao: dataEmissao,
    DataEntrada: dataEntrada,
    ValorNominal: valorNominal,
    ValorLiquido: valorLiquido,
    ValorMoeda: 0,
    NumeroDocumento: asStr(
      r.numeroDocumento || r.numero || r.nfNumero || `API-${Date.now()}`
    ),
    SerieDocumento: asStr(r.serieDocumento || r.serie || "1"),
    Historico: historicoDefault,
    ContaContabilEspecialCodigo: 0,
    Identificador: asStr(
      r.identificador ||
        r.numeroDocumento ||
        r.numero ||
        r.nfNumero ||
        `API-${Date.now()}`
    ),
    ParcelasFinanceiras: [
      (() => {
        const parcela = {
          CnpjEmpresa: CNPJ_EMP,
          CodigoConfiguracao: DEFAULTS.CONF_PARC_RETENCAO,
          Handle: 0,
          NumeroParcela: 1,
          Valor: valorLiquido,
          ValorMoeda: 0,
          DataVencimento: dataVenc,
          VencimentoProrrogado: dataVenc,
          DocumentoSuspenso: false,
          TipoCobrancaCodigo: Number(r.formaPagamentoCodigo || 0),
          ParcelaDigitada: "1",
          Status: String(process.env.ERP_STATUS_PARCELA || "EmAberto"),
        };

        // v11: FormaLiquidacaoCodigo (PIX/boleto/TED) — só adiciona se tiver valor
        const formaLiq = resolveFormaLiquidacaoCodigo(r);
        if (formaLiq) parcela.FormaLiquidacaoCodigo = formaLiq;

        // v11: Boletos — só adiciona se tiver linha digitável ou código de barras
        const boletos = buildBoletosArray(r, { CNPJ_EMP, dataEmissao });
        if (boletos.length) parcela.Boletos = boletos;

        return parcela;
      })(),
    ],
    LancamentosFinanceiros: [
      {
        CnpjEmpresa: CNPJ_EMP,
        CodigoConfiguracao: DEFAULTS.CONF_LANC_RETENCAO,
        Handle: 0,
        ContaFinanceiraCodigo: Number(
          r.contaFinanceiraCodigo ??
            process.env.ERP_CONTA_FINANCEIRA_DEFAULT ??
            111
        ),
        Natureza: 0,
        Valor: valorLiquido,
        ValorMoeda: 0,
        Historico: "CONTA FINANCEIRA 1",
        LancamentosFinanceirosCC: [
          {
            CnpjEmpresa: CNPJ_EMP,
            CodigoConfiguracao: DEFAULTS.CONF_CC_RETENCAO,
            Handle: 0,
            CentroCustoCodigo: Number(
              r.centroCustoCodigo ?? process.env.ERP_CC_DEFAULT ?? 1041
            ),
            ProjetoCodigoReduzido: 0,
            Percentual: 100,
            Valor: valorLiquido,
            ValorMoeda: 0,
            Historico: historicoDefault,
          },
        ],
      },
    ],
    Retencoes: listaRetencoesCorrigida.map((ret) => ({
      CnpjEmpresa: CNPJ_EMP,
      CodigoConfiguracao: String(
        ret.codigoConfiguracao || DEFAULTS.CONF_RETENCAO
      ),
      Handle: 0,
      ImpostoCodigo: ret.impostoCodigo,
      CodigoReceita: resolveCodigoReceita(ret),
      // v14.2: arredonda alíquota pra 2 casas quando seguro (evita 1.50001)
      Aliquota: prettifyAliquota(ret.aliquota, ret.baseCalculo, ret.valor),
      BaseCalculo: normalizeMoney(ret.baseCalculo),
      BaseCalculoAcumulada: normalizeMoney(ret.baseCalculo),
      Valor: normalizeMoney(ret.valor),
      DeducaoBase: normalizeMoney(ret.deducaoBase || 0),
      Vencimento: parseDateToIso(ret.vencimento, dataVenc),
      Competencia: parseDateToIso(ret.competencia, dataEmissao),
    })),
  };
}

// v14.2: Embelezamento final da alíquota antes de montar payload pro ExternalErp.
// Testa se a alíquota arredondada (a 2, 3 ou 4 casas) ainda gera o MESMO
// valor em centavos que a alíquota original quando aplicada à base.
// Se gerar, usa a versão bonita. Se não gerar, mantém a original.
//
// Exemplo que funciona:
//   base=9065.96, aliquota=1.50001, valor=135.99
//   1.5%  × 9065.96 = 135.9894 → arredonda 135.99 ✅ (bate!) → usa 1.5
//
// Exemplo que NÃO pode arredondar:
//   base=100, aliquota=1.505, valor=1.51
//   1.5%  × 100 = 1.50 → arredonda 1.50 ❌ (não bate 1.51) → mantém 1.505
//
// Isso protege contra divergência de centavos que o ExternalErp poderia apontar
// se ele recalcular o valor usando a alíquota que enviamos.
function prettifyAliquota(aliquotaRaw, baseValue, valorRetido) {
  const aliquota = Number(aliquotaRaw);
  if (!Number.isFinite(aliquota) || aliquota <= 0) return aliquota;

  // Se já tá "bonita" (2 casas ou menos), não mexe
  const str = String(aliquota);
  if (!str.includes(".") || str.split(".")[1].length <= 2) return aliquota;

  const baseCents = toCents(baseValue);
  const valorCents = toCents(valorRetido);
  if (baseCents <= 0 || valorCents <= 0) return aliquota;

  // Tenta arredondar progressivamente: 2 casas, depois 3, depois 4
  for (const casas of [2, 3, 4]) {
    const fator = Math.pow(10, casas);
    const candidata = Math.round(aliquota * fator) / fator;
    if (candidata <= 0) continue;

    // Replica o cálculo que o ExternalErp faria com essa alíquota candidata
    const recalculadoCents = computeRoundedTaxCents(baseValue, candidata);

    // Se bate com o valor que enviamos (dentro de 1 centavo de tolerância), usa
    if (Math.abs(recalculadoCents - valorCents) <= 1) {
      return candidata;
    }
  }

  // Nenhum arredondamento seguro — mantém original
  return aliquota;
}


function buildExternalErpPayload(r = {}) {
  const todayIso = formatDateToMidnightUTC(new Date());
  const dataEmissao = parseDateToIso(r.dataEmissao, todayIso);
  const dataVenc = parseDateToIso(
    r.dataVencimento || r.vencimento || r.dataEmissao,
    dataEmissao
  );

  const tipoResolvido = resolveLancamentoTipo(r);
  const isRetencao = tipoResolvido.isRetencao || Number(r._issForcado) > 0;

  // Aceita tanto o canônico novo (prestadorCnpj) quanto os campos antigos
  const pessoaDocExtraida = normalizePessoaDoc(
    r.pessoaCnpjCpf ||
      r.prestadorCnpj ||
      r.cnpjEmitente ||
      r.fornecedorCnpj ||
      ""
  );

  const baseVars = {
    CNPJ_EMP: asStr(process.env.ERP_EMPRESA_CNPJ || "12.345.678/0001-90"),
    CNPJ_FIL: asStr(process.env.ERP_FILIAL_CNPJ || "12.345.678/0001-90"),
    dataEmissao,
    dataEntrada: todayIso,
    dataVenc,
    pessoaDoc: pessoaDocExtraida,
    historicoDefault: (() => {
      if (r.historico) return r.historico;
      if (r.numeroDocumento) {
        return `DOC FISCAL ${r.prestadorNome || r.fornecedorNome || ""} ${
          r.numeroDocumento
        }`.trim();
      }
      return isRetencao
        ? `DOC FISCAL ${r.numeroDocumento || ""}`.trim()
        : "DOC POR API";
    })(),
  };

  const payload = isRetencao
    ? buildPayloadRetencao(r, baseVars)
    : buildPayloadNormal(r, baseVars);

  // v11: CamposAdicionais com R-4000/R-2000 (EFD-REINF)
  // Só adiciona se tiver dados + se os nomes dos campos estiverem configurados
  // no .env (ERP_CAMPO_R4000_NOME / ERP_CAMPO_R2000_NOME)
  const camposReinf = buildCamposAdicionaisREINF(r);
  if (camposReinf.length) {
    payload.CamposAdicionais = camposReinf;
  }

  payload.__meta = {
    classificacaoFiscal: tipoResolvido.classificacao.classificacao,
    motivoClassificacao: tipoResolvido.classificacao.motivo,
    pessoaDocExtraida,
    reinfSent: camposReinf.length > 0,
  };

  return payload;
}

// ==================== VALIDAÇÃO ====================

/**
 * Valida o payload antes de enviar.
 *
 * Retorna array de strings com as FALTAS (erros que impedem o envio).
 * Avisos (diferenças de ≤ R$ 0,01 que o ExternalErp vai recalcular) NÃO
 * bloqueiam o envio — são só registrados pra auditoria.
 *
 * CONTEXTO — chamado ExternalErp 2546814:
 *   O ExternalErp ignora a tag <Valor> e recalcula usando BaseCalculoAcumulada
 *   × Alíquota com acumulação por período. Não adianta falhar nosso envio
 *   por 1 centavo de diferença — o ERP vai sobrescrever de qualquer jeito.
 */

// v10.1: Lista de CNPJs da Acme que NUNCA podem aparecer como fornecedor.
// Se isso acontecer, é bug de extração (fornecedor virou Acme).
// Causa o erro "Existe mais uma pessoa com este Cnpj/Cpf cadastrado" no ExternalErp,
// porque a Acme está cadastrada como Empresa, não como Fornecedor.
const CNPJS_ACME = [
  "12345678000190", // ACME CORP
  "98765432000110", // ACME LTDA (former name) (razão antiga)
];

function isCnpjDaAcme(cnpj) {
  const limpo = onlyDigits(cnpj);
  return CNPJS_ACME.includes(limpo);
}

// ============================================================
// v11: Helpers pra campos novos descobertos via Swagger ExternalErp
// ============================================================

/**
 * Monta array Boletos[] pra parcela, quando tiver linha digitável/código de barras.
 * Schema Swagger:
 *   {
 *     BancoCodigo: int,
 *     DataEmissao: datetime,
 *     CodigoBarras: string,
 *     LinhaDigitavel: string,
 *     NossoNumeroInicial: string,
 *     NumeroBanco: string,
 *     CnpjEmpresa: string,
 *     CodigoConfiguracao: string
 *   }
 *
 * Retorna [] se não tiver dados de boleto (não envia nó vazio).
 */
function buildBoletosArray(r, baseVars) {
  const linhaDigitavel = asStr(r.linhaDigitavel || r.linha_digitavel || "").replace(/\D/g, "");
  const codigoBarras = asStr(r.codigoBarras || r.codigo_barras || r.barCode || "").replace(/\D/g, "");

  // Só cria Boleto se tiver pelo menos linha digitável OU código de barras
  if (!linhaDigitavel && !codigoBarras) return [];

  // Linha digitável padrão brasileira: 47 dígitos (bancário) ou 48 (concessionária)
  // Código de barras: 44 dígitos
  if (linhaDigitavel && ![47, 48].includes(linhaDigitavel.length)) {
    // formato suspeito, melhor não enviar do que enviar errado
    return [];
  }
  if (codigoBarras && codigoBarras.length !== 44) {
    return [];
  }

  // v14.1 — HOTFIX crítico:
  // Se ERP_CONF_BOLETO e boletoCodigoConfiguracao estiverem VAZIOS, não enviamos
  // o array de Boletos. Motivo: muitas implantações ExternalErp não têm uma configuração
  // chamada "BOLETO_PADRAO" cadastrada, e enviar com esse nome faz o ExternalErp rejeitar
  // o documento inteiro com erro:
  //   "Não existe uma configuração para este tipo de integração.
  //    Código tipo integração: 19
  //    Código de configuração da estrutura: BOLETO_PADRAO"
  //
  // Com esse guard, se o admin não preencher explicitamente o nome da configuração
  // que existe no ExternalErp da empresa, simplesmente OMITIMOS o array de Boletos.
  // A nota ainda é integrada com sucesso; o boleto é cadastrado manualmente depois
  // (ou pago direto pelo banco). Quando o admin descobrir o nome correto da
  // configuração (perguntando ao suporte ExternalErp), basta preencher ERP_CONF_BOLETO
  // no .env — nenhuma mudança de código necessária.
  const codigoConfig = asStr(
    r.boletoCodigoConfiguracao || process.env.ERP_CONF_BOLETO || ""
  );
  if (!codigoConfig) {
    if (String(process.env.ERP_DEBUG || "0") === "1") {
      console.warn(
        `[boleto] ERP_CONF_BOLETO vazio — omitindo array Boletos (linha digitável detectada: ${linhaDigitavel.slice(0, 8)}...). ` +
        `Pra integrar boletos automaticamente, descubra o CodigoConfiguracao de boleto cadastrado no seu ExternalErp e preencha ERP_CONF_BOLETO no .env.`
      );
    }
    return [];
  }

  // Código do banco: primeiros 3 dígitos do código de barras OU da linha digitável
  let bancoCodigo = Number(r.bancoCodigo || 0);
  if (!bancoCodigo && codigoBarras) {
    bancoCodigo = Number(codigoBarras.substring(0, 3)) || 0;
  } else if (!bancoCodigo && linhaDigitavel) {
    bancoCodigo = Number(linhaDigitavel.substring(0, 3)) || 0;
  }

  return [{
    CnpjEmpresa: baseVars.CNPJ_EMP,
    CodigoConfiguracao: codigoConfig,
    Handle: 0,
    BancoCodigo: bancoCodigo,
    DataEmissao: baseVars.dataEmissao,
    CodigoBarras: codigoBarras || "",
    LinhaDigitavel: linhaDigitavel || "",
    NossoNumeroInicial: asStr(r.nossoNumero || ""),
    NumeroBanco: asStr(r.numeroBanco || bancoCodigo || ""),
  }];
}

/**
 * v11: Mapeia "formaPagamento" (PIX/boleto/TED/etc) → FormaLiquidacaoCodigo do ExternalErp.
 * Os códigos padrão são configuráveis via .env porque variam de implantação.
 * when the ERP team confirms os códigos dele, só ajustar no .env.
 */
const FORMA_LIQUIDACAO_PADRAO = {
  pix: String(process.env.ERP_FORMA_LIQ_PIX || ""),
  boleto: String(process.env.ERP_FORMA_LIQ_BOLETO || ""),
  ted: String(process.env.ERP_FORMA_LIQ_TED || ""),
  doc: String(process.env.ERP_FORMA_LIQ_DOC || ""),
  debito: String(process.env.ERP_FORMA_LIQ_DEBITO || ""),
  cartao: String(process.env.ERP_FORMA_LIQ_CARTAO || ""),
};

function resolveFormaLiquidacaoCodigo(r) {
  // Se vier explícito no canonical, respeita
  if (r.formaLiquidacaoCodigo) return String(r.formaLiquidacaoCodigo);

  const forma = String(r.formaPagamento || r.forma_pagamento || "").toLowerCase().trim();
  if (!forma) return "";

  // Normaliza variações comuns
  if (/pix/.test(forma)) return FORMA_LIQUIDACAO_PADRAO.pix;
  if (/boleto|banc[aá]rio/.test(forma)) return FORMA_LIQUIDACAO_PADRAO.boleto;
  if (/\bted\b/.test(forma)) return FORMA_LIQUIDACAO_PADRAO.ted;
  if (/\bdoc\b/.test(forma)) return FORMA_LIQUIDACAO_PADRAO.doc;
  if (/d[eé]bito/.test(forma)) return FORMA_LIQUIDACAO_PADRAO.debito;
  if (/cart[aã]o/.test(forma)) return FORMA_LIQUIDACAO_PADRAO.cartao;
  return "";
}

/**
 * v11: Monta CamposAdicionais[] com R-4000 e R-2000 da EFD-REINF.
 *
 * IMPORTANTE: os atributos "Nome" e "CampoReferencia" são específicos
 * do cadastro no ExternalErp — cada implantação define os nomes. Por isso
 * ficam configuráveis via .env:
 *   ERP_CAMPO_R4000_NOME=NaturezaRendimentoR4000  (nome no ExternalErp)
 *   ERP_CAMPO_R4000_REF=IdNatRendimento           (campo de referência)
 *
 * Enquanto esses nomes não estiverem definidos, RETORNA [] (não envia).
 * Assim o sistema não chuta e quebra silenciosamente.
 *
 * when the ERP team confirms (via chamado ExternalErp), é só preencher o .env.
 */
function buildCamposAdicionaisREINF(r) {
  const campos = [];

  const nomeR4000 = process.env.ERP_CAMPO_R4000_NOME;
  const nomeR2000 = process.env.ERP_CAMPO_R2000_NOME;
  const nomeR2003 = process.env.ERP_CAMPO_R2003_NOME;

  // R-4000: Natureza do Rendimento
  if (r.reinfR4000 && nomeR4000) {
    campos.push({
      Nome: nomeR4000,
      Valor: String(r.reinfR4000),
      CampoReferencia: process.env.ERP_CAMPO_R4000_REF || "",
    });
  }

  // R-2000: Classificação de Serviço
  if (r.reinfR2000 && nomeR2000) {
    campos.push({
      Nome: nomeR2000,
      Valor: String(r.reinfR2000),
      CampoReferencia: process.env.ERP_CAMPO_R2000_REF || "",
    });
  }

  // v13: R-2003 (nome interno ExternalErp, variação adicional)
  if (r.reinfR2003 && nomeR2003) {
    campos.push({
      Nome: nomeR2003,
      Valor: String(r.reinfR2003),
      CampoReferencia: process.env.ERP_CAMPO_R2003_REF || "",
    });
  }

  return campos;
}

function validatePayload(p) {
  const faltas = [];

  if (!onlyDigits(p.CnpjEmpresa)) faltas.push("Empresa (CNPJ) ausente");
  if (!onlyDigits(p.FilialCnpj)) faltas.push("Filial (CNPJ) ausente");
  if (!onlyDigits(p.PessoaCnpjCpf))
    faltas.push("CNPJ/CPF do fornecedor ausente");

  // v10.1: defesa definitiva contra enviar a Acme como fornecedor dela mesma.
  if (isCnpjDaAcme(p.PessoaCnpjCpf)) {
    faltas.push(
      "CNPJ do fornecedor é igual ao da Acme (extração falhou ou PDF tinha dados misturados). Use a tela manual pra corrigir."
    );
  }

  if (!p.TipoDocumentoCodigo) faltas.push("Tipo de documento ausente");
  if (!p.NumeroDocumento) faltas.push("Número do documento ausente");
  if (!(Number(p.ValorLiquido) > 0))
    faltas.push("Valor da nota ausente/zero");

  const isPayloadRetencao =
    String(p?.CodigoConfiguracao || "") ===
    String(DEFAULTS.CONF_DOC_RETENCAO || "INCLUSAO_CPA_RETENCAO");

  if (
    isPayloadRetencao &&
    (!Array.isArray(p.Retencoes) || p.Retencoes.length === 0)
  ) {
    faltas.push("Retenções ausentes para lançamento com retenção");
  }

  if (Array.isArray(p.Retencoes) && p.Retencoes.length > 0) {
    for (const [index, item] of p.Retencoes.entries()) {
      if (!(Number(item.ImpostoCodigo) > 0)) {
        faltas.push(`Retenção ${index + 1}: imposto ausente`);
      }
      if (!(Number(item.Valor) > 0)) {
        faltas.push(`Retenção ${index + 1}: valor ausente/zero`);
      }
      if (!(Number(item.BaseCalculo) > 0)) {
        faltas.push(`Retenção ${index + 1}: base de cálculo ausente/zero`);
      }
      if (!(Number(item.Aliquota) > 0)) {
        faltas.push(`Retenção ${index + 1}: alíquota ausente/zero`);
      }
      // NOTA: NÃO verificamos mais "alíquota bate com valor exato" aqui.
      // O ExternalErp recalcula o valor baseado em BaseCalculoAcumulada × Aliquota
      // com acumulação por período (chamado 2546814). Qualquer checagem
      // local de igualdade exata seria um falso positivo.
    }
  }

  // v11/v13: Valida REINF obrigatório em operação 106 (retenção).
  // ERP_REINF_OBRIGATORIO=1 → bloqueia notas 106 sem R-4000/R-2000/R-2003
  // Os 3 códigos devem estar presentes (the team lead confirmou que o ExternalErp exige todos).
  if (String(process.env.ERP_REINF_OBRIGATORIO || "0") === "1") {
    if (isPayloadRetencao) {
      const camposNomes = Array.isArray(p.CamposAdicionais)
        ? p.CamposAdicionais.map((c) => String(c.Nome || "").toLowerCase())
        : [];

      const tem = (substr) =>
        camposNomes.some((n) => n.includes(substr.toLowerCase()));

      // Heurística: aceita se o nome do campo contiver qualquer variação
      // conhecida (r4000/natureza, r2000/classificacao, r2003)
      const temR4000 = tem("r4000") || tem("natureza");
      const temR2000 = tem("r2000") || tem("classificacao");
      const temR2003 = tem("r2003");

      if (!temR4000) {
        faltas.push(
          "REINF: campo R-4000 (Natureza do Rendimento) obrigatório para operação 106"
        );
      }
      if (!temR2000) {
        faltas.push(
          "REINF: campo R-2000 (Classificação de Serviço) obrigatório para operação 106"
        );
      }
      if (!temR2003) {
        faltas.push(
          "REINF: campo R-2003 obrigatório para operação 106"
        );
      }
    }
  }

  return faltas;
}

/**
 * Versão verbose da validação: devolve tanto as faltas (bloqueantes)
 * quanto os avisos (diferenças matemáticas locais que o ExternalErp vai
 * recalcular). Use em auditoria/log, não no fluxo de envio.
 */
function auditPayload(p) {
  const faltas = validatePayload(p);
  const avisos = [];

  if (Array.isArray(p.Retencoes)) {
    for (const [index, item] of p.Retencoes.entries()) {
      if (
        Number(item.BaseCalculo) > 0 &&
        Number(item.Aliquota) > 0 &&
        Number(item.Valor) > 0
      ) {
        const erpCalculatedCents = computeExternalErpCalculatedTaxCents(
          item.BaseCalculo,
          item.Aliquota
        );
        const valorCents = toCents(item.Valor);
        const diff = erpCalculatedCents - valorCents;
        if (diff !== 0) {
          avisos.push(
            `Retenção ${index + 1} (cod ${item.ImpostoCodigo}): ` +
              `enviamos R$ ${(valorCents / 100).toFixed(2)}, ` +
              `ExternalErp calculará R$ ${(erpCalculatedCents / 100).toFixed(2)} ` +
              `(diferença ${diff > 0 ? "+" : ""}${(diff / 100).toFixed(2)}). ` +
              `Normal: ExternalErp recalcula com acumulação.`
          );
        }
      }
    }
  }

  return { faltas, avisos };
}

module.exports = {
  buildExternalErpPayload,
  validatePayload,
  auditPayload,
  onlyDigits,
  // expostos para testes
  computeExternalErpCalculatedTaxCents,
  computeExternalErpTruncatedTaxCents, // alias legado
  computeRoundedTaxCents,         // alias legado
  pickSafestAliquotaForExternalErp,
  findAliquotaRangeForExactExternalErpValue,
  formatDateToMidnightUTC,
  parseDateToIso,
  // v10: mapa CodigoReceita
  CODIGO_RECEITA_POR_IMPOSTO,
  resolveCodigoReceita,
  // v10.1: defesa anti-Acme-como-fornecedor
  CNPJS_ACME,
  isCnpjDaAcme,
  // v11: helpers do Swagger (boletos, forma liquidação, REINF)
  buildBoletosArray,
  resolveFormaLiquidacaoCodigo,
  buildCamposAdicionaisREINF,
};

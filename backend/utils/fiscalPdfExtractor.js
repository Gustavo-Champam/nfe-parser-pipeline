// backend/utils/fiscalPdfExtractor.js

const {
  toMoney,
  round2,
  sanitizeRetencoes,
  extractRetencoesFromText,
  summarizeRetencoes,
  classificarDocumentoFiscal,
  extractTaxTable
} = require("./retencoes");

function onlyDigits(v) { return String(v || "").replace(/\D+/g, ""); }

function normalizeText(text) {
  return String(text || "").replace(/\u00a0/g, " ").replace(/\r/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n");
}

function normalizeLabel(text) {
  return String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[()]/g, " ").replace(/[^\w\s/%.-]/g, " ").replace(/\s+/g, " ").trim();
}

function higienizarTextoFinanceiro(text) {
  if (!text) return "";
  let limpo = String(text);
  limpo = limpo.replace(/\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/g, " [CNPJ] ");
  limpo = limpo.replace(/\d{3}\.\d{3}\.\d{3}-\d{2}/g, " [CPF] ");
  limpo = limpo.replace(/\d{5}-\d{3}/g, " [CEP] ");
  limpo = limpo.replace(/\d{2}\/\d{2}\/\d{4}/g, " [DATA] ");
  limpo = limpo.replace(/\d\.[A-Z0-9]+-\d/g, " [INSCRICAO] ");
  return limpo;
}

function splitLines(text) { return normalizeText(text).split("\n").map((line) => line.trim()).filter(Boolean); }

function parseBrDateToIso(value) {
  const s = String(value || "").trim();
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}T00:00:00.000Z`;
}

function firstMatch(text, patterns) {
  for (const pattern of patterns) {
    const m = String(text || "").match(pattern);
    if (m && m[1]) return m[1].trim();
  }
  return "";
}

function fixMoneyString(s) {
  let val = String(s || "").replace(/[^\d.,]/g, "");
  if (val.length >= 4 && val.charAt(val.length - 3) === ".") {
    val = val.substring(0, val.length - 3).replace(/\./g, "") + "," + val.substring(val.length - 2);
  }
  return val;
}

function firstMoneyInText(text) {
  const m = String(text || "").match(/([0-9]{1,3}(?:[.,][0-9]{3})*[.,][0-9]{2}|[0-9]+(?:[.,][0-9]{2})?)/);
  return m ? toMoney(fixMoneyString(m[1])) : 0;
}

function findValueByLabels(text, labels, opts = {}) {
  const lines = splitLines(text);
  const nextLines = opts.nextLines ?? 2;
  const preferLargest = opts.preferLargest === true;
  // v7: permite procurar valor ANTES do label (layout Itajaí e similares)
  const prevLines = opts.prevLines ?? 0;
  const normalizedLabels = labels.map(normalizeLabel);
  const matches = [];

  // CORREÇÃO v3: linhas com esses rótulos são IDENTIFICADORES, não valores monetários.
  // "Fatura Nº 365101" não é R$ 365.101, é o número da fatura.
  const IDENTIFIER_LINE_PATTERN = /(?:fatura\s*n|\bn[uú]mero\s*(?:da|do)?\s*(?:rps|nota|documento|fatura)|rps\s*(?:n[uú]mero|data|s[eé]rie)|c[oó]digo\s*autentic|autenticidade|\bcep\b|insc(?:ricao|ri[cç][aã]o)\s*municipal|c[oó]digo\s*servi[cç]o|\btelef|\bfone\b|\be-?mail\b|conta\s*corrente|ag[eê]ncia|banco\s*\w+\s*\(|parcela\s*:\s*\d|quantidade\s*:)/i;

  // CORREÇÃO v3: rejeita valores que parecem ser identificadores (>= 6 dígitos sem
  // separador decimal, ou apenas inteiros grandes)
  const isMoneyLike = (raw) => {
    const digits = String(raw).replace(/\D/g, "");
    if (digits.length === 0) return false;
    // Aceita: "1.234,56", "1.875,00", "9,50", "1875"
    // Rejeita: "365101" (6+ dígitos consecutivos sem vírgula decimal)
    const hasDecimalComma = /,\d{2}\b/.test(String(raw));
    const hasThousandSeparator = /\d\.\d{3}/.test(String(raw));
    // Se tem 6+ dígitos e não tem separadores, é código/identificador
    if (digits.length >= 6 && !hasDecimalComma && !hasThousandSeparator) return false;
    return true;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const normLine = normalizeLabel(line);

    // Pula a linha se ela é claramente uma linha de identificador
    // (a menos que a label que procuramos esteja lá especificamente).
    const lineIsIdentifier = IDENTIFIER_LINE_PATTERN.test(line);

    for (const label of normalizedLabels) {
      if (!normLine.includes(label)) continue;
      // Se a linha toda é identificador E o label é genérico (não é "Valor...da Fatura"),
      // nunca aceite valor dessa linha.
      if (lineIsIdentifier && !label.includes("fatura") && !label.includes("documento")) {
        // Não pega valor da linha atual, mas ainda olha as próximas
      } else {
        const sameLineMatches = line.match(/(?:R\$\s*)?([0-9]{1,3}(?:[.,][0-9]{3})*[.,][0-9]{2}|[0-9]+(?:[.,][0-9]{2})?)/g) || [];
        for (const item of sameLineMatches) {
          if (!isMoneyLike(item)) continue;
          const v = toMoney(fixMoneyString(item));
          if (v > 0) matches.push(v);
        }
      }
      for (let j = 1; j <= nextLines; j += 1) {
        const next = lines[i + j];
        if (!next) break;
        // Pula linhas adjacentes que sejam claramente identificadores
        if (IDENTIFIER_LINE_PATTERN.test(next)) continue;
        const raw = next.match(/([0-9]{1,3}(?:[.,][0-9]{3})*[.,][0-9]{2}|[0-9]+(?:[.,][0-9]{2})?)/);
        if (!raw || !isMoneyLike(raw[1])) continue;
        const v = toMoney(fixMoneyString(raw[1]));
        if (v > 0) {
          matches.push(v);
          break;
        }
      }
      // v7: olha PARA TRÁS quando prevLines > 0 (layout Itajaí).
      // Este modo é OPT-IN porque gera muitos falsos positivos se usado
      // cegamente — só deve ser ativado pelo chamador que sabe que o PDF
      // tem esse layout específico.
      for (let j = 1; j <= prevLines; j += 1) {
        const prev = lines[i - j];
        if (!prev) break;
        if (IDENTIFIER_LINE_PATTERN.test(prev)) continue;
        const raw = prev.match(/([0-9]{1,3}(?:[.,][0-9]{3})*[.,][0-9]{2}|[0-9]+(?:[.,][0-9]{2})?)/);
        if (!raw || !isMoneyLike(raw[1])) continue;
        const v = toMoney(fixMoneyString(raw[1]));
        if (v > 0) {
          matches.push(v);
          break;
        }
      }
    }
  }
  if (!matches.length) return 0;
  return preferLargest ? Math.max(...matches) : matches[0];
}

function findPercentByLabels(text, labels, opts = {}) {
  const lines = splitLines(text);
  const nextLines = opts.nextLines ?? 2;
  const normalizedLabels = labels.map(normalizeLabel);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const normLine = normalizeLabel(line);

    for (const label of normalizedLabels) {
      if (!normLine.includes(label)) continue;
      let m = line.match(/([0-9]{1,2}(?:[.,][0-9]{1,4})?)\s*%/i);
      if (m) return toMoney(m[1].replace(".", ","));
      for (let j = 1; j <= nextLines; j += 1) {
        const next = lines[i + j];
        if (!next) break;
        m = next.match(/([0-9]{1,2}(?:[.,][0-9]{1,4})?)\s*%/i);
        if (m) return toMoney(m[1].replace(".", ","));
      }
    }
  }
  return 0;
}

/**
 * Extrai a alíquota de ISS da tabela de serviços da NFSe.
 *
 * Formato típico (Prefeitura de Barueri, SP, e várias outras):
 *   "Qtde | Descrição | Código Serviço | Alíquota | Valor Unitário | Valor Total"
 *   "1    | Consultoria ... | 170101220  | 2,00     | 1.875,00       | 1.875,00"
 *
 * A alíquota é o campo numérico curto (1 ou 2 dígitos com 2 decimais)
 * posicionado entre o código do serviço (7+ dígitos) e o valor unitário
 * (valor monetário tipicamente >= R$ 1,00).
 *
 * Retorna em percentual (ex: 2.0 para 2%).
 */
function extractIssAliquotaFromServiceTable(text) {
  const lines = splitLines(text);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const normLine = normalizeLabel(line);

    // Procura linha com cabeçalho da tabela de serviços
    const hasServiceHeader =
      normLine.includes("qtde") &&
      normLine.includes("aliquota") &&
      (normLine.includes("valor total") || normLine.includes("valor unitario"));

    if (!hasServiceHeader) continue;

    // Próximas 1-3 linhas contêm os itens. O formato varia:
    //   "1  Consultoria  170101220  2,00  1.875,00  1.875,00"  (com espaços)
    //   "1Consultoria170101220 2,001.875,001.875,00"            (grudado)
    for (let j = 1; j <= 3; j += 1) {
      const row = lines[i + j];
      if (!row) break;

      // Tenta 3 padrões, do mais específico pro mais permissivo:
      const patterns = [
        // 1) Com separadores claros: <código 6+> (espaço) <aliq 1-2d,2d> (espaço) <valor X.XXX,XX>
        /(?:^|\s)(\d{6,})\s+(\d{1,2},\d{1,4})\s+\d{1,3}(?:\.\d{3})*,\d{2}/,
        // 2) Código 6+ dígitos seguido direto de aliq com vírgula, depois valor monetário
        //    Ex: "1701012202,001.875,00"  → código=170101220, aliq=2,00, valor=1.875,00
        //    Regra: aliq tem 1-2 dígitos antes da vírgula + 2 dígitos depois, e valor depois
        //    tem separador de milhar ou vai ter vírgula separando os decimais
        /(\d{7,})(\d,\d{2})(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})/,
        // 3) Formato mais relaxado: código longo + aliq pequena + valor grande
        /(\d{6,10})\s*(\d{1,2},\d{2})\s*(\d{1,3}(?:[.,]\d{3})*[.,]\d{2})/,
      ];

      for (const re of patterns) {
        const m = row.match(re);
        if (!m) continue;
        const aliq = toMoney(m[2].replace(".", ","));
        // Sanity-check: ISS só vai de 0 a 5% no Brasil
        if (aliq > 0 && aliq <= 5) return aliq;
      }
    }
  }
  return 0;
}

function extractAllCnpjs(raw) {
  const matches = String(raw || "").match(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/g) || [];
  return [...new Set(matches.map(onlyDigits).filter((m) => m.length === 14))];
}

function extractSection(raw, titlePatterns = [], maxChars = 1400) {
  for (const pattern of titlePatterns) {
    const re = new RegExp(`${pattern}[\\s\\S]{0,${maxChars}}`, "i");
    const m = String(raw || "").match(re);
    if (m) return m[0];
  }
  return "";
}

function extractCnpjFromSection(raw, titlePatterns = []) {
  const section = extractSection(raw, titlePatterns, 1600);
  if (!section) return "";
  // Padrão 1 (comum): "CPF/CNPJ: 12.345.678/0001-90"
  const direct = section.match(/(?:CPF\s*\/\s*CNPJ|CNPJ\s*\/\s*CPF|CPF\/CNPJ|CNPJ\/CPF|CNPJ\s*\/\s*CPF\s*\/\s*NIF|CPF\s*\/\s*CNPJ\s*\/\s*NIF|CNPJ\s*\/\s*CPF\s*\/\s*NIF)[\s:.-]*([0-9./-]{14,20})/i);
  if (direct && onlyDigits(direct[1]).length === 14) return onlyDigits(direct[1]);
  // Padrão 2 (layout Itajaí/outros municípios SC/PR): "12.345.678/0001-90CPF/CNPJ:"
  // Valor vem ANTES do label, grudados. Acontece em PDFs cujo texto é extraído em ordem visual.
  const reverse = section.match(/(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})\s*(?:CPF\s*\/\s*CNPJ|CNPJ\s*\/\s*CPF|CPF\/CNPJ|CNPJ\/CPF|CNPJ)\s*:/i);
  if (reverse && onlyDigits(reverse[1]).length === 14) return onlyDigits(reverse[1]);
  // Padrão 3 (fallback): primeiro CNPJ qualquer na seção
  const anyCnpj = section.match(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/);
  if (anyCnpj && onlyDigits(anyCnpj[0]).length === 14) return onlyDigits(anyCnpj[0]);
  return "";
}

function extractNameFromSection(raw, titlePatterns = []) {
  const section = extractSection(raw, titlePatterns, 1600);
  if (!section) return "";
  const byRazao = section.match(/(?:Nome\s*\/\s*Nome Empresarial|Nome\s*\/\s*Raz[aã]o Social|Nome\/Raz[aã]o Social|Raz[aã]o Social)[\s:.-]*([^\n\r]+)/i);
  if (byRazao) return byRazao[1].trim();
  return "";
}

function extractPrestadorCnpj(raw, defaults = {}) {
  const empresaCnpj = onlyDigits(process.env.ERP_EMPRESA_CNPJ || process.env.ERP_FILIAL_CNPJ || "12345678000190");
  // CNPJs alternativos da Acme (razões sociais diferentes mesma empresa)
  const cnpjsAcme = [
    empresaCnpj,
    "98765432000110", // ACME LTDA (former name) (razão antiga)
    "12345678000190", // ACME CORP
  ].filter(Boolean);

  const fromPrestador = extractCnpjFromSection(raw, ["PRESTADOR DE SERVI[CÇ]OS", "Prestador de Servi[cç]o", "Prestador do Servi[cç]o", "Emitente da NFS-e", "Emitente", "Fornecedor", "DADOS DO PRESTADOR"]);
  // v7: só aceita o resultado do extractCnpjFromSection se NÃO for um CNPJ da Acme.
  // Em layouts tipo Itajaí a "seção" do prestador contém dados misturados
  // do tomador (Acme), resultando em extração errada.
  if (fromPrestador && !cnpjsAcme.includes(fromPrestador)) return fromPrestador;

  const fromDefaults = onlyDigits(defaults.pessoaCnpjCpf || defaults.cnpjEmitente || defaults.fornecedorCnpj || defaults.prestadorCnpj || "");
  if (fromDefaults.length === 14 && !cnpjsAcme.includes(fromDefaults)) return fromDefaults;

  const tomadorCnpj = extractCnpjFromSection(raw, ["TOMADOR DE SERVI[CÇ]OS", "Tomador de Servi[cç]o", "Tomador do Servi[cç]o", "Destinat[aá]rio", "Tomador", "DADOS DO TOMADOR"]);

  // Fallback: pega o primeiro CNPJ que não é da Acme e não é o tomador (também
  // provavelmente Acme, mas pode ser diferente).
  const allCnpjs = extractAllCnpjs(raw);
  const candidate = allCnpjs.find((cnpj) => !cnpjsAcme.includes(cnpj) && cnpj !== tomadorCnpj);
  if (candidate) return candidate;
  // Último fallback: qualquer CNPJ que não seja da Acme
  const nonAcme = allCnpjs.find((cnpj) => !cnpjsAcme.includes(cnpj));
  if (nonAcme) return nonAcme;
  return allCnpjs[0] || "";
}

function extractNumeroDocumento(raw, fileName = "") {
  const fromText = firstMatch(raw, [
    /N[uú]mero da Nota[\s:.-]*([0-9]{1,20})/i, /N[uú]mero da NFS-e[\s:.-]*([0-9]{1,20})/i,
    /NFS-e Substitu[ií]da[\s:.-]*([0-9]{1,20})/i, /N[uú]mero da NF[\s:.-]*([0-9]{1,20})/i,
    /N[uú]mero do Documento[\s:.-]*([0-9]{1,20})/i, /Nota Fiscal[\s:.-]*([0-9]{1,20})/i,
    /N[uú]mero[\s:.-]*([0-9]{1,20})/i
  ]);
  if (fromText) return fromText;

  const fromFile = firstMatch(String(fileName || ""), [/\bnf[-_\s]?([0-9]{1,20})\b/i, /\bnfs[-_\s]?e?[-_\s]?([0-9]{1,20})\b/i]);
  return fromFile || `API-${Date.now()}`;
}

function extractEmissionDate(raw) {
  const found = firstMatch(raw, [
    /Data e Hora de Emiss[aã]o[\s:.-]*([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i, /Emiss[aã]o da NFS-e[\s:.-]*([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i,
    /Data de Emiss[aã]o[\s:.-]*([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i, /Emiss[aã]o[\s:.-]*([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i,
    /Data[\s:.-]*([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i
  ]);
  return parseBrDateToIso(found);
}

function extractDueDate(raw) {
  const found = firstMatch(raw, [
    /Vencimento[\s:.-]*([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i, /Data de Vencimento[\s:.-]*([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i,
    /Válido até[\s:.-]*([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i
  ]);
  return parseBrDateToIso(found);
}

function extractLinhaDigitavel(raw) {
  const matches = raw.match(/(?:\d[ \t.-]*){47,48}/g);
  if (!matches) return null;
  for (const match of matches) {
    const clean = onlyDigits(match);
    if (clean.length === 47 || clean.length === 48) return clean;
  }
  return null;
}

function extractValorBoleto(linhaDigitavel) {
  if (!linhaDigitavel || linhaDigitavel.length < 47) return 0;
  const valorStr = linhaDigitavel.slice(-10);
  return parseInt(valorStr, 10) / 100;
}

function getPrefeituraCnpj(rawText) {
  const txt = String(rawText || "").toLowerCase();
  if (txt.includes("belo horizonte") || txt.includes("pbh")) return "18715383000140";
  if (txt.includes("sao paulo") || txt.includes("são paulo")) return "46392130000118";
  if (txt.includes("rio de janeiro")) return "42498733000148";
  if (txt.includes("curitiba")) return "76417005000186";
  if (txt.includes("porto alegre")) return "92969000000160";
  if (txt.includes("salvador")) return "28532083000143";
  if (txt.includes("fortaleza")) return "13927801000149";
  if (txt.includes("brasilia") || txt.includes("brasília")) return "00394601000126";
  if (txt.includes("campinas")) return "46001046000130";
  return "18715383000140"; 
}

function expectedRates(valorNominal) {
  const bruto = toMoney(valorNominal);
  return { pis: round2((bruto * 0.65) / 100), cofins: round2((bruto * 3.0) / 100), csll: round2((bruto * 1.0) / 100) };
}

function completeFederalRetention({ valorNominal, irrf, pis, cofins, csll, totalFederal, totalPcc, piscofinsDevidos }) {
  const bruto = toMoney(valorNominal);
  irrf = toMoney(irrf); pis = toMoney(pis); cofins = toMoney(cofins); csll = toMoney(csll);
  if (!(bruto > 0)) return { irrf, pis, cofins, csll };

  const exp = expectedRates(bruto);
  let federalTotal = toMoney(totalFederal);
  let pccTotal = toMoney(totalPcc);
  const piscofinsTotal = toMoney(piscofinsDevidos);

  if (pccTotal > 0 && !(pis > 0) && !(cofins > 0) && !(csll > 0)) {
    if (Math.abs(pccTotal - exp.csll) <= 2.0) { csll = pccTotal; pccTotal = 0; }
  }
  if (!(pccTotal > 0) && piscofinsTotal > 0 && csll > 0) pccTotal = round2(piscofinsTotal + csll);
  if (!(pccTotal > 0) && federalTotal > 0 && irrf > 0) pccTotal = round2(federalTotal - irrf);
  if (!(pis > 0) && !(cofins > 0) && !(csll > 0) && pccTotal > 0) {
    const somaEsperada = round2(exp.pis + exp.cofins + exp.csll);
    if (Math.abs(pccTotal - somaEsperada) <= 2.0) { pis = exp.pis; cofins = exp.cofins; csll = exp.csll; }
  }
  if (!(pis > 0) && pccTotal > 0) pis = exp.pis;
  if (!(cofins > 0) && pccTotal > 0) cofins = exp.cofins;
  if (!(csll > 0) && pccTotal > 0) csll = exp.csll;

  return { irrf: toMoney(irrf), pis: toMoney(pis), cofins: toMoney(cofins), csll: toMoney(csll) };
}

function completeIssFromDelta({ valorNominal, valorLiquido, irrf, pis, cofins, csll, iss, issAliquota }) {
  const bruto = toMoney(valorNominal);
  const liquido = toMoney(valorLiquido);
  let valorIss = toMoney(iss);
  if (valorIss > 0) return valorIss;
  if (!(bruto > 0) || !(liquido > 0) || liquido >= bruto) return 0;

  const totalRetidoEsperado = round2(bruto - liquido);
  const totalConhecido = round2(toMoney(irrf) + toMoney(pis) + toMoney(cofins) + toMoney(csll));
  let restante = round2(totalRetidoEsperado - totalConhecido);

  if (!(restante > 0)) return 0;

  // CORREÇÃO v3: ISS não pode ser absurdo. A alíquota máxima de ISS no Brasil é 5%.
  // Se o "restante" for > 10% do valorNominal, é porque o valorNominal está errado
  // (ex: veio do número da fatura). Nesse caso NÃO inventa ISS.
  const maxIssPlausivel = bruto * 0.10;
  if (restante > maxIssPlausivel) return 0;

  if (issAliquota > 0) {
    const issEstimado = round2((bruto * issAliquota) / 100);
    // Cap adicional: se a alíquota calcularia um ISS > 10% do bruto, algo está errado
    if (issEstimado > maxIssPlausivel) return 0;
    if (Math.abs(restante - issEstimado) <= 20.0 || issEstimado > 0) return issEstimado;
  }
  return restante;
}

/**
 * Escolhe a alíquota mais limpa quando o valor observado é consistente com
 * uma alíquota "da lei". Se o PDF traz R$ 28,12 sobre R$ 1.875,00, a
 * alíquota matemática seria 1,499733%, mas a alíquota REAL é 1,5% truncada.
 *
 * Como o ExternalErp recalcula sempre (chamado 2546814), mandamos a alíquota
 * limpa quando isso é consistente, melhorando a conferência visual.
 *
 * @param {number} valor - valor retido observado no PDF
 * @param {number} base  - valor nominal (base de cálculo)
 * @param {number} aliquotaLimpa - alíquota padrão da lei (ex: 1.5 para IRRF)
 * @returns {number} alíquota a enviar
 */
function pickCleanOrObservedAliquota(valor, base, aliquotaLimpa) {
  if (!(base > 0) || !(valor > 0)) return aliquotaLimpa;
  // Se o valor observado está dentro de ±R$ 0,02 do cálculo com alíquota limpa
  // (truncado OU arredondado), usa a alíquota limpa.
  const idealCents = Math.round(((base * aliquotaLimpa) / 100) * 100);
  const truncadoCents = Math.floor(((base * aliquotaLimpa) / 100) * 100);
  const observadoCents = Math.round(valor * 100);
  if (
    Math.abs(idealCents - observadoCents) <= 2 ||
    Math.abs(truncadoCents - observadoCents) <= 2
  ) {
    return aliquotaLimpa;
  }
  // Valor observado diverge — usa a alíquota calculada de volta (exata em 4 dec)
  return Number(((valor / base) * 100).toFixed(4));
}

function buildExplicitRetencoes({ valorNominal, valorLiquido, irrf, pis, cofins, csll, iss, issAliquota, coletorIss }) {
  const lista = [];

  if (irrf > 0) lista.push({ impostoCodigo: 14, impostoNome: "IRRF", valor: irrf, aliquota: pickCleanOrObservedAliquota(irrf, valorNominal, 1.5), baseCalculo: valorNominal, origem: "pdf_fiscal_explicito", evidencia: "IRRF", travarValor: true });
  if (pis > 0) lista.push({ impostoCodigo: 46, impostoNome: "PIS", valor: pis, aliquota: pickCleanOrObservedAliquota(pis, valorNominal, 0.65), baseCalculo: valorNominal, origem: "pdf_fiscal_explicito", evidencia: "PIS", travarValor: true });
  if (cofins > 0) lista.push({ impostoCodigo: 45, impostoNome: "COFINS", valor: cofins, aliquota: pickCleanOrObservedAliquota(cofins, valorNominal, 3.0), baseCalculo: valorNominal, origem: "pdf_fiscal_explicito", evidencia: "COFINS", travarValor: true });
  if (csll > 0) lista.push({ impostoCodigo: 48, impostoNome: "CSLL", valor: csll, aliquota: pickCleanOrObservedAliquota(csll, valorNominal, 1.0), baseCalculo: valorNominal, origem: "pdf_fiscal_explicito", evidencia: "CSLL", travarValor: true });
  // ISS: a alíquota vem EXPLÍCITA do PDF (campo Alíquota ou tabela de serviços), então usa ela direto.
  if (iss > 0) lista.push({ impostoCodigo: 101, impostoNome: "ISS", valor: iss, aliquota: issAliquota > 0 ? Number(issAliquota.toFixed(4)) : (valorNominal > 0 ? Number(((iss / valorNominal) * 100).toFixed(4)) : 2.5), baseCalculo: valorNominal, origem: "pdf_fiscal_explicito", evidencia: "ISS", coletorCpfCnpj: coletorIss || "18715383000140", travarValor: true });

  return sanitizeRetencoes(lista, { valorNominal, valorLiquido, coletorCpfCnpj: "" });
}

function extractFiscalDataFromPdf({ text, fileName = "", defaults = {} }) {
  const raw = normalizeText(text || "");
  const safeRaw = higienizarTextoFinanceiro(raw);

  // v7: DETECÇÃO DE LAYOUT REVERSO
  //
  // Alguns PDFs (Itajaí/SC é o exemplo canônico) são extraídos pelo pdf-parse
  // com o texto em ordem visual mas os labels aparecem APÓS o valor:
  //   "98.765.432/0001-10CPF/CNPJ:"     ← valor + label grudados
  //   "979,00"                          ← valor em linha
  //   "Valor Serviços"                  ← label em linha separada DEPOIS
  //
  // Sinais de layout reverso (pelo menos 2 devem ocorrer):
  //   A) CNPJ seguido imediatamente por "CPF/CNPJ:" ou similar
  //   B) Número (dígitos/pontuação) seguido por "Endereço:" ou "Bairro:"
  //   C) Mais de 5 ocorrências de "palavra\nvalor\npalavra" invertido
  const layoutReverso =
    /\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\s*CPF\s*\/\s*CNPJ\s*:/i.test(raw) ||
    /\d[A-ZÁÉÍÓÚÇ][a-záéíóúç]+(?:Endereço|Bairro|Município|CEP)\s*:/i.test(raw);

  const linhaDigitavel = extractLinhaDigitavel(raw);
  const valorBoleto = extractValorBoleto(linhaDigitavel);
  const prestadorCnpj = extractPrestadorCnpj(raw, defaults);
  const prestadorNome = extractNameFromSection(raw, ["PRESTADOR DE SERVI[CÇ]OS", "Prestador de Servi[cç]o", "Emitente da NFS-e", "Emitente", "Fornecedor", "DADOS DO PRESTADOR"]) || "";
  const numeroDocumento = defaults.numeroDocumento || extractNumeroDocumento(raw, fileName);

  // v7: em layouts reversos, passamos prevLines pra buscar valores ANTES do label
  const opts = layoutReverso
    ? { nextLines: 2, prevLines: 3, preferLargest: true }
    : { nextLines: 2, preferLargest: true };

  // CORREÇÃO v2: inclui "Valor Bruto", "Valor da Nota", "Valor do Documento"
  const valorServico = findValueByLabels(safeRaw, ["VALOR TOTAL DO SERVIÇO =", "VALOR TOTAL DO SERVIÇO", "Valor do Serviço", "Valor Total da NFS-e", "Valor Total da NFSe", "Valor Total", "Valor Bruto", "Valor Bruto da Nota", "Valor da Nota", "Valor do Documento", "BC ISSQN", "Base de Cálculo"], opts) || 0;
  const valorLiquidoPdf = findValueByLabels(safeRaw, ["Valor Liquido R$", "Valor Líquido da NFS-e", "Valor Líquido", "Valor Liquido", "Líquido a Pagar", "Liquido a Pagar", "Total a Pagar", "Valor a Pagar"], opts) || 0;

  let valorNominal = toMoney(defaults.valorNominal) || valorServico || 0;
  let valorLiquido = toMoney(defaults.valorLiquido) || valorLiquidoPdf || (valorBoleto > 0 ? valorBoleto : 0) || 0;

  // CORREÇÃO v3 (refinada v7): sanity-check. Se nominal é MUITO maior que líquido,
  // pegamos um número de identificador (Fatura Nº, RPS, autenticidade) como valor.
  //
  // Na prática fiscal real, nominal pode ser até ~10x líquido legitimamente:
  //   - Agências de viagem: total do bilhete 1000, comissão 100 (10x)
  //   - Resseguro: prêmio bruto 50000, retenção 5000 (10x)
  //
  // Mas razões > 50x são quase sempre erro de extração. Exemplo canônico:
  // nominal=365101 (nº fatura), líquido=1759.69 → razão 207x → substituição obvia.
  //
  // Ação: se razão > 50x, procura candidatos monetários no texto (valores com R$
  // ou vírgula decimal) e escolhe o menor que ainda seja >= valorLiquido.
  if (valorNominal > 0 && valorLiquido > 0 && valorNominal > valorLiquido * 50) {
    const candidatos = [];
    const moneyMatches = String(raw).match(/R\$\s*[0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2}|[0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2}/g) || [];
    for (const m of moneyMatches) {
      const v = toMoney(fixMoneyString(m.replace(/R\$/i, "").trim()));
      if (v >= valorLiquido && v < valorNominal) candidatos.push(v);
    }
    if (candidatos.length > 0) {
      const antigoNominal = valorNominal;
      // Escolhe o MAIOR candidato válido (que ainda é menor que 50x do líquido)
      const validos = candidatos.filter((v) => v <= valorLiquido * 50);
      valorNominal = validos.length ? Math.max(...validos) : Math.min(...candidatos);
      console.warn(
        `[fiscalPdfExtractor] valorNominal=${antigoNominal} era inconsistente ` +
        `(${(antigoNominal / valorLiquido).toFixed(1)}x maior que líquido). ` +
        `Substituído por ${valorNominal}.`
      );
    } else {
      // Sem candidato melhor. Desconfia do nominal e usa o líquido como fallback.
      console.warn(
        `[fiscalPdfExtractor] valorNominal=${valorNominal} suspeito. ` +
        `Usando líquido (${valorLiquido}) como fallback.`
      );
      valorNominal = valorLiquido;
    }
  }

  const dataEmissao = defaults.dataEmissao || extractEmissionDate(raw) || null;
  const dataVencimento = defaults.dataVencimento || extractDueDate(raw) || null;
  // CORREÇÃO v4: fallback pra tabela de serviços quando o PDF não tem label
  // "Alíquota Aplicada" mas tem a coluna "Alíquota" na tabela de serviços
  // (comum na NFSe de Barueri, Osasco, e outras prefeituras).
  const issAliquota =
    findPercentByLabels(safeRaw, ["Alíquota Aplicada", "Aliquota Aplicada", "Alíquota do ISS"], { nextLines: 2 }) ||
    extractIssAliquotaFromServiceTable(raw) ||
    0;

  const tableTaxes = extractTaxTable(splitLines(safeRaw), valorNominal) || {};

  // CORREÇÃO v2: regex agora pede R$ OU valor >= R$ 1,00 para evitar confundir alíquota com valor.
  // "IRRF 1,5% R$ 150,00" — queremos 150,00, não 1,50.
  // Captura só valores com R$, OU números com separador de milhar, OU valores claramente monetários (>= 2 dígitos antes da vírgula).
  const spIrrf = firstMatch(safeRaw, [/(?:IRRF|I\.R\.R\.F|Imposto de Renda)[^\n\r]{0,80}?R\$\s*(\d{1,3}(?:[.,]\d{3})*,\d{2})/i, /(?:IRRF|I\.R\.R\.F|Imposto de Renda)[^\n\r]{0,60}?(\d{1,3}[.,]\d{3},\d{2})/i]);
  const spPis = firstMatch(safeRaw, [/(?:PIS\/?PASEP|PIS PASEP|\bPIS\b)[^\n\r]{0,80}?R\$\s*(\d{1,3}(?:[.,]\d{3})*,\d{2})/i, /(?:PIS\/?PASEP|PIS PASEP|\bPIS\b)[^\n\r]{0,60}?(\d{1,3}[.,]\d{3},\d{2})/i]);
  const spCofins = firstMatch(safeRaw, [/(?:COFINS|C\.O\.F\.I\.N\.S)[^\n\r]{0,80}?R\$\s*(\d{1,3}(?:[.,]\d{3})*,\d{2})/i, /(?:COFINS|C\.O\.F\.I\.N\.S)[^\n\r]{0,60}?(\d{1,3}[.,]\d{3},\d{2})/i]);
  const spCsll = firstMatch(safeRaw, [/(?:CSLL|C\.S\.L\.L)[^\n\r]{0,80}?R\$\s*(\d{1,3}(?:[.,]\d{3})*,\d{2})/i, /(?:CSLL|C\.S\.L\.L)[^\n\r]{0,60}?(\d{1,3}[.,]\d{3},\d{2})/i]);

  // CORREÇÃO v2: sanitiza valores absurdos — imposto não pode ser > 40% do nominal.
  const _safe = (v) => (valorNominal > 0 && v > valorNominal * 0.4 ? 0 : v);

  let irrf = _safe(tableTaxes.irrf || (spIrrf ? toMoney(fixMoneyString(spIrrf)) : 0) || findValueByLabels(safeRaw, ["IRRF", "Retenção IRRF"], { nextLines: 1 }));
  let pis = _safe(tableTaxes.pis || (spPis ? toMoney(fixMoneyString(spPis)) : 0) || findValueByLabels(safeRaw, ["PIS Retido", "PIS/PASEP", "PIS"], { nextLines: 1 }));
  let cofins = _safe(tableTaxes.cofins || (spCofins ? toMoney(fixMoneyString(spCofins)) : 0) || findValueByLabels(safeRaw, ["COFINS Retido", "COFINS"], { nextLines: 1 }));
  let csll = _safe(tableTaxes.csll || (spCsll ? toMoney(fixMoneyString(spCsll)) : 0) || findValueByLabels(safeRaw, ["CSLL Retida", "CSLL"], { nextLines: 1 }));
  let iss = _safe(tableTaxes.iss || findValueByLabels(safeRaw, ["ISSQN Apurado", "ISSQN Retido", "ISS Retido"], { nextLines: 1, preferLargest: true }) || 0);

  const totalPcc = findValueByLabels(safeRaw, ["PIS/COFINS/CSLL Retidos", "Retenção do PIS/COFINS/CSLL Retido"], { nextLines: 2, preferLargest: true }) || 0;
  const totalFederal = findValueByLabels(safeRaw, ["TOTAL TRIBUTAÇÃO FEDERAL", "Total Tributação Federal"], { nextLines: 2, preferLargest: true }) || 0;
  const piscofinsDevidos = findValueByLabels(safeRaw, ["PIS/COFINS Devidos"], { nextLines: 2, preferLargest: true }) || 0;

  if (valorNominal > 0 && valorLiquido > 0) {
    const federalCompleto = completeFederalRetention({ valorNominal, irrf, pis, cofins, csll, totalFederal, totalPcc, piscofinsDevidos });
    irrf = federalCompleto.irrf; pis = federalCompleto.pis; cofins = federalCompleto.cofins; csll = federalCompleto.csll;
    // CORREÇÃO v2: só invoca completeIssFromDelta se o PDF tem aliquotaISS explícita.
    // Sem isso, ele inventava ISS do zero baseado apenas em (bruto - liquido).
    if (issAliquota > 0) {
      iss = completeIssFromDelta({ valorNominal, valorLiquido, irrf, pis, cofins, csll, iss, issAliquota });
    }
  }

  const coletorIss = getPrefeituraCnpj(raw); 

  let retencoesDetalhes = buildExplicitRetencoes({ valorNominal, valorLiquido, irrf, pis, cofins, csll, iss, issAliquota, coletorIss });

  if (!retencoesDetalhes.length) {
    retencoesDetalhes = extractRetencoesFromText(raw, { valorNominal, valorLiquido, coletorCpfCnpj: defaults.coletorCpfCnpj || coletorIss || "" });
  }

  const classificacao = classificarDocumentoFiscal({
    dados: { ...defaults, _rawText: raw, valorNominal, valorLiquido, pessoaCnpjCpf: prestadorCnpj, numeroDocumento, cnpjEmitente: prestadorCnpj },
    retencoesDetalhes, 
    preferencia: String(defaults.tipoLancamento || "auto").toLowerCase(),
  });

  if (retencoesDetalhes.length === 0 && Array.isArray(classificacao.retencoesDetalhes) && classificacao.retencoesDetalhes.length) {
    retencoesDetalhes = classificacao.retencoesDetalhes;
  }

  const resumoFinal = summarizeRetencoes(retencoesDetalhes);

  // v7: SAFETY NET — se a soma das retenções for maior que o valor nominal,
  // a extração está claramente bugada. Prefere devolver nota "sem retenções"
  // do que enviar pro ExternalErp um líquido negativo.
  //
  // Casos típicos onde isso acontece:
  //   - Layout Itajaí: COFINS aparece como R$ 979 (igual ao bruto) por bug de layout
  //   - Layout com valores grudados: "979,0029,37" vira R$ 979.002,93 ou similar
  //
  // Limite: se retenções > 40% do bruto, é matematicamente impossível em nota
  // real do Brasil (mesmo com todas as retenções federais + INSS 11% + ISS 5%
  // = ~20%).
  if (valorNominal > 0 && resumoFinal.total > valorNominal * 0.4) {
    console.warn(
      `[fiscalPdfExtractor] retenções (R$ ${resumoFinal.total.toFixed(2)}) > 40% do bruto ` +
      `(R$ ${valorNominal.toFixed(2)}) em ${fileName || "PDF"}. ` +
      `Descartando retenções extraídas — provável bug de layout. O AI arbiter ` +
      `deve ser chamado em produção para revisar este PDF.`
    );
    retencoesDetalhes = [];
    // Resetar o resumo
    const resumoLimpo = summarizeRetencoes(retencoesDetalhes);
    resumoFinal.total = resumoLimpo.total;
  }

  if (valorBoleto > 0 && resumoFinal.total > 0 && Math.abs(valorNominal - resumoFinal.total - valorBoleto) <= 1.0) {
    valorLiquido = valorBoleto;
  } else if (valorNominal > 0) {
    valorLiquido = resumoFinal.total > 0 ? round2(valorNominal - resumoFinal.total) : valorNominal;
  }

  // v7: defesa extra — nunca deixa líquido negativo escapar.
  if (valorLiquido < 0) {
    console.warn(
      `[fiscalPdfExtractor] valorLiquido negativo (${valorLiquido}) em ${fileName || "PDF"}. ` +
      `Redefinindo para valorNominal (${valorNominal}) e zerando retenções.`
    );
    valorLiquido = valorNominal;
    retencoesDetalhes = [];
  }

  return {
    tipo: "PDF", numeroDocumento, pessoaCnpjCpf: prestadorCnpj, fornecedorCnpj: prestadorCnpj, cnpjEmitente: prestadorCnpj, prestadorCnpj,
    fornecedorNome: prestadorNome || undefined, valorNominal, valorLiquido, valorRetido: resumoFinal.total || 0,
    dataEmissao, dataVencimento, serieDocumento: defaults.serieDocumento || "1", historico: defaults.historico || `DOC FISCAL ${prestadorNome || ""} ${numeroDocumento}`.trim(),
    retencoesDetalhes, classificacaoFiscal: classificacao.classificacao, motivoClassificacaoFiscal: classificacao.motivo, linhaDigitavel: linhaDigitavel || undefined, 
    _rawText: raw, _issForcado: iss, _coletorIssForcado: coletorIss,
  };
}

module.exports = { extractFiscalDataFromPdf };
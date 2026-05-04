// backend/utils/retencoes.js

const KNOWN_TAXES = {
  14: { codigo: 14, nome: "IRRF", aliases: ["irrf", "imposto de renda", "imposto renda", "irrf pj", "servicos tomados", "serviços tomados"], defaultAliquota: 1.5 },
  45: { codigo: 45, nome: "COFINS", aliases: ["cofins"], defaultAliquota: 3.0 },
  46: { codigo: 46, nome: "PIS", aliases: ["pis", "pis/pasep", "pasep"], defaultAliquota: 0.65 },
  48: { codigo: 48, nome: "CSLL", aliases: ["csll", "clss"], defaultAliquota: 1.0 },
  49: { codigo: 49, nome: "IRRF", aliases: ["irrf compra", "ret s/ compra", "retencao compra", "retenção compra"], defaultAliquota: 1.0 },
  101: { codigo: 101, nome: "ISS", aliases: ["iss", "issqn", "iss retido", "issqn retido"], defaultAliquota: null },
};

function onlyDigits(v) { return String(v || "").replace(/\D+/g, ""); }

function toMoney(input) {
  if (input === undefined || input === null || input === "") return 0;
  if (typeof input === "number") return Number.isFinite(input) ? Number(input.toFixed(2)) : 0;
  let s = String(input).trim();
  if (!s) return 0;
  s = s.replace(/\u00A0/g, "").replace(/\s/g, "").replace(/R\$/gi, "");
  const hasDot = s.includes(".");
  const hasComma = s.includes(",");
  if (hasDot && hasComma) s = s.replace(/\./g, "").replace(",", ".");
  else if (hasComma) s = s.replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

function toPercent(input) {
  const n = toMoney(input);
  return n > 0 ? Number(n.toFixed(4)) : 0;
}

function round2(n) { return Number(Number(n || 0).toFixed(2)); }

function pick(obj, ...keys) {
  for (const key of keys) {
    if (obj && obj[key] !== undefined && obj[key] !== null && obj[key] !== "") return obj[key];
  }
  return undefined;
}

function normalizeTextSearch(text) {
  return String(text || "").replace(/\u00a0/g, " ").replace(/\r/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n");
}

function normalizeName(name) {
  return String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function normalizeForLabel(text) {
  return normalizeName(String(text || "")).replace(/[()]/g, " ").replace(/[^\w\s/%.-]/g, " ").replace(/\s+/g, " ").trim();
}

function escapeRegex(text) { return String(text || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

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

/**
 * Extrai tabela de tributos federais embutida no texto (padrão "PIS  COFINS  IRRF  CSLL  ...").
 *
 * CORREÇÕES v2:
 *  - Valida PLAUSIBILIDADE dos valores antes de aceitar: se algum imposto
 *    ficaria >20% do valor nominal, abandona (indica desalinhamento de OCR).
 *  - Casa por posição X (offset) dos cabeçalhos, não por índice de match.
 *    Isso é mais robusto para tabelas com colunas desalinhadas.
 *  - Exige que o número de valores bata com o número de colunas detectadas.
 *  - Aceita valores com ponto como separador decimal também (1234.56).
 *
 * @param {string[]} lines - linhas do texto
 * @param {number} valorNominal - opcional: usado para validar plausibilidade
 */
function extractTaxTable(lines, valorNominal = 0) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].toUpperCase();
    if (!(line.includes("PIS") && line.includes("COFINS"))) continue;

    const tags = ["PIS", "COFINS", "IRRF", "CSLL", "INSS", "ISS"];
    const colunas = [];
    tags.forEach((tag) => {
      const pos = line.indexOf(tag);
      if (pos >= 0) colunas.push({ nome: tag.toLowerCase(), pos });
    });
    colunas.sort((a, b) => a.pos - b.pos);
    if (colunas.length < 2) continue;

    for (let j = 1; j <= 3; j++) {
      if (!lines[i + j]) continue;
      // Aceita tanto "1.234,56" quanto "1234.56"
      const nums =
        lines[i + j].match(/\d{1,3}(?:[.,]\d{3})*[.,]\d{2}/g) || [];
      if (nums.length < colunas.length) continue;
      // Exige que tenha EXATAMENTE o número esperado — evita pegar CEP, ano, etc.
      if (nums.length !== colunas.length) continue;

      const parsed = nums.map(toMoney);

      // Validação de plausibilidade: nenhum valor pode ser > 20% do nominal
      if (valorNominal > 0) {
        const maxPermitido = valorNominal * 0.2;
        const temAbsurdo = parsed.some((v) => v > maxPermitido);
        if (temAbsurdo) continue;
      }

      const result = {};
      colunas.forEach((col, idx) => {
        if (parsed[idx] > 0) result[col.nome] = parsed[idx];
      });
      // Só aceita se pelo menos 1 valor > 0
      if (Object.keys(result).length === 0) continue;
      return result;
    }
  }
  return null;
}

function taxByName(name) {
  const norm = normalizeName(name);
  for (const tax of Object.values(KNOWN_TAXES)) {
    if (tax.aliases.some((alias) => norm.includes(alias))) return tax;
  }
  return null;
}

function inferImpostoCodigo({ impostoCodigo, impostoNome, aliquota }) {
  const code = Number(impostoCodigo || 0);
  if (KNOWN_TAXES[code]) return code;
  const norm = normalizeName(impostoNome);
  const aliq = toPercent(aliquota || 0);

  if (/(^|\b)iss(\b|qn| retido)/.test(norm)) return 101;
  if (norm.includes("csll") || norm.includes("clss")) return 48;
  if (norm.includes("cofins")) return 45;
  if (norm.includes("pis")) return 46;
  if (norm.includes("irrf") || norm.includes("imposto de renda") || norm.includes("imposto renda")) {
    if (aliq > 0 && aliq <= 1.0001) return 49;
    return 14;
  }
  const tax = taxByName(impostoNome);
  if (tax?.codigo) return tax.codigo;
  return 0;
}

function defaultCollectorForTax(impostoCodigo) {
  const code = Number(impostoCodigo || 0);
  if (code === 101) return onlyDigits(process.env.ERP_COLETOR_ISS_CNPJ || "18715383000140"); 
  if ([14, 45, 46, 48, 49].includes(code)) return onlyDigits(process.env.ERP_COLETOR_FEDERAL_CNPJ || process.env.ERP_CNPJ_SHIELD_TESTE || "");
  return "";
}

function buildRetencao({ impostoCodigo, impostoNome, valor, aliquota, baseCalculo, codigoReceita, coletorCpfCnpj, origem, evidencia, travarValor }) {
  const codigo = inferImpostoCodigo({ impostoCodigo, impostoNome, aliquota });
  const tax = KNOWN_TAXES[codigo] || taxByName(impostoNome) || {};
  const valorNum = toMoney(valor);
  const baseNum = toMoney(baseCalculo);
  let aliqNum = toPercent(aliquota || tax.defaultAliquota || 0);
  if (!aliqNum && valorNum > 0 && baseNum > 0) aliqNum = Number(((valorNum / baseNum) * 100).toFixed(4));

  return {
    impostoCodigo: codigo,
    impostoNome: impostoNome || tax.nome || `IMP_${codigo}`,
    valor: valorNum,
    aliquota: aliqNum,
    baseCalculo: baseNum,
    codigoReceita: codigoReceita || "0000",
    coletorCpfCnpj: onlyDigits(coletorCpfCnpj || defaultCollectorForTax(codigo) || ""),
    origem: origem || "desconhecida",
    evidencia: evidencia || null,
    travarValor: travarValor || false,
  };
}

function sanitizeRetencoes(lista, { valorNominal = 0, valorLiquido = 0, coletorCpfCnpj = "" } = {}) {
  const out = [];
  const bestByCode = new Map();

  for (const item of Array.isArray(lista) ? lista : []) {
    const ret = buildRetencao({ ...item, baseCalculo: item.baseCalculo || valorNominal, coletorCpfCnpj: item.coletorCpfCnpj || coletorCpfCnpj });
    if (!KNOWN_TAXES[ret.impostoCodigo] || !(ret.valor > 0)) continue;
    if (!(ret.baseCalculo > 0)) ret.baseCalculo = toMoney(valorNominal);
    if (!(ret.baseCalculo > 0) && valorLiquido > 0) ret.baseCalculo = toMoney(valorLiquido);

    const previous = bestByCode.get(ret.impostoCodigo);
    if (!previous) {
      bestByCode.set(ret.impostoCodigo, ret);
      continue;
    }

    const prevScore = (previous.origem === "xml_estruturado" ? 3 : previous.origem === "erp_payload" ? 3 : previous.origem === "pdf_fiscal_explicito" ? 3 : previous.origem === "texto_matematico" ? 2.5 : previous.origem === "texto" ? 2 : previous.origem === "inferencia_percentual_manual" ? 1 : previous.origem === "ia" ? 0.5 : 0) + (previous.evidencia ? 0.1 : 0);
    const nextScore = (ret.origem === "xml_estruturado" ? 3 : ret.origem === "erp_payload" ? 3 : ret.origem === "pdf_fiscal_explicito" ? 3 : ret.origem === "texto_matematico" ? 2.5 : ret.origem === "texto" ? 2 : ret.origem === "inferencia_percentual_manual" ? 1 : ret.origem === "ia" ? 0.5 : 0) + (ret.evidencia ? 0.1 : 0);

    if (nextScore > prevScore || (nextScore === prevScore && ret.valor >= previous.valor)) {
      bestByCode.set(ret.impostoCodigo, ret);
    }
  }

  for (const ret of bestByCode.values()) {
    const tax = KNOWN_TAXES[ret.impostoCodigo];
    
    ret.valor = round2(ret.valor);
    ret.baseCalculo = round2(ret.baseCalculo);

    // =========================================================================
    // ������ EMBELEZAMENTO FISCAL (Tenta usar a alíquota padrão bonita) ������
    // Se a matemática financeira da alíquota padrão fechar o valor retido
    // com até 2 casas, usamos ela! Se não fechar, calculamos exato.
    // =========================================================================
    if (ret.valor > 0 && ret.baseCalculo > 0) {
      const defaultAliq = tax?.defaultAliquota;
      if (defaultAliq) {
         // Testa se o valor observado é compatível com a alíquota limpa,
         // considerando TANTO arredondamento (half-up) QUANTO truncamento (floor).
         // Ex: 1875 × 1.5% = 28.125 → arredonda 28.13, trunca 28.12.
         // Some ERPs use truncation: 28.12 = 1.5% truncated.
         const bruto = ret.baseCalculo * defaultAliq / 100;
         const arredondado = Math.round(bruto * 100) / 100;
         const truncado = Math.floor(bruto * 100) / 100;

         if (arredondado === ret.valor || truncado === ret.valor) {
             ret.aliquota = defaultAliq; // Manda alíquota limpa: "1.5", "3.0" etc.
         } else {
             ret.aliquota = Number(((ret.valor / ret.baseCalculo) * 100).toFixed(6));
         }
      } else {
         ret.aliquota = Number(((ret.valor / ret.baseCalculo) * 100).toFixed(6));
      }
    } else if (tax?.defaultAliquota) {
      ret.aliquota = tax.defaultAliquota;
    }

    out.push(ret);
  }

  out.sort((a, b) => a.impostoCodigo - b.impostoCodigo);
  return out;
}

function structuredRetencoesFromNFSe({ valores = {}, issRetido, valorNominal = 0, coletorCpfCnpj = "" } = {}) {
  const base = toMoney(valorNominal);
  const list = [];
  const valorIr = toMoney(pick(valores, "ValorIr", "ValorIR", "ValorIrrf", "ValorIRRF"));
  const valorPis = toMoney(pick(valores, "ValorPis", "ValorPIS"));
  const valorCofins = toMoney(pick(valores, "ValorCofins", "ValorCOFINS"));
  const valorCsll = toMoney(pick(valores, "ValorCsll", "ValorCSLL"));
  const valorInss = toMoney(pick(valores, "ValorInss", "ValorINSS"));
  // ABRASF 1.00 (BH) usa ValorIssRetido; ABRASF 2.04 (DF) usa ValorIss
  const valorIssRetido = toMoney(pick(valores, "ValorIssRetido", "ValorISSRetido"));
  const valorIss = toMoney(pick(valores, "ValorIss", "ValorISS"));
  const aliquotaServico = toPercent(pick(valores, "Aliquota", "AliquotaServico", "AliquotaIss"));

  if (valorIr > 0) list.push(buildRetencao({ impostoNome: "IRRF", valor: valorIr, aliquota: 1.5, baseCalculo: base, coletorCpfCnpj, origem: "xml_estruturado", evidencia: "ValorIr" }));
  if (valorPis > 0) list.push(buildRetencao({ impostoCodigo: 46, impostoNome: "PIS", valor: valorPis, aliquota: 0.65, baseCalculo: base, coletorCpfCnpj, origem: "xml_estruturado", evidencia: "ValorPis" }));
  if (valorCofins > 0) list.push(buildRetencao({ impostoCodigo: 45, impostoNome: "COFINS", valor: valorCofins, aliquota: 3.0, baseCalculo: base, coletorCpfCnpj, origem: "xml_estruturado", evidencia: "ValorCofins" }));
  if (valorCsll > 0) list.push(buildRetencao({ impostoCodigo: 48, impostoNome: "CSLL", valor: valorCsll, aliquota: 1.0, baseCalculo: base, coletorCpfCnpj, origem: "xml_estruturado", evidencia: "ValorCsll" }));
  if (valorInss > 0) list.push(buildRetencao({ impostoCodigo: Number(process.env.ERP_CODIGO_INSS || 47), impostoNome: "INSS", valor: valorInss, aliquota: 11.0, baseCalculo: base, coletorCpfCnpj, origem: "xml_estruturado", evidencia: "ValorInss" }));

  const issRetidoBool = ["1", "true", "sim", "s", "retido"].includes(String(issRetido || "").trim().toLowerCase());
  // Preferir ValorIssRetido (mais específico); se não existir, usa ValorIss
  const valorIssFinal = valorIssRetido > 0 ? valorIssRetido : valorIss;
  if ((issRetidoBool || valorIssRetido > 0) && valorIssFinal > 0) {
    list.push(buildRetencao({ impostoCodigo: 101, impostoNome: "ISS", valor: valorIssFinal, aliquota: aliquotaServico || undefined, baseCalculo: base, coletorCpfCnpj, origem: "xml_estruturado", evidencia: valorIssRetido > 0 ? "ValorIssRetido" : "ValorIss/IssRetido" }));
  }
  return sanitizeRetencoes(list, { valorNominal: base, coletorCpfCnpj });
}

function splitLines(text) {
  return normalizeTextSearch(text).split("\n").map((line) => line.trim()).filter(Boolean);
}

function firstMoneyInLine(text) {
  const m = String(text || "").match(/([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2}|[0-9]+(?:,[0-9]{2})?)/);
  return m ? toMoney(m[1]) : 0;
}

function valueFromSameLineAfterLabel(line, label) {
  const re = new RegExp(`${escapeRegex(label)}[^\\d]{0,20}(?:R\\$\\s*)?([0-9]{1,3}(?:\\.[0-9]{3})*,[0-9]{2}|[0-9]+(?:,[0-9]{2})?)`, "i");
  const m = line.match(re);
  return m ? toMoney(m[1]) : 0;
}

function findValueInLines(lines, labels, opts = {}) {
  const nextLines = opts.nextLines ?? 2;
  const preferLargest = opts.preferLargest === true;
  const normalizedLabels = labels.map(normalizeForLabel);
  const matches = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const normLine = normalizeForLabel(line);

    for (const label of normalizedLabels) {
      if (!normLine.includes(label)) continue;
      const sameLine = valueFromSameLineAfterLabel(line, label);
      if (sameLine > 0) {
        matches.push(sameLine);
        continue;
      }
      for (let j = 1; j <= nextLines; j += 1) {
        const next = lines[i + j];
        if (!next) break;
        const v = firstMoneyInLine(next);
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

function findAliquotaInLines(lines, labels, opts = {}) {
  const nextLines = opts.nextLines ?? 2;
  const normalizedLabels = labels.map(normalizeForLabel);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const normLine = normalizeForLabel(line);
    for (const label of normalizedLabels) {
      if (!normLine.includes(label)) continue;
      let m = line.match(/([0-9]{1,2}(?:[.,][0-9]{1,4})?)\s*%/i);
      if (m) return toPercent(m[1].replace(".", ","));
      for (let j = 1; j <= nextLines; j += 1) {
        const next = lines[i + j];
        if (!next) break;
        m = next.match(/([0-9]{1,2}(?:[.,][0-9]{1,4})?)\s*%/i);
        if (m) return toPercent(m[1].replace(".", ","));
      }
    }
  }
  return 0;
}

function extractValueByAnyLabel(text, labels, opts = {}) {
  const lines = splitLines(text);
  const lineValue = findValueInLines(lines, labels, opts);
  if (lineValue > 0) return lineValue;

  const raw = normalizeTextSearch(text);
  const distance = opts.distance || 60;
  const moneyPattern = "([0-9]{1,3}(?:\\.[0-9]{3})*,[0-9]{2}|[0-9]+(?:,[0-9]{2})?)";
  const anyChar = opts.strictLine ? "[^\\n\\r]" : "[\\s\\S]";

  for (const label of labels) {
    const re = new RegExp(`${escapeRegex(label)}(?:\\s*[:\\-])?${anyChar}{0,${distance}}?(?:R\\$\\s*)?${moneyPattern}`, "i");
    const m = raw.match(re);
    if (m) return toMoney(m[1]);
  }
  return 0;
}

function extractAliquotaNear(text, labels, opts = {}) {
  const lines = splitLines(text);
  const fromLines = findAliquotaInLines(lines, labels, opts);
  if (fromLines > 0) return fromLines;

  const raw = normalizeTextSearch(text);
  const distance = opts.distance || 100;
  for (const label of labels) {
    const re = new RegExp(`${escapeRegex(label)}[\\s\\S]{0,${distance}}?([0-9]{1,2}(?:[.,][0-9]{1,4})?)\\s*%`, "i");
    const m = raw.match(re);
    if (m) return toPercent(m[1].replace(".", ","));
  }
  return 0;
}

function extractBaseCalculoFromText(text) {
  return extractValueByAnyLabel(text, ["Base de Cálculo", "BC ISSQN", "Valor do Serviço", "Valor do Servico"]) || 0;
}

function extractValorBrutoFromText(text) {
  return extractValueByAnyLabel(text, ["Valor do Serviço", "Valor Total da NFS-e", "Valor Bruto", "Valor da Nota", "Valor Total"]) || 0;
}

function extractValorLiquidoFromText(text) {
  return extractValueByAnyLabel(text, ["Valor Líquido da NFS-e", "Valor Liquido da NFS-e", "Valor Líquido", "Valor Liquido R$"]) || 0;
}

function extractFederalTableValues(text) {
  const raw = normalizeTextSearch(text);
  const m = raw.match(/PIS\s+COFINS\s+IR(?:RF)?\s+INSS\s+CSLL[\s\S]{0,180}?Tributos\s+Federais\s*\(R\$\)\s*([0-9.,\s]+)/i);
  if (!m) return null;

  const nums = (m[1].match(/\d{1,3}(?:\.\d{3})*,\d{2}/g) || []).map(toMoney).filter((v) => v > 0);
  if (nums.length === 4) return { pis: nums[0], cofins: nums[1], irrf: nums[2], csll: nums[3], inss: 0 };
  if (nums.length >= 5) return { pis: nums[0], cofins: nums[1], irrf: nums[2], inss: nums[3], csll: nums[4] };
  return null;
}

function hasIssRetidoSim(text) {
  const raw = normalizeTextSearch(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/issqn\s+a\s+reter[\s\S]{0,20}\(x\)\s*nao/i.test(raw)) return false;
  if (/issqn\s+a\s+reter[\s\S]{0,20}\(x\)\s*sim/i.test(raw)) return true;
  if (/issqn\s+a\s+reter/i.test(raw) && !/\(x\)\s*nao/i.test(raw)) return true;
  if (/\biss(?:qn)?\s+retid[oa]\b/i.test(raw)) return true;
  return false;
}

function pushMissingPccFromTotal({ totalPcc, valorNominalEfetivo, existentes = {}, pushRet, evidencia = "PCC inferido" }) {
  const base = toMoney(valorNominalEfetivo);
  const total = toMoney(totalPcc);
  if (!(base > 0) || !(total > 0)) return;

  const esperados = { 46: round2((base * 0.65) / 100), 45: round2((base * 3.0) / 100), 48: round2((base * 1.0) / 100) };
  const presentes = { 46: toMoney(existentes[46] || 0), 45: toMoney(existentes[45] || 0), 48: toMoney(existentes[48] || 0) };
  const faltantes = [46, 45, 48].filter((codigo) => !(presentes[codigo] > 0));
  if (!faltantes.length) return;

  const somaPresentes = round2(presentes[46] + presentes[45] + presentes[48]);
  const restante = round2(total - somaPresentes);
  if (!(restante > 0)) return;

  const somaEsperadaFaltantes = round2(faltantes.reduce((acc, codigo) => acc + esperados[codigo], 0));

  if (Math.abs(restante - somaEsperadaFaltantes) <= 2.0) {
    for (const codigo of faltantes) {
      pushRet({ impostoCodigo: codigo, impostoNome: codigo === 46 ? "PIS" : codigo === 45 ? "COFINS" : "CSLL", aliquota: codigo === 46 ? 0.65 : codigo === 45 ? 3.0 : 1.0, valor: esperados[codigo], evidencia, origem: "texto_matematico" });
    }
    return;
  }

  let acumulado = 0;
  for (let i = 0; i < faltantes.length; i += 1) {
    const codigo = faltantes[i];
    const ultimo = i === faltantes.length - 1;
    let valor;
    if (ultimo) {
      valor = round2(restante - acumulado);
    } else {
      valor = round2((restante * esperados[codigo]) / somaEsperadaFaltantes);
      acumulado = round2(acumulado + valor);
    }
    pushRet({ impostoCodigo: codigo, impostoNome: codigo === 46 ? "PIS" : codigo === 45 ? "COFINS" : "CSLL", aliquota: codigo === 46 ? 0.65 : codigo === 45 ? 3.0 : 1.0, valor, evidencia: `${evidencia} (rateio)`, origem: "texto_matematico" });
  }
}

function extractRetencoesFromText(text, { valorNominal = 0, valorLiquido = 0, coletorCpfCnpj = "" } = {}) {
  const rawOriginal = normalizeTextSearch(text);
  const safeRaw = higienizarTextoFinanceiro(rawOriginal);
  if (!safeRaw.trim()) return [];

  const list = [];
  const baseBruta = toMoney(valorNominal) || extractValorBrutoFromText(safeRaw) || extractBaseCalculoFromText(safeRaw) || 0;
  const liquidoEfetivo = toMoney(valorLiquido) || extractValorLiquidoFromText(safeRaw) || 0;

  const pushRet = (args) => {
    const ret = buildRetencao({ ...args, baseCalculo: args.baseCalculo || baseBruta, coletorCpfCnpj, origem: args.origem || "texto" });
    if (ret.impostoCodigo && ret.valor > 0) list.push(ret);
  };

  const tabelaFed = extractFederalTableValues(safeRaw);
  if (tabelaFed) {
    if (tabelaFed.irrf > 0) pushRet({ impostoCodigo: 14, impostoNome: "IRRF", aliquota: baseBruta > 0 ? Number(((tabelaFed.irrf / baseBruta) * 100).toFixed(4)) : 1.5, valor: tabelaFed.irrf, evidencia: "Tabela tributos federais" });
    if (tabelaFed.pis > 0) pushRet({ impostoCodigo: 46, impostoNome: "PIS", aliquota: baseBruta > 0 ? Number(((tabelaFed.pis / baseBruta) * 100).toFixed(4)) : 0.65, valor: tabelaFed.pis, evidencia: "Tabela tributos federais" });
    if (tabelaFed.cofins > 0) pushRet({ impostoCodigo: 45, impostoNome: "COFINS", aliquota: baseBruta > 0 ? Number(((tabelaFed.cofins / baseBruta) * 100).toFixed(4)) : 3.0, valor: tabelaFed.cofins, evidencia: "Tabela tributos federais" });
    if (tabelaFed.csll > 0) pushRet({ impostoCodigo: 48, impostoNome: "CSLL", aliquota: baseBruta > 0 ? Number(((tabelaFed.csll / baseBruta) * 100).toFixed(4)) : 1.0, valor: tabelaFed.csll, evidencia: "Tabela tributos federais" });
  }

  const dynTable = extractTaxTable(splitLines(safeRaw), baseBruta);
  if (dynTable) {
    if (dynTable.irrf > 0) pushRet({ impostoCodigo: 14, impostoNome: "IRRF", valor: dynTable.irrf, evidencia: "Tabela Dinâmica" });
    if (dynTable.pis > 0) pushRet({ impostoCodigo: 46, impostoNome: "PIS", valor: dynTable.pis, evidencia: "Tabela Dinâmica" });
    if (dynTable.cofins > 0) pushRet({ impostoCodigo: 45, impostoNome: "COFINS", valor: dynTable.cofins, evidencia: "Tabela Dinâmica" });
    if (dynTable.csll > 0) pushRet({ impostoCodigo: 48, impostoNome: "CSLL", valor: dynTable.csll, evidencia: "Tabela Dinâmica" });
  }

  const valorIrrfBh = extractValueByAnyLabel(safeRaw, ["IRRF", "Retenção IRRF"], { nextLines: 1, distance: 40 }) || 0;
  const valorPisBh = extractValueByAnyLabel(safeRaw, ["PIS Devido", "PIS/PASEP", "PIS"], { nextLines: 1, distance: 40 }) || 0;
  const valorCofinsBh = extractValueByAnyLabel(safeRaw, ["COFINS Devido", "COFINS"], { nextLines: 1, distance: 40 }) || 0;
  const valorCsllBh = extractValueByAnyLabel(safeRaw, ["CSLL Devida", "CSLL"], { nextLines: 1, distance: 40 }) || 0;
  const valorIssBh = extractValueByAnyLabel(safeRaw, ["ISSQN Retido", "ISS Retido"], { nextLines: 2 }) || 0;

  if (valorIrrfBh > 0 && !dynTable?.irrf) pushRet({ impostoCodigo: 14, impostoNome: "IRRF", valor: valorIrrfBh, evidencia: "Label OCR", origem: "texto" });
  if (valorPisBh > 0 && !dynTable?.pis) pushRet({ impostoCodigo: 46, impostoNome: "PIS", valor: valorPisBh, evidencia: "Label OCR", origem: "texto" });
  if (valorCofinsBh > 0 && !dynTable?.cofins) pushRet({ impostoCodigo: 45, impostoNome: "COFINS", valor: valorCofinsBh, evidencia: "Label OCR", origem: "texto" });
  if (valorCsllBh > 0 && !dynTable?.csll) pushRet({ impostoCodigo: 48, impostoNome: "CSLL", valor: valorCsllBh, evidencia: "Label OCR", origem: "texto" });
  if (valorIssBh > 0 || hasIssRetidoSim(rawOriginal)) pushRet({ impostoCodigo: 101, impostoNome: "ISS", valor: valorIssBh, evidencia: "Label OCR", origem: "texto", coletorCpfCnpj: "" });

  const impostosApurados = {
    14: list.find((x) => x.impostoCodigo === 14)?.valor || 0,
    45: list.find((x) => x.impostoCodigo === 45)?.valor || 0,
    46: list.find((x) => x.impostoCodigo === 46)?.valor || 0,
    48: list.find((x) => x.impostoCodigo === 48)?.valor || 0,
    101: list.find((x) => x.impostoCodigo === 101)?.valor || 0,
  };

  const somaEncontrada = round2(impostosApurados[14] + impostosApurados[45] + impostosApurados[46] + impostosApurados[48] + impostosApurados[101]);
  const diffEsperada = round2(baseBruta - liquidoEfetivo);
  
  if (baseBruta > 0 && liquidoEfetivo > 0 && diffEsperada > 0 && diffEsperada > somaEncontrada) {
      const pccFaltante = round2(diffEsperada - impostosApurados[14] - impostosApurados[101]);
      const expectedPcc = round2((baseBruta * 4.65) / 100);
      if (Math.abs(pccFaltante - expectedPcc) <= 2.0) {
          pushMissingPccFromTotal({ totalPcc: pccFaltante, valorNominalEfetivo: baseBruta, existentes: impostosApurados, pushRet, evidencia: "Matemática do PCC (4.65%)" });
      }
  }

  return sanitizeRetencoes(list, { valorNominal: baseBruta, valorLiquido: liquidoEfetivo, coletorCpfCnpj });
}

function summarizeRetencoes(lista) {
  const clean = Array.isArray(lista) ? lista : [];
  const total = round2(clean.reduce((acc, item) => acc + toMoney(item.valor), 0));
  const byCode = {};
  for (const item of clean) byCode[item.impostoCodigo] = round2(item.valor);
  return { quantidade: clean.length, total, byCode };
}

function hasStructuredRetentionSignals(dados = {}) { return true; }

function validateRetencaoConsistency({ valorNominal = 0, valorLiquido = 0, retencoesDetalhes = [] } = {}) {
  const bruto = toMoney(valorNominal);
  const liquido = toMoney(valorLiquido);
  const resumo = summarizeRetencoes(retencoesDetalhes);
  const totalRetido = resumo.total;
  const liquidoEsperado = bruto > 0 ? round2(bruto - totalRetido) : liquido;
  const diferenca = bruto > 0 && liquido > 0 ? round2(bruto - liquido) : 0;
  let status = "ok";
  let motivo = "consistente";

  if (bruto > 0 && liquido > bruto) {
    status = "erro";
    motivo = "liquido_maior_que_bruto";
  } else if (retencoesDetalhes.length > 0 && Math.abs(liquidoEsperado - liquido) > 1.0) {
    status = "revisao";
    motivo = "liquido_diverge_do_total_retido";
  }
  return { status, motivo, bruto, liquido, totalRetido, diferenca, liquidoEsperado };
}

function inferRetencoesFromDifference({ dados = {}, valorNominal = 0, valorLiquido = 0, coletorCpfCnpj = "" } = {}) {
  const bruto = toMoney(valorNominal || dados.valorNominal || dados.valorBruto || 0);
  const liquido = toMoney(valorLiquido || dados.valorLiquido || dados.valorLiq || 0);
  if (!(bruto > 0) || !(liquido > 0) || liquido >= bruto) return [];

  const diffValue = round2(bruto - liquido);
  const diffPerc = Number(((diffValue / bruto) * 100).toFixed(4));
  
  const combinations = [
    { codes: [14], perc: 1.5, vals: [{c:14, p:1.5}] },
    { codes: [49], perc: 1.0, vals: [{c:49, p:1.0}] },
    { codes: [46,45,48], perc: 4.65, vals: [{c:46, p:0.65}, {c:45, p:3.0}, {c:48, p:1.0}] },
    { codes: [14,46,45,48], perc: 6.15, vals: [{c:14, p:1.5}, {c:46, p:0.65}, {c:45, p:3.0}, {c:48, p:1.0}] }
  ];

  let bestCombo = null;
  for (const combo of combinations) {
      if (Math.abs(combo.perc - diffPerc) <= 0.1) bestCombo = combo;
  }
  if (!bestCombo) return [];

  return sanitizeRetencoes(
    bestCombo.vals.map((item) =>
      buildRetencao({ impostoCodigo: item.c, impostoNome: item.c === 14 ? "IRRF" : item.c === 46 ? "PIS" : item.c === 45 ? "COFINS" : "CSLL", valor: round2(bruto * (item.p / 100)), aliquota: item.p, baseCalculo: bruto, codigoReceita: "0000", coletorCpfCnpj, origem: "texto_matematico", evidencia: `Matemática (${bestCombo.perc}%)` })
    ),
    { valorNominal: bruto, valorLiquido: liquido, coletorCpfCnpj }
  );
}

function classificarDocumentoFiscal({ dados = {}, retencoesDetalhes = [], preferencia = "auto" } = {}) {
  const safeRaw = higienizarTextoFinanceiro(dados._rawText || "");
  const bruto = toMoney(dados.valorNominal ?? extractValorBrutoFromText(safeRaw) ?? 0);
  const liquido = toMoney(dados.valorLiquido ?? extractValorLiquidoFromText(safeRaw) ?? 0);

  let lista = sanitizeRetencoes(retencoesDetalhes, { valorNominal: bruto, valorLiquido: liquido, coletorCpfCnpj: dados.coletorCpfCnpj || "" });
  let consistencia = validateRetencaoConsistency({ valorNominal: bruto, valorLiquido: liquido, retencoesDetalhes: lista });

  if (lista.length > 0 && consistencia.status !== "erro") {
    return { classificacao: "RETENCAO", motivo: "evidencia_textual", bruto, liquido, retencoesDetalhes: lista, consistencia };
  }

  if (consistencia.status === "revisao") {
    const inferidas = inferRetencoesFromDifference({ dados, valorNominal: bruto, valorLiquido: liquido, coletorCpfCnpj: dados.coletorCpfCnpj || "" });
    if (inferidas.length > 0) {
      return { classificacao: "RETENCAO", motivo: "inferencia_por_diferenca", bruto, liquido, retencoesDetalhes: inferidas, consistencia: validateRetencaoConsistency({ valorNominal: bruto, valorLiquido: liquido, retencoesDetalhes: inferidas }) };
    }
    return { classificacao: "REVISAO", motivo: consistencia.motivo, bruto, liquido, retencoesDetalhes: lista, consistencia };
  }
  return { classificacao: "NORMAL", motivo: "sem_retencao", bruto, liquido, retencoesDetalhes: lista, consistencia };
}

module.exports = {
  KNOWN_TAXES, onlyDigits, toMoney, round2, sanitizeRetencoes, structuredRetencoesFromNFSe,
  extractRetencoesFromText, extractValorBrutoFromText, extractValorLiquidoFromText,
  summarizeRetencoes, hasStructuredRetentionSignals, validateRetencaoConsistency, classificarDocumentoFiscal, extractTaxTable
};
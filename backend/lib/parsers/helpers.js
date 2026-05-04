// backend/lib/parsers/helpers.js
//
// Helpers compartilhados pelos parsers fiscais.
// Tudo que é "formato-agnóstico" mora aqui.

function onlyDigits(v) {
  return String(v || "").replace(/\D+/g, "");
}

/**
 * Converte strings monetárias brasileiras/internacionais para Number.
 *  - "1.234,56"  -> 1234.56
 *  - "1234,56"   -> 1234.56
 *  - "1234.56"   -> 1234.56
 *  - "R$ 1.234,56" -> 1234.56
 *  - null/""/NaN -> 0
 *
 * Resultado sempre com 2 casas de precisão.
 */
function toMoney(input) {
  if (input === undefined || input === null || input === "") return 0;
  if (typeof input === "number") {
    return Number.isFinite(input) ? Number(input.toFixed(2)) : 0;
  }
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

/**
 * Converte strings de alíquota em percentual normalizado (4 casas decimais).
 *  - "2,5"   -> 2.5
 *  - "0.025" -> 0.025 (NÃO multiplica — quem decide se é fração ou % é o chamador)
 *
 * Se você espera percentual humano (3, 1.5, 0.65), passe já nesse formato.
 */
function toPercent(input) {
  const n = toMoney(input);
  return n > 0 ? Number(n.toFixed(4)) : 0;
}

/**
 * Se o valor vem em fração (0.025 = 2.5%), converte para percentual humano.
 * Usado por parsers onde a alíquota vem como 0.025 em vez de 2.5.
 *
 * Heurística: se <= 1, assumimos que é fração e multiplicamos por 100.
 * Se > 1, já é percentual (até 100%).
 */
function normalizeAliquotaToPercent(aliquotaRaw) {
  const n = toMoney(aliquotaRaw);
  if (n <= 0) return 0;
  // NFSe BH vem como "0.025" querendo dizer 2.5%
  // NFSe SP vem como "2,00" querendo dizer 2%
  // Heurística: 0 < aliquota <= 1 -> fração, > 1 -> percentual direto
  if (n <= 1) return Number((n * 100).toFixed(4));
  return Number(n.toFixed(4));
}

function round2(n) {
  return Number(Number(n || 0).toFixed(2));
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

/**
 * Normaliza datas BR/ISO para "YYYY-MM-DD" (só data, sem hora).
 * Retorna null se não conseguir parsear.
 *
 * Aceita:
 *  - "2025-12-01"
 *  - "2025-12-01T10:30:00"
 *  - "2025-12-01T10:30:00-03:00"
 *  - "01/12/2025"
 *
 * NUNCA usa new Date(string) sem um regex seguro antes — comportamento
 * de new Date() depende de locale e dá off-by-one por timezone.
 */
function parseDateToISODate(v) {
  if (!v) return null;
  const s = String(v).trim();
  if (!s) return null;

  // YYYY-MM-DD[Tqualquer...]
  const mIso = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(s);
  if (mIso) return `${mIso[1]}-${mIso[2]}-${mIso[3]}`;

  // DD/MM/YYYY
  const mBr = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  if (mBr) return `${mBr[3]}-${mBr[2]}-${mBr[1]}`;

  return null;
}

/**
 * Converte "YYYY-MM-DD" (ou null) para ISO UTC midnight "YYYY-MM-DDT00:00:00.000Z".
 * Esse é o formato que o ExternalErp aceita em campos de data.
 */
function isoDateToExternalErpIso(isoDate) {
  if (!isoDate) return null;
  return `${isoDate}T00:00:00.000Z`;
}

/**
 * Higieniza texto financeiro: tira CNPJ/CPF/CEP/datas pra evitar falsos
 * positivos em regex que procuram valores monetários.
 *
 * Mantém letras, espaços e números "reais".
 */
function higienizarTextoFinanceiro(text) {
  if (!text) return "";
  return String(text)
    .replace(/\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/g, " [CNPJ] ")
    .replace(/\d{3}\.\d{3}\.\d{3}-\d{2}/g, " [CPF] ")
    .replace(/\d{5}-\d{3}/g, " [CEP] ")
    .replace(/\d{2}\/\d{2}\/\d{4}/g, " [DATA] ");
}

function firstNonEmpty(...vals) {
  for (const v of vals) {
    if (v === undefined || v === null) continue;
    const s = String(v).trim();
    if (s !== "") return v;
  }
  return null; // IMPORTANTE: null, não undefined
}

/**
 * Extrai texto de uma tag XML (primeira ocorrência, qualquer nível).
 * Passa uma lista de aliases e pega a primeira que casar.
 * Retorna "" (não null) pra compatibilidade com código antigo que faz .trim().
 */
function extractTagText(xml, tagNames) {
  const tags = Array.isArray(tagNames) ? tagNames : [tagNames];
  for (const tag of tags) {
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
    const m = String(xml || "").match(re);
    if (m && m[1] !== undefined) {
      const val = decodeXmlEntities(m[1]).replace(/\s+/g, " ").trim();
      if (val !== "") return val;
    }
  }
  return "";
}

/**
 * Acha TODAS as ocorrências de uma tag (útil quando a tag aparece dentro de
 * blocos diferentes, ex.: ValorIr em Servico/Valores E em ValoresNfse).
 */
function extractAllTagTexts(xml, tagNames) {
  const tags = Array.isArray(tagNames) ? tagNames : [tagNames];
  const out = [];
  for (const tag of tags) {
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "gi");
    let m;
    while ((m = re.exec(String(xml || ""))) !== null) {
      const val = decodeXmlEntities(m[1]).replace(/\s+/g, " ").trim();
      if (val !== "") out.push(val);
    }
  }
  return out;
}

/**
 * Detecta se um buffer está em UTF-16 LE/BE pelo BOM ou por padrão de
 * bytes nulos intercalados (comum em XMLs exportados de prefeituras).
 *
 * Retorna o encoding detectado ou null. Use com `buffer.toString(encoding)`.
 */
function detectXmlEncoding(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  // BOM UTF-16 LE
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return "utf16le";
  // BOM UTF-16 BE (Node trata como utf16le com swap — raro em XMLs BR)
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return "utf16le"; // fallback
  // BOM UTF-8
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return "utf8";
  }
  // Heurística sem BOM: muitos bytes nulos intercalados = UTF-16
  const sample = buffer.slice(0, Math.min(200, buffer.length));
  let nulls = 0;
  for (let i = 0; i < sample.length; i++) if (sample[i] === 0) nulls++;
  if (nulls / sample.length > 0.3) return "utf16le";
  return "utf8";
}

/**
 * Lê um buffer XML com detecção de encoding e devolve string UTF-8 limpa.
 */
function decodeXmlBuffer(buffer) {
  if (typeof buffer === "string") return buffer;
  if (!Buffer.isBuffer(buffer)) return String(buffer || "");
  const enc = detectXmlEncoding(buffer);
  let text = buffer.toString(enc || "utf8");
  // Remove BOM se sobrou
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

module.exports = {
  onlyDigits,
  toMoney,
  toPercent,
  round2,
  normalizeAliquotaToPercent,
  decodeXmlEntities,
  parseDateToISODate,
  isoDateToExternalErpIso,
  higienizarTextoFinanceiro,
  firstNonEmpty,
  extractTagText,
  extractAllTagTexts,
  detectXmlEncoding,
  decodeXmlBuffer,
};

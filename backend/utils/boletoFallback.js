// backend/utils/boletoFallback.js
// Fallback simples (sem IA) usando texto extraído do PDF.

const pdfParse = require("pdf-parse");
const { toMoney } = require("./money");

const onlyDigits = (s) => String(s ?? "").replace(/\D+/g, "");

function pickLine(text) {
  // Linha digitável padrão (47/48 dígitos) pode vir com espaços/pontos
  const candidates = [];
  const regexes = [
    /(\d{5})\.(\d{5})\s(\d{5})\.(\d{6})\s(\d{5})\.(\d{6})\s(\d)\s(\d{14})/g,
    /(\d{47,48})/g
  ];
  for (const re of regexes) {
    let m;
    while ((m = re.exec(text)) !== null) {
      const digits = onlyDigits(m[0]);
      if (digits.length === 47 || digits.length === 48) candidates.push(digits);
    }
  }
  return candidates[0] || null;
}

function pickBarcode(text) {
  // Código de barras: 44 dígitos
  const m = text.match(/(\d[\d\s\.\-]{43,80}\d)/);
  if (!m) return null;
  const d = onlyDigits(m[1]);
  if (d.length === 44) return d;
  return null;
}

function pickDate(text, labels) {
  for (const label of labels) {
    const re = new RegExp(label + "\\s*[:\\-]?\\s*(\\d{2}\\/\\d{2}\\/\\d{4})", "i");
    const m = text.match(re);
    if (m) return m[1];
  }
  return null;
}

function pickValor(text) {
  const labels = ["Valor do Documento", "Valor", "(\\bR\\$\\b)"];
  // tenta pegar valores tipo 1.234,56
  const re = /(R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2}|\d+\.\d{2})/g;
  let best = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    const val = toMoney(m[2]);
    if (val > best) best = val; // costuma ter vários números; escolhe o maior
  }
  if (best > 0) return best;
  return null;
}

async function fallbackExtractBoleto(pdfBuffer) {
  const data = await pdfParse(pdfBuffer);
  const text = (data.text || "").replace(/\s+/g, " ").trim();

  const linhaDigitavel = pickLine(text);
  const codigoBarras = pickBarcode(text);
  const dataVencimento = pickDate(text, ["Vencimento", "Data de Vencimento"]);
  const dataEmissao = pickDate(text, ["Emiss", "Data de Emiss", "Data do Documento"]);
  const valor = pickValor(text);

  return {
    documento: {
      linhaDigitavel,
      codigoBarras,
      nossoNumero: null,
      numeroDocumento: null,
      banco: null,
      valor,
      dataVencimento,
      dataEmissao
    },
    beneficiario: { nome: null, documento: null },
    pagador: { nome: null, documento: null },
    instrucoes: null,
    observacoes: "fallback(pdf-parse)",
    confianca: 0.2
  };
}

module.exports = { fallbackExtractBoleto };

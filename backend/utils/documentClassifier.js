// backend/utils/documentClassifier.js

function normalizeText(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\u00a0/g, " ")
    .replace(/\r/g, "\n")
    .replace(/[ \t]+/g, " ");
}

function scoreTokens(text, tokens) {
  const raw = normalizeText(text);
  return tokens.reduce((acc, token) => {
    if (raw.includes(token)) return acc + 1;
    return acc;
  }, 0);
}

function detectFiscalModel(text) {
  const raw = normalizeText(text);

  if (
    raw.includes("nfs-e") ||
    raw.includes("nota fiscal de servico eletronica") ||
    raw.includes("prestador de servico") ||
    raw.includes("tomador de servico") ||
    raw.includes("prefeitura municipal")
  ) {
    return "NFSE";
  }

  if (
    raw.includes("danfe") ||
    raw.includes("chave de acesso") ||
    raw.includes("natureza da operacao") ||
    raw.includes("cfop") ||
    raw.includes("nota fiscal eletronica")
  ) {
    return "NFE";
  }

  if (
    raw.includes("cte") ||
    raw.includes("conhecimento de transporte eletronico")
  ) {
    return "CTE";
  }

  if (
    raw.includes("mdfe") ||
    raw.includes("manifesto eletronico de documentos fiscais")
  ) {
    return "MDFE";
  }

  return "UNKNOWN";
}

function classifyPdfRole({ text, fileName = "" }) {
  const raw = normalizeText(text);
  const file = normalizeText(fileName);

  const boletoTokens = [
    "boleto",
    "linha digitavel",
    "codigo de barras",
    "nosso numero",
    "cedente",
    "sacado",
    "beneficiario",
    "pagador",
    "agencia",
    "conta corrente",
    "carteira",
    "vencimento",
    "banco",
  ];

  const fiscalTokens = [
    "nota fiscal",
    "nfs-e",
    "nf-e",
    "danfe",
    "prefeitura municipal",
    "prestador de servico",
    "tomador de servico",
    "valor do servico",
    "valor liquido",
    "tributos federais",
    "issqn",
    "chave de acesso",
    "natureza da operacao",
  ];

  let boletoScore = scoreTokens(raw, boletoTokens);
  let fiscalScore = scoreTokens(raw, fiscalTokens);

  const fileNameBoletoHint = /boleto|cobranca|cobran[çc]a/.test(file);
  const fileNameFiscalHint = /nfs|nf-|nf_|nota|danfe|fiscal/.test(file);

  if (fileNameBoletoHint) boletoScore += 3;
  if (fileNameFiscalHint) fiscalScore += 2;

  if (/linha digitavel|codigo de barras|nosso numero/.test(raw)) boletoScore += 4;
  if (/nfs-e|danfe|prestador de servico|prefeitura municipal/.test(raw)) fiscalScore += 4;

  const fiscalModel = detectFiscalModel(text);

  let role = "unknown";
  if (boletoScore >= fiscalScore + 2) role = "boleto";
  else if (fiscalScore >= boletoScore + 2) role = "fiscal";
  else if (fiscalModel !== "UNKNOWN") role = "fiscal";
  else if (fileNameBoletoHint) role = "boleto";
  else if (fileNameFiscalHint) role = "fiscal";

  return {
    role,
    boletoScore,
    fiscalScore,
    fiscalModel,
    fileNameBoletoHint,
    fileNameFiscalHint,
  };
}

function pickBestPdfCandidates(pdfDocs = []) {
  const classified = pdfDocs.map((doc, index) => ({
    ...doc,
    _index: index,
    ...classifyPdfRole({
      text: doc.text || "",
      fileName: doc.originalname || "",
    }),
  }));

  const boletoPdf =
    [...classified]
      .filter(
        (doc) =>
          doc.role === "boleto" ||
          doc.fileNameBoletoHint ||
          doc.boletoScore > 0
      )
      .sort((a, b) => {
        if (b.fileNameBoletoHint !== a.fileNameBoletoHint) {
          return Number(b.fileNameBoletoHint) - Number(a.fileNameBoletoHint);
        }
        return b.boletoScore - a.boletoScore;
      })[0] || null;

  const fiscalPdf =
    [...classified]
      .filter((doc) => doc._index !== boletoPdf?._index)
      .sort((a, b) => {
        const aScore =
          a.fiscalScore +
          (a.fiscalModel !== "UNKNOWN" ? 3 : 0) +
          (a.fileNameFiscalHint ? 2 : 0);
        const bScore =
          b.fiscalScore +
          (b.fiscalModel !== "UNKNOWN" ? 3 : 0) +
          (b.fileNameFiscalHint ? 2 : 0);
        return bScore - aScore;
      })[0] ||
    (classified.length === 1 && classified[0].role !== "boleto"
      ? classified[0]
      : null);

  return {
    classified,
    boletoPdf,
    fiscalPdf,
  };
}

module.exports = {
  detectFiscalModel,
  classifyPdfRole,
  pickBestPdfCandidates,
};

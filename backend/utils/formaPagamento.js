// backend/utils/formaPagamento.js

function onlyDigits(v) {
  if (!v) return "";
  return String(v).replace(/\D+/g, "");
}

/**
 * Classifica a forma de pagamento para o ExternalErp.
 * Regras da reunião:
 * - Itaú (título próprio): começa com 3419
 * - Concessionária/conta pública: começa com 8
 * - Demais bancos: título de outros bancos
 */
function classificarFormaPagamento({ linhaDigitavel, codigoBarras, isPix, isTed } = {}) {
  if (isPix) return { categoria: "PIX", codigo: null, motivo: "pix-identificado" };
  if (isTed) return { categoria: "TED", codigo: null, motivo: "ted-identificado" };

  const linha = onlyDigits(linhaDigitavel) || onlyDigits(codigoBarras);
  if (!linha) return { categoria: null, codigo: null, motivo: "sem-linha" };

  if (linha.startsWith("8")) {
    return { categoria: "CONCESSIONARIA", codigo: null, motivo: "prefixo-8" };
  }

  if (linha.startsWith("3419")) {
    return { categoria: "TITULO_PROPRIO_BANCO", codigo: null, motivo: "itau-3419" };
  }

  return { categoria: "TITULO_OUTROS_BANCOS", codigo: null, motivo: "default" };
}

function mapCategoriaToExternalErpCodigo(categoria) {
  const envMap = {
    TITULO_PROPRIO_BANCO: process.env.ERP_FORMA_PAGAMENTO_TITULO_PROPRIO ?? "1",
    TITULO_OUTROS_BANCOS: process.env.ERP_FORMA_PAGAMENTO_TITULO_OUTROS ?? "2",
    CONCESSIONARIA: process.env.ERP_FORMA_PAGAMENTO_CONCESSIONARIA ?? "3",
    PIX: process.env.ERP_FORMA_PAGAMENTO_PIX ?? "4",
    TED: process.env.ERP_FORMA_PAGAMENTO_TED ?? "5"
  };

  const raw = envMap[categoria];
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function classifyFormaPagamento(input) {
  if (typeof input === "string" || typeof input === "number") {
    const r = classificarFormaPagamento({ linhaDigitavel: String(input), codigoBarras: String(input) });
    return r.categoria;
  }
  const r = classificarFormaPagamento(input || {});
  return r.categoria;
}

function mapFormaPagamentoToExternalErpCodigo(categoria) {
  return mapCategoriaToExternalErpCodigo(categoria);
}

module.exports = {
  onlyDigits,
  classificarFormaPagamento,
  mapCategoriaToExternalErpCodigo,
  classifyFormaPagamento,
  mapFormaPagamentoToExternalErpCodigo
};
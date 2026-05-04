// backend/lib/aiArbiter/boletoExtractor.js
//
// AI-assisted boleto (Brazilian payment slip) extraction from PDFs.
// Used as a fallback when the regex-based extractor in utils/ fails.
//
// STUB: returns null when AI is not configured, allowing the caller to
// fall back to the regex extractor without breaking the flow.

async function extractBoletoFromPdfBuffer(buffer) {
  if (!process.env.AI_PROVIDER || !process.env.AI_API_KEY) {
    return null;
  }

  // TODO: implement AI-based boleto extraction.
  // Should return: { linhaDigitavel, codigoBarras, bancoCodigo, vencimento, valor }
  return null;
}

module.exports = { extractBoletoFromPdfBuffer };

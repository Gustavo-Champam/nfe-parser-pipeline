// backend/lib/aiArbiter/documentValidator.js
//
// AI-assisted fiscal document validation. Used to extract structured data
// from PDF text when the deterministic extractor cannot find required fields.
//
// STUB: all functions return null when AI is not configured.

async function extractFiscalDataWithAI(pdfBuffer) {
  if (!process.env.AI_PROVIDER || !process.env.AI_API_KEY) {
    return null;
  }
  // TODO: implement structured extraction
  // Should return: { pessoaCnpjCpf, valorNominal, valorLiquido, numeroDocumento }
  return null;
}

async function extractBoletoSafe({ buf }) {
  if (!process.env.AI_PROVIDER || !process.env.AI_API_KEY) {
    return null;
  }
  // TODO: implement
  return null;
}

async function validateNotaWithAI(doc, rawText) {
  if (!process.env.AI_PROVIDER || !process.env.AI_API_KEY) {
    return { valid: true, warnings: [] };
  }
  // TODO: implement AI validation
  return { valid: true, warnings: [] };
}

module.exports = {
  extractFiscalDataWithAI,
  extractBoletoSafe,
  validateNotaWithAI,
};

// backend/lib/aiArbiter/arbiter.js
//
// AI arbiter — hybrid strategy.
//
// What it does:
//   When the structured parser produces a result that's mathematically
//   inconsistent (gross - retentions != net) OR shows clear retention
//   keywords in the raw text but the parser found nothing, this module
//   asks an LLM to re-read the document and provide a structured opinion.
//
// Why it's separate:
//   - Calling an LLM on every document is expensive and slow.
//   - Never calling lets bad cases slip through silently.
//   - Calling only when there's doubt is the best of both worlds.
//
// When to call (decision logic in shouldArbitrate):
//   1. Parser found retentions but math doesn't close (tolerance: R$ 0.02).
//   2. Parser found ZERO retentions, but raw text has retention keywords
//      (IRRF, PIS, COFINS, CSLL, ISS retido, PCC, 4.65%).
//   3. Suspicious gross-net gap (>1% of nominal value) without retention.
//
// IMPORTANT: This is a STUB module. To enable AI arbitration:
//   1. Set AI_PROVIDER, AI_API_KEY, AI_MODEL in .env
//   2. Implement callProvider() below for your chosen LLM API
//   3. The decision logic and prompt template below are production-ready.

const RETENTION_KEYWORDS = [
  /IRRF/i, /\bIRPJ\b/i,
  /\bPIS\b/i, /\bCOFINS\b/i, /\bCSLL\b/i,
  /\bISS\s*retid/i, /\bPCC\b/i,
  /\b4[.,]65\s*%/, /\b1[.,]5\s*%/,
];

/**
 * Decides whether the AI arbiter should be invoked for a given document.
 *
 * @param {Object} doc - Canonical fiscal document
 * @param {string} rawText - Raw text from the source (XML body or PDF text)
 * @returns {{ shouldCall: boolean, reason: string }}
 */
function shouldArbitrate(doc, rawText = "") {
  const ret = (doc.retencoes || []).reduce((s, r) => s + Number(r.valor || 0), 0);
  const gross = Number(doc.valorNominal || 0);
  const net = Number(doc.valorLiquido || 0);

  // Case 1: parser found retentions but math doesn't close
  if (ret > 0) {
    const expected = gross - ret;
    if (Math.abs(expected - net) > 0.02) {
      return {
        shouldCall: true,
        reason: `math_inconsistent: gross(${gross}) - retentions(${ret}) = ${expected.toFixed(2)}, but net = ${net}`,
      };
    }
  }

  // Case 2: parser found zero retentions but text has keywords
  if (ret === 0 && rawText) {
    const hasKeywords = RETENTION_KEYWORDS.some((re) => re.test(rawText));
    if (hasKeywords) {
      return {
        shouldCall: true,
        reason: "zero_retentions_but_keywords_in_text",
      };
    }
  }

  // Case 3: suspicious gross-net gap without retention explanation
  if (gross > 0 && net > 0 && ret === 0) {
    const gap = gross - net;
    if (gap > gross * 0.01) {
      return {
        shouldCall: true,
        reason: `gross_net_gap_unexplained: gap=${gap.toFixed(2)} (${((gap / gross) * 100).toFixed(1)}%)`,
      };
    }
  }

  return { shouldCall: false, reason: "math_ok" };
}

/**
 * Calls the configured LLM provider. STUB — implement for your provider.
 *
 * @param {string} prompt
 * @returns {Promise<Object|null>}
 */
async function callProvider(prompt) {
  const provider = process.env.AI_PROVIDER;
  const apiKey = process.env.AI_API_KEY;

  if (!provider || !apiKey) {
    // AI not configured — silently disabled
    return null;
  }

  // TODO: implement provider-specific call.
  //
  // Example for OpenAI-compatible APIs:
  //   const axios = require("axios");
  //   const res = await axios.post(
  //     `${process.env.AI_BASE_URL}/v1/chat/completions`,
  //     {
  //       model: process.env.AI_MODEL,
  //       messages: [{ role: "user", content: prompt }],
  //       response_format: { type: "json_object" },
  //     },
  //     { headers: { Authorization: `Bearer ${apiKey}` } }
  //   );
  //   return JSON.parse(res.data.choices[0].message.content);

  console.warn(`[aiArbiter] AI_PROVIDER=${provider} configured but callProvider() is a stub`);
  return null;
}

/**
 * Main entry point: arbitrates a fiscal document.
 *
 * @param {Object} doc - Canonical fiscal document
 * @param {string} rawText - Raw text fallback
 * @returns {Promise<Object|null>} - Suggested corrections or null
 */
async function arbitrarComIA(doc, rawText = "") {
  const decision = shouldArbitrate(doc, rawText);

  if (!decision.shouldCall) {
    return null;
  }

  const prompt = buildPrompt(doc, rawText, decision.reason);
  const response = await callProvider(prompt);

  if (!response) {
    // AI disabled or failed — return null, caller falls back to parser result
    return null;
  }

  return {
    source: "ai_arbiter",
    reason: decision.reason,
    ...response,
  };
}

function buildPrompt(doc, rawText, reason) {
  return `
You are reviewing a Brazilian fiscal document (NFe/NFSe) where the structured
parser produced a result that needs verification.

Reason for review: ${reason}

Parser output:
${JSON.stringify({
  numeroDocumento: doc.numeroDocumento,
  valorNominal: doc.valorNominal,
  valorLiquido: doc.valorLiquido,
  retencoes: doc.retencoes,
}, null, 2)}

Raw text from document (truncated):
${(rawText || "").slice(0, 4000)}

Return a JSON object with this exact shape:
{
  "valorNominal": <number>,
  "valorLiquido": <number>,
  "retencoes": [
    { "impostoNome": "IRRF" | "PIS" | "COFINS" | "CSLL" | "ISS" | "INSS",
      "valor": <number>,
      "aliquota": <number>,
      "evidencia": "<exact text snippet supporting this>" }
  ],
  "confidence": <0..1>,
  "notes": "<brief explanation>"
}
  `.trim();
}

module.exports = {
  arbitrarComIA,
  shouldArbitrate,
};

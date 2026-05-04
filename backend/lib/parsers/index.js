// backend/lib/parsers/index.js
//
// Dispatcher de parsers fiscais.
//
// Responsabilidades:
//   1. Detectar encoding do XML (UTF-8 / UTF-16)
//   2. Detectar formato (ABRASF, PrefSP, NFe SEFAZ, Pinhais, ExternalErp)
//   3. Delegar para o parser certo
//   4. Aplicar validações pós-parse (consistência matemática)
//   5. Devolver sempre um DocumentoFiscalCanonico (nunca throw de baixo nível)
//
// Este módulo SUBSTITUI a combinação xmlNormalize.js + parseXmlToDoc.
// A API pública é uma só: parseFiscalDocument(xmlOrBuffer).

const { isAbrasf, parseAbrasf } = require("./abrasf");
const { isPrefSp, parsePrefSp } = require("./prefSp");
const { isNfeSefaz, parseNfeSefaz } = require("./nfeSefaz");
const { isPinhais, parsePinhais } = require("./pinhais");
const { decodeXmlBuffer } = require("./helpers");
const {
  createCanonicalDoc,
  recalcRetencoesTotal,
  checkConsistenciaMatematica,
} = require("./canonical");

/**
 * Formato "ExternalErp" é um XML já pré-montado no layout de integração
 * (DocumentoFinanceiroIntegracaoLayout). Não é um documento fiscal e
 * não deve ser reprocessado como tal. Detectamos e sinalizamos.
 */
function isErpLayout(xml) {
  return /<DocumentoFinanceiroIntegracaoLayout\b/.test(String(xml || ""));
}

/**
 * Detecta o formato do XML. Ordem importa:
 * 1. ExternalErp → rejeita (não é fiscal)
 * 2. NFe SEFAZ com namespace oficial
 * 3. ABRASF (Nfse/CompNfse com InfNfse)
 * 4. PrefSP (CPFCNPJPrestador, ChaveNFe, RetornoConsulta, WKRadar)
 * 5. Pinhais (nfse lowercase com cpfcnpj)
 */
function detectFormat(input) {
  const xml = decodeXmlBuffer(input);
  const s = String(xml || "");
  if (!s.trim()) return "empty";
  if (isErpLayout(s)) return "erp_layout";
  if (isNfeSefaz(s)) return "nfe_sefaz";
  if (isAbrasf(s)) return "abrasf";
  if (isPrefSp(s)) return "prefsp";
  if (isPinhais(s)) return "pinhais";
  return "unknown";
}

/**
 * Faz o parse de um documento fiscal (XML) e retorna o canônico.
 *
 * @param {string|Buffer} input  XML em string ou Buffer (UTF-8/UTF-16)
 * @returns {import('./canonical').DocumentoFiscalCanonico}
 */
function parseFiscalDocument(input) {
  const xml = decodeXmlBuffer(input);
  const format = detectFormat(xml);

  let doc;
  try {
    switch (format) {
      case "nfe_sefaz":
        doc = parseNfeSefaz(xml);
        break;
      case "abrasf":
        doc = parseAbrasf(xml);
        break;
      case "prefsp":
        doc = parsePrefSp(xml);
        break;
      case "pinhais":
        doc = parsePinhais(xml);
        break;
      case "erp_layout":
        doc = createCanonicalDoc();
        doc.tipo = "XML";
        doc.formatoOrigem = "erp_layout";
        doc._auditoria.parser = "none";
        doc._auditoria.warnings.push(
          "XML é um layout de integração ExternalErp, não um documento fiscal"
        );
        doc._rawText = xml;
        return doc;
      case "empty":
      case "unknown":
      default:
        doc = createCanonicalDoc();
        doc.tipo = "XML";
        doc.formatoOrigem = "unknown";
        doc._auditoria.parser = "none";
        doc._auditoria.warnings.push(
          `Formato XML não reconhecido (primeiros bytes: ${xml.slice(0, 80)})`
        );
        doc._rawText = xml;
        return doc;
    }
  } catch (err) {
    // Nenhum parser deve derrubar o processamento. Se alguma coisa
    // inesperada acontece, registramos no audit e devolvemos doc vazio.
    doc = createCanonicalDoc();
    doc.tipo = "XML";
    doc.formatoOrigem = format;
    doc._auditoria.parser = format;
    doc._auditoria.warnings.push(
      `Erro no parser ${format}: ${err?.message || err}`
    );
    doc._rawText = xml;
    return doc;
  }

  // Pós-processamento comum
  recalcRetencoesTotal(doc);

  const consistencia = checkConsistenciaMatematica(doc);
  if (!consistencia.consistente) {
    doc._auditoria.warnings.push(
      `Consistência: ${consistencia.motivo} (diferença: ${consistencia.diferenca})`
    );
  }

  return doc;
}

module.exports = {
  parseFiscalDocument,
  detectFormat,
};

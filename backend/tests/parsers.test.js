// backend/tests/parsers.test.js
//
// Smoke + correctness tests for the fiscal document parser dispatcher.
// Runs the dispatcher against synthetic fixtures covering the supported
// formats and asserts the canonical output is correct.

const fs = require("fs");
const path = require("path");
const { parseFiscalDocument, detectFormat } = require("../lib/parsers");
const a = require("./assert");

const FIXTURES = path.join(__dirname, "fixtures");

function loadFixture(name) {
  return fs.readFileSync(path.join(FIXTURES, name), "utf8");
}

// -----------------------------------------------------------------------------
// Format detection
// -----------------------------------------------------------------------------
console.log("\n[parsers] format detection");
{
  const xml = loadFixture("abrasf_1_00_with_retentions.xml");
  a.eq(detectFormat(xml), "abrasf", "abrasf 1.00 detected as abrasf");
}
{
  const xml = loadFixture("abrasf_2_04_no_retentions.xml");
  a.eq(detectFormat(xml), "abrasf", "abrasf 2.04 detected as abrasf");
}
{
  const xml = loadFixture("nfe_sefaz_with_retTrib.xml");
  a.eq(detectFormat(xml), "nfe_sefaz", "nfe sefaz detected");
}
{
  a.eq(detectFormat("<random>not a fiscal doc</random>"), "unknown", "unknown format detected");
  a.eq(detectFormat(""), "empty", "empty input detected");
}

// -----------------------------------------------------------------------------
// ABRASF 1.00 with retentions
// -----------------------------------------------------------------------------
console.log("\n[parsers] abrasf 1.00 with retentions");
{
  const xml = loadFixture("abrasf_1_00_with_retentions.xml");
  const doc = parseFiscalDocument(xml);

  a.eq(doc.tipo, "NFSE", "tipo is NFSE");
  a.eq(doc.formatoOrigem, "abrasf_1_00", "formatoOrigem detected");
  a.eq(doc.numeroDocumento, "1001", "document number extracted");
  a.eq(doc.prestadorCnpj, "11222333000181", "supplier CNPJ extracted");
  a.near(doc.valorNominal, 10000.0, "gross value");
  a.near(doc.valorLiquido, 9385.0, "net value");

  const retTotal = (doc.retencoes || []).reduce((s, r) => s + Number(r.valor || 0), 0);
  a.near(retTotal, 615.0, "sum of retentions = 65 + 300 + 150 + 100");

  // Retention sanity: bruto - retencoes = liquido (within R$ 0.02)
  a.near(doc.valorNominal - retTotal, doc.valorLiquido, "math: bruto - ret = liquido", 0.02);
}

// -----------------------------------------------------------------------------
// ABRASF 2.04 without retentions
// -----------------------------------------------------------------------------
console.log("\n[parsers] abrasf 2.04 without retentions");
{
  const xml = loadFixture("abrasf_2_04_no_retentions.xml");
  const doc = parseFiscalDocument(xml);

  a.eq(doc.tipo, "NFSE", "tipo is NFSE");
  a.ok(doc.formatoOrigem.startsWith("abrasf"), "formatoOrigem starts with abrasf");
  a.eq(doc.numeroDocumento, "2042", "document number extracted");
  a.eq(doc.prestadorCnpj, "44555666000177", "supplier CNPJ extracted");
  a.near(doc.valorNominal, 5500.0, "gross value");

  const retTotal = (doc.retencoes || []).reduce((s, r) => s + Number(r.valor || 0), 0);
  a.near(retTotal, 0, "no retentions present");
}

// -----------------------------------------------------------------------------
// NFe SEFAZ with retTrib block
// -----------------------------------------------------------------------------
console.log("\n[parsers] nfe sefaz with retTrib");
{
  const xml = loadFixture("nfe_sefaz_with_retTrib.xml");
  const doc = parseFiscalDocument(xml);

  a.eq(doc.tipo, "NFE", "tipo is NFE");
  a.eq(doc.formatoOrigem, "nfe_sefaz", "formatoOrigem is nfe_sefaz");
  a.eq(doc.numeroDocumento, "1001", "nNF extracted");
  a.eq(doc.prestadorCnpj, "11222333000181", "emit CNPJ extracted");
  a.near(doc.valorNominal, 15000.0, "vNF extracted");

  const retTotal = (doc.retencoes || []).reduce((s, r) => s + Number(r.valor || 0), 0);
  a.near(retTotal, 922.5, "sum of retTrib = PIS+COFINS+CSLL+IRRF");
}

// -----------------------------------------------------------------------------
// Robustness: parser never throws
// -----------------------------------------------------------------------------
console.log("\n[parsers] robustness — parsers never throw on garbage");
{
  const garbage = ["", "<", "<broken", "<a><b></c></a>", "not xml at all", "{json:true}"];
  for (const g of garbage) {
    try {
      const doc = parseFiscalDocument(g);
      a.ok(doc && typeof doc === "object", `garbage input handled: ${JSON.stringify(g.slice(0, 20))}`);
    } catch (err) {
      a.ok(false, `parser threw on garbage input: ${err.message}`);
    }
  }
}

// -----------------------------------------------------------------------------
// Encoding handling: UTF-16 input should not crash
// -----------------------------------------------------------------------------
console.log("\n[parsers] encoding — utf-16 input");
{
  const xml = loadFixture("abrasf_1_00_with_retentions.xml");
  const utf16Buffer = Buffer.from("\uFEFF" + xml, "utf16le");
  try {
    const doc = parseFiscalDocument(utf16Buffer);
    a.ok(doc && doc.tipo, "utf-16 input parsed without crashing");
  } catch (err) {
    a.ok(false, `utf-16 parser threw: ${err.message}`);
  }
}

a.summary("parsers");

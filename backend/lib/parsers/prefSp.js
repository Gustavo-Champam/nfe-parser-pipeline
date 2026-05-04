// backend/lib/parsers/prefSp.js
//
// Parser para NFSe Prefeitura SP (formato <RetornoConsulta> ou <NFe> com
// <CPFCNPJPrestador>).
//
// Retenções em PrefSP aparecem em tags próprias dentro do <NFe> raiz:
//   <ValorIR>, <ValorPIS>, <ValorCOFINS>, <ValorCSLL>, <ValorINSS>, <ValorISS>

const {
  toMoney,
  onlyDigits,
  parseDateToISODate,
  firstNonEmpty,
  extractTagText,
  round2,
} = require("./helpers");
const { createCanonicalDoc } = require("./canonical");

function isPrefSp(xml) {
  const s = String(xml || "");
  return (
    /<CPFCNPJPrestador\b/.test(s) ||
    /<ChaveNFe\b/.test(s) ||
    /<RetornoConsulta\b/.test(s) ||
    /<WKRadarNFSe\b/.test(s)
  );
}

function buildRetencao(xml, tagNames, codigo, nome, aliquotaPadrao, base) {
  const valor = toMoney(extractTagText(xml, tagNames));
  if (valor <= 0) return null;
  let aliquota = aliquotaPadrao;
  if (base > 0) {
    const calcPadrao = round2((base * aliquotaPadrao) / 100);
    if (Math.abs(calcPadrao - valor) > 0.01) {
      aliquota = Number(((valor / base) * 100).toFixed(4));
    }
  }
  let codigoFinal = codigo;
  if (codigo === 14 && aliquota > 0 && aliquota <= 1.0001) codigoFinal = 49;
  return {
    impostoCodigo: codigoFinal,
    impostoNome: nome,
    valor: round2(valor),
    aliquota,
    baseCalculo: round2(base),
    origem: "xml_prefsp",
    evidencia: `Tag ${tagNames[0]}`,
  };
}

function parsePrefSp(xmlRaw) {
  const xml = String(xmlRaw || "");
  const doc = createCanonicalDoc();
  doc.tipo = "NFSE";
  doc.formatoOrigem = "prefsp";
  doc._rawText = xml;
  doc._auditoria.parser = "prefSp";

  doc.numeroDocumento =
    firstNonEmpty(
      extractTagText(xml, ["NumeroNFe"]),
      extractTagText(xml, ["Numero"])
    ) || "";

  doc.dataEmissao = parseDateToISODate(
    firstNonEmpty(
      extractTagText(xml, ["DataEmissaoNFe"]),
      extractTagText(xml, ["DataFatoGeradorNFe"]),
      extractTagText(xml, ["DataEmissaoRPS"]),
      extractTagText(xml, ["DataEmissao"])
    )
  );

  // Prestador
  doc.prestadorCnpj = onlyDigits(
    firstNonEmpty(
      (() => {
        // <CPFCNPJPrestador><CNPJ>...</CNPJ></CPFCNPJPrestador>
        const m = /<CPFCNPJPrestador>\s*<CNPJ>([^<]+)</i.exec(xml);
        return m ? m[1] : null;
      })(),
      (() => {
        const m = /<CPFCNPJPrestador>\s*<CPF>([^<]+)</i.exec(xml);
        return m ? m[1] : null;
      })()
    )
  );
  doc.prestadorNome =
    firstNonEmpty(extractTagText(xml, ["RazaoSocialPrestador"])) || null;

  doc.tomadorCnpj = onlyDigits(
    firstNonEmpty(
      (() => {
        const m = /<CPFCNPJTomador>\s*<CNPJ>([^<]+)</i.exec(xml);
        return m ? m[1] : null;
      })(),
      (() => {
        const m = /<CPFCNPJTomador>\s*<CPF>([^<]+)</i.exec(xml);
        return m ? m[1] : null;
      })()
    )
  );
  doc.tomadorNome =
    firstNonEmpty(extractTagText(xml, ["RazaoSocialTomador"])) || null;

  // Valor bruto
  doc.valorNominal = toMoney(
    firstNonEmpty(
      extractTagText(xml, ["ValorServicos"]),
      extractTagText(xml, ["ValorTotalServicos"])
    )
  );

  const base = doc.valorNominal;

  // Retenções PrefSP (tags em MAIÚSCULAS tipicamente)
  const retencoes = [];
  const r1 = buildRetencao(xml, ["ValorPIS", "ValorPis"], 46, "PIS", 0.65, base);
  if (r1) retencoes.push(r1);
  const r2 = buildRetencao(xml, ["ValorCOFINS", "ValorCofins"], 45, "COFINS", 3.0, base);
  if (r2) retencoes.push(r2);
  const r3 = buildRetencao(xml, ["ValorCSLL", "ValorCsll"], 48, "CSLL", 1.0, base);
  if (r3) retencoes.push(r3);
  const r4 = buildRetencao(xml, ["ValorIR", "ValorIr", "ValorIRRF", "ValorIrrf"], 14, "IRRF", 1.5, base);
  if (r4) retencoes.push(r4);

  // ISS
  const issRetidoTag = extractTagText(xml, ["ISSRetido", "IssRetido"]);
  const ehIssRetido = ["1", "true", "sim", "s"].includes(
    String(issRetidoTag || "").trim().toLowerCase()
  );
  const valorIss = toMoney(extractTagText(xml, ["ValorISS", "ValorIss"]));
  const aliquotaIssRaw = toMoney(extractTagText(xml, ["AliquotaServicos", "Aliquota"]));
  const aliquotaIss = aliquotaIssRaw > 0 && aliquotaIssRaw <= 100 ? aliquotaIssRaw : 0;

  doc.issRetido = ehIssRetido;
  doc.aliquotaIss = aliquotaIss || null;

  if (ehIssRetido && valorIss > 0) {
    retencoes.push({
      impostoCodigo: 101,
      impostoNome: "ISS",
      valor: round2(valorIss),
      aliquota: aliquotaIss || (base > 0 ? Number(((valorIss / base) * 100).toFixed(4)) : 0),
      baseCalculo: round2(base),
      origem: "xml_prefsp",
      evidencia: "ValorISS/ISSRetido",
    });
  }

  retencoes.sort((a, b) => a.impostoCodigo - b.impostoCodigo);
  doc.retencoes = retencoes;
  doc.valorRetidoTotal = round2(retencoes.reduce((a, r) => a + r.valor, 0));

  // Valor líquido
  const valorLiquidoTag = toMoney(
    firstNonEmpty(extractTagText(xml, ["ValorLiquidoNFSe", "ValorLiquido"]))
  );
  if (valorLiquidoTag > 0) {
    doc.valorLiquido = valorLiquidoTag;
  } else if (doc.valorNominal > 0) {
    doc.valorLiquido = round2(doc.valorNominal - doc.valorRetidoTotal);
  }

  doc.historico =
    firstNonEmpty(extractTagText(xml, ["Discriminacao", "DiscriminacaoServicos"])) || null;

  return doc;
}

module.exports = { isPrefSp, parsePrefSp };

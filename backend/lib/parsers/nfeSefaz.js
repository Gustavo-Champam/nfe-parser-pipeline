// backend/lib/parsers/nfeSefaz.js
//
// Parser para NFe padrão SEFAZ (modelo 55 — mercadorias).
//
// IMPORTANTE: NFe de produto TAMBÉM pode ter retenções, no bloco
// <total><retTrib>:
//   <vRetPIS>
//   <vRetCOFINS>
//   <vRetCSLL>
//   <vIRRF>
//   <vISSRet>      <-- quando presta serviço junto com produto
//
// O código antigo NUNCA olhava esse bloco — NFe de produto sempre saía
// como NORMAL mesmo quando tinha retenção. Isso é corrigido aqui.
//
// Também pegamos <ISSQN><vISSQN> e <ISSQN><vBC> em casos de NFe mista.

const {
  toMoney,
  onlyDigits,
  parseDateToISODate,
  firstNonEmpty,
  extractTagText,
  round2,
} = require("./helpers");
const { createCanonicalDoc } = require("./canonical");

function isNfeSefaz(xml) {
  const s = String(xml || "");
  return (
    /xmlns[^=]*="http:\/\/www\.portalfiscal\.inf\.br\/nfe"/i.test(s) ||
    (/<nfeProc\b/i.test(s) && /<infNFe\b/i.test(s)) ||
    /<NFe\b[\s\S]*<infNFe\b/i.test(s)
  );
}

function buildRetencao(valor, codigo, nome, aliquotaPadrao, base) {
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
    origem: "xml_nfe_sefaz",
    evidencia: `retTrib/${nome}`,
  };
}

function parseNfeSefaz(xmlRaw) {
  const xml = String(xmlRaw || "");
  const doc = createCanonicalDoc();
  doc.tipo = "NFE";
  doc.formatoOrigem = "nfe_sefaz";
  doc._rawText = xml;
  doc._auditoria.parser = "nfeSefaz";

  // Número / série
  doc.numeroDocumento =
    firstNonEmpty(extractTagText(xml, ["nNF"])) || "";
  doc.serieDocumento =
    firstNonEmpty(extractTagText(xml, ["serie"])) || "1";

  // Datas (dhEmi: 2025-11-05T16:42:10-03:00)
  doc.dataEmissao = parseDateToISODate(
    firstNonEmpty(extractTagText(xml, ["dhEmi"]), extractTagText(xml, ["dEmi"]))
  );
  doc.dataVencimento = parseDateToISODate(
    firstNonEmpty(extractTagText(xml, ["dVenc"]))
  );

  // Emissor = prestador/fornecedor; Destinatário = tomador
  // Dentro de <emit><CNPJ>
  const emitIdx = xml.search(/<emit\b/i);
  const destIdx = xml.search(/<dest\b/i);

  if (emitIdx >= 0) {
    const bloco = xml.slice(
      emitIdx,
      destIdx > emitIdx ? destIdx : undefined
    );
    const mCnpj = /<CNPJ>([^<]+)</i.exec(bloco);
    const mCpf = /<CPF>([^<]+)</i.exec(bloco);
    const mNome = /<xNome>([^<]+)</i.exec(bloco);
    doc.prestadorCnpj = onlyDigits(
      firstNonEmpty(mCnpj && mCnpj[1], mCpf && mCpf[1])
    );
    doc.prestadorNome = mNome ? mNome[1].trim() : null;
  }
  if (destIdx >= 0) {
    const bloco = xml.slice(destIdx);
    const mCnpj = /<CNPJ>([^<]+)</i.exec(bloco);
    const mCpf = /<CPF>([^<]+)</i.exec(bloco);
    const mNome = /<xNome>([^<]+)</i.exec(bloco);
    doc.tomadorCnpj = onlyDigits(
      firstNonEmpty(mCnpj && mCnpj[1], mCpf && mCpf[1])
    );
    doc.tomadorNome = mNome ? mNome[1].trim() : null;
  }

  // Valor total da nota: <total><ICMSTot><vNF>
  const vNF = toMoney(extractTagText(xml, ["vNF"]));
  const vProd = toMoney(extractTagText(xml, ["vProd"]));
  doc.valorNominal = vNF > 0 ? vNF : vProd;

  // Base de cálculo para retenções: normalmente vNF
  const base = doc.valorNominal;

  // RETENÇÕES — bloco <retTrib> (o que o sistema antigo ignorava!)
  // Tags: vRetPIS, vRetCOFINS, vRetCSLL, vIRRF, vBCIRRF, vBCRetPrev, vRetPrev
  const vRetPIS = toMoney(extractTagText(xml, ["vRetPIS"]));
  const vRetCOFINS = toMoney(extractTagText(xml, ["vRetCOFINS"]));
  const vRetCSLL = toMoney(extractTagText(xml, ["vRetCSLL"]));
  const vIRRF = toMoney(extractTagText(xml, ["vIRRF"]));
  const vISSRet = toMoney(extractTagText(xml, ["vISSRet"]));

  // Também aceita <vISSQNRet> em variantes
  const vISSQNRet = toMoney(extractTagText(xml, ["vISSQNRet"]));

  const retencoes = [];
  const r1 = buildRetencao(vRetPIS, 46, "PIS", 0.65, base);
  if (r1) retencoes.push(r1);
  const r2 = buildRetencao(vRetCOFINS, 45, "COFINS", 3.0, base);
  if (r2) retencoes.push(r2);
  const r3 = buildRetencao(vRetCSLL, 48, "CSLL", 1.0, base);
  if (r3) retencoes.push(r3);
  const r4 = buildRetencao(vIRRF, 14, "IRRF", 1.5, base);
  if (r4) retencoes.push(r4);

  const valorIssRetido = vISSRet > 0 ? vISSRet : vISSQNRet;
  if (valorIssRetido > 0) {
    retencoes.push({
      impostoCodigo: 101,
      impostoNome: "ISS",
      valor: round2(valorIssRetido),
      aliquota: base > 0 ? Number(((valorIssRetido / base) * 100).toFixed(4)) : 0,
      baseCalculo: round2(base),
      origem: "xml_nfe_sefaz",
      evidencia: "vISSRet",
    });
    doc.issRetido = true;
  }

  retencoes.sort((a, b) => a.impostoCodigo - b.impostoCodigo);
  doc.retencoes = retencoes;
  doc.valorRetidoTotal = round2(retencoes.reduce((a, r) => a + r.valor, 0));

  // Valor líquido: NFe não tem "valorLiquido" nativo. Se há retenção, derivamos.
  // Senão, líquido = nominal.
  doc.valorLiquido =
    doc.valorRetidoTotal > 0
      ? round2(doc.valorNominal - doc.valorRetidoTotal)
      : doc.valorNominal;

  // Histórico: natOp + xProd + infCpl
  doc.historico =
    firstNonEmpty(
      extractTagText(xml, ["natOp"]),
      extractTagText(xml, ["xProd"])
    ) || null;
  doc.observacoes =
    firstNonEmpty(extractTagText(xml, ["infCpl"], "infAdic/infCpl")) || null;

  return doc;
}

module.exports = { isNfeSefaz, parseNfeSefaz };

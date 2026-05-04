// backend/lib/parsers/pinhais.js
//
// Parser para NFSe municipais no formato "Pinhais-like":
//   <nfse>
//     <nf><numero_nfse>...</nf>
//     <prestador><cpfcnpj>...</prestador>
//     <tomador><cpfcnpj>...</tomador>
//     <itens><lista><descritivo>...</lista></itens>
//
// Raro ter retenções explícitas nesse formato; quando há, costumam estar
// em atributos do <nf> ou em <itens><lista> (valores individualizados).
// A estratégia é: se o XML tiver tags de valor de imposto, extrai; senão,
// deixa lista vazia e a camada de consolidação cai na matemática.

const {
  toMoney,
  onlyDigits,
  parseDateToISODate,
  firstNonEmpty,
  extractTagText,
  round2,
} = require("./helpers");
const { createCanonicalDoc } = require("./canonical");

function isPinhais(xml) {
  const s = String(xml || "");
  // Heurística: nfse minúsculo + <nf><numero_nfse> + <prestador><cpfcnpj>
  return (
    /<nfse\b/.test(s) &&
    /<nf\b/.test(s) &&
    /<numero_nfse\b/i.test(s) &&
    /<prestador\b/i.test(s) &&
    /<cpfcnpj\b/i.test(s)
  );
}

function parsePinhais(xmlRaw) {
  const xml = String(xmlRaw || "");
  const doc = createCanonicalDoc();
  doc.tipo = "NFSE";
  doc.formatoOrigem = "pinhais";
  doc._rawText = xml;
  doc._auditoria.parser = "pinhais";

  doc.numeroDocumento =
    firstNonEmpty(extractTagText(xml, ["numero_nfse"])) || "";
  doc.dataEmissao = parseDateToISODate(
    firstNonEmpty(
      extractTagText(xml, ["data_nfse"]),
      extractTagText(xml, ["data_fato"]),
      extractTagText(xml, ["data_emissao"])
    )
  );

  // Prestador: bloco <prestador>
  const prestadorBlocoMatch = /<prestador\b[^>]*>([\s\S]*?)<\/prestador>/i.exec(xml);
  if (prestadorBlocoMatch) {
    const bloco = prestadorBlocoMatch[1];
    const mCnpj = /<cpfcnpj>([^<]+)</i.exec(bloco);
    const mNome = /<(razao|nome|nome_razao_social)>([^<]+)</i.exec(bloco);
    doc.prestadorCnpj = onlyDigits(mCnpj ? mCnpj[1] : "");
    doc.prestadorNome = mNome ? mNome[2].trim() : null;
  }

  const tomadorBlocoMatch = /<tomador\b[^>]*>([\s\S]*?)<\/tomador>/i.exec(xml);
  if (tomadorBlocoMatch) {
    const bloco = tomadorBlocoMatch[1];
    const mCnpj = /<cpfcnpj>([^<]+)</i.exec(bloco);
    const mNome = /<(razao|nome|nome_razao_social)>([^<]+)</i.exec(bloco);
    doc.tomadorCnpj = onlyDigits(mCnpj ? mCnpj[1] : "");
    doc.tomadorNome = mNome ? mNome[2].trim() : null;
  }

  doc.valorNominal = toMoney(
    firstNonEmpty(
      extractTagText(xml, ["valor_total"]),
      extractTagText(xml, ["valor_total_nota"]),
      extractTagText(xml, ["valor_servicos"])
    )
  );

  // Raramente há retenções estruturadas em Pinhais-like.
  // Tentativa best-effort: procura tags comuns em lowercase.
  const retencoes = [];
  const base = doc.valorNominal;

  const probes = [
    { tags: ["valor_pis"], codigo: 46, nome: "PIS", padrao: 0.65 },
    { tags: ["valor_cofins"], codigo: 45, nome: "COFINS", padrao: 3.0 },
    { tags: ["valor_csll"], codigo: 48, nome: "CSLL", padrao: 1.0 },
    { tags: ["valor_ir", "valor_irrf"], codigo: 14, nome: "IRRF", padrao: 1.5 },
  ];
  for (const p of probes) {
    const v = toMoney(extractTagText(xml, p.tags));
    if (v > 0) {
      let aliq = p.padrao;
      if (base > 0) {
        const calc = round2((base * p.padrao) / 100);
        if (Math.abs(calc - v) > 0.01) aliq = Number(((v / base) * 100).toFixed(4));
      }
      let codigo = p.codigo;
      if (codigo === 14 && aliq <= 1.0001) codigo = 49;
      retencoes.push({
        impostoCodigo: codigo,
        impostoNome: p.nome,
        valor: round2(v),
        aliquota: aliq,
        baseCalculo: round2(base),
        origem: "xml_pinhais",
        evidencia: `Tag ${p.tags[0]}`,
      });
    }
  }

  const issRetidoTag = extractTagText(xml, ["iss_retido", "issretido"]);
  const ehRetido = ["1", "true", "sim", "s"].includes(
    String(issRetidoTag || "").trim().toLowerCase()
  );
  const valorIss = toMoney(extractTagText(xml, ["valor_iss"]));
  doc.issRetido = ehRetido;
  if (ehRetido && valorIss > 0) {
    retencoes.push({
      impostoCodigo: 101,
      impostoNome: "ISS",
      valor: round2(valorIss),
      aliquota: base > 0 ? Number(((valorIss / base) * 100).toFixed(4)) : 0,
      baseCalculo: round2(base),
      origem: "xml_pinhais",
      evidencia: "valor_iss/iss_retido",
    });
  }

  retencoes.sort((a, b) => a.impostoCodigo - b.impostoCodigo);
  doc.retencoes = retencoes;
  doc.valorRetidoTotal = round2(retencoes.reduce((a, r) => a + r.valor, 0));

  doc.valorLiquido =
    doc.valorRetidoTotal > 0
      ? round2(doc.valorNominal - doc.valorRetidoTotal)
      : doc.valorNominal;

  // Histórico
  const descritivo =
    extractTagText(xml, ["descritivo", "descricao", "discriminacao"]) || "";
  doc.historico = descritivo || null;

  return doc;
}

module.exports = { isPinhais, parsePinhais };

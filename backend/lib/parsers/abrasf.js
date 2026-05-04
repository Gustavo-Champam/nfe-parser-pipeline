// backend/lib/parsers/abrasf.js
//
// Parser para NFSe no padrão ABRASF (v1.00 e v2.04).
// Usado por várias prefeituras: BH, DF, Florianópolis, etc.
//
// IMPORTANTE: tags de retenção (ValorIr, ValorPis, ValorCofins, ValorCsll,
// ValorIss, ValorIssRetido) podem aparecer em DUAS estruturas diferentes:
//
// ABRASF 1.00 (visto em BH):
//   <InfNfse>
//     <Servico>
//       <Valores>
//         <ValorPis>591.67</ValorPis>
//         ...
//
// ABRASF 2.04 (visto em DF):
//   <InfNfse>
//     <ValoresNfse>
//       <ValorIss>2.09</ValorIss>  <!-- pode só ter ISS aqui -->
//     </ValoresNfse>
//     <DeclaracaoPrestacaoServico>
//       <InfDeclaracaoPrestacaoServico>
//         <Servico>
//           <Valores>
//             <ValorIr>0.00</ValorIr>  <!-- zerados aqui -->
//             ...
//
// Regra do parser: soma tags prioritariamente do bloco Servico/Valores (mais
// detalhado), depois completa com ValoresNfse (menos detalhado).

const {
  toMoney,
  onlyDigits,
  parseDateToISODate,
  firstNonEmpty,
  extractTagText,
  extractAllTagTexts,
  normalizeAliquotaToPercent,
  round2,
} = require("./helpers");
const { createCanonicalDoc } = require("./canonical");

/**
 * Mapa de tag → código ExternalErp.
 * Quando ValorIr > 0 com alíquota <= 1.0, o código é 49 (IRRF-Compra);
 * caso contrário (>= 1.5%), é 14 (IRRF-Serviço).
 */
const RETENCOES_MAP = [
  { tag: ["ValorPis", "ValorPIS"], codigo: 46, nome: "PIS", aliquotaPadrao: 0.65 },
  { tag: ["ValorCofins", "ValorCOFINS"], codigo: 45, nome: "COFINS", aliquotaPadrao: 3.0 },
  { tag: ["ValorCsll", "ValorCSLL"], codigo: 48, nome: "CSLL", aliquotaPadrao: 1.0 },
  {
    tag: ["ValorIr", "ValorIR", "ValorIrrf", "ValorIRRF"],
    codigo: 14,
    nome: "IRRF",
    aliquotaPadrao: 1.5,
  },
  {
    // INSS: código ExternalErp varia por cliente. Default 47 (convencional);
    // configurável via ERP_CODIGO_INSS.
    tag: ["ValorInss", "ValorINSS"],
    get codigo() { return Number(process.env.ERP_CODIGO_INSS || 47); },
    nome: "INSS",
    aliquotaPadrao: 11.0,
  },
];

/**
 * Extrai retenções do XML ABRASF.
 *
 * Estratégia: procura cada tag em várias posições possíveis (raiz, InfNfse,
 * Servico/Valores, ValoresNfse). Usa o MAIOR valor encontrado para cada tag
 * (os zeros não "sobrepõem" o valor real, e vice-versa).
 */
function extractRetencoesAbrasf(xml, baseCalculo) {
  const retencoes = [];

  for (const def of RETENCOES_MAP) {
    const { tag, nome, aliquotaPadrao } = def;
    const codigo = def.codigo; // getter-safe
    const ocorrencias = extractAllTagTexts(xml, tag).map(toMoney);
    const valor = ocorrencias.length > 0 ? Math.max(...ocorrencias) : 0;
    if (valor <= 0) continue;

    // Alíquota calculada (se base > 0) ou padrão do imposto
    let aliquota = aliquotaPadrao;
    if (baseCalculo > 0) {
      const calcPadrao = round2((baseCalculo * aliquotaPadrao) / 100);
      if (Math.abs(calcPadrao - valor) <= 0.01) {
        aliquota = aliquotaPadrao; // bateu certinho com padrão -> usa padrão "bonito"
      } else {
        aliquota = Number(((valor / baseCalculo) * 100).toFixed(4));
      }
    }

    // IRRF-Compra é código 49 (alíquota 1%), IRRF-Serviço é 14 (alíquota 1.5%)
    let codigoFinal = codigo;
    if (codigo === 14 && aliquota > 0 && aliquota <= 1.0001) {
      codigoFinal = 49;
    }

    retencoes.push({
      impostoCodigo: codigoFinal,
      impostoNome: nome,
      valor: round2(valor),
      aliquota,
      baseCalculo: round2(baseCalculo),
      origem: "xml_abrasf",
      evidencia: `Tag ${tag[0]}`,
    });
  }

  return retencoes;
}

/**
 * Extrai o ISS retido (se `IssRetido` = 1/true/sim).
 * A tag de valor pode ser `ValorIss` (ABRASF 2.04) ou `ValorIssRetido`
 * (algumas prefeituras).
 */
function extractIssRetidoAbrasf(xml, baseCalculo) {
  // Indicador de retenção
  const issRetidoRaw = extractTagText(xml, ["IssRetido", "ISSRetido", "issRetido"]);
  const ehRetido = ["1", "true", "sim", "s", "retido"].includes(
    String(issRetidoRaw || "").trim().toLowerCase()
  );

  // Valor retido (prioriza ValorIssRetido se houver, depois ValorIss)
  const valorIssRetido = toMoney(
    extractTagText(xml, ["ValorIssRetido", "ValorISSRetido"])
  );
  const valorIss = toMoney(extractTagText(xml, ["ValorIss", "ValorISS"]));
  const valorFinal = valorIssRetido > 0 ? valorIssRetido : valorIss;

  if (!ehRetido && valorIssRetido <= 0) {
    // Nenhum indicador e sem ValorIssRetido específico -> ISS não é retido
    return { issRetido: false, aliquotaIss: null, retencao: null };
  }

  const aliquotaRaw = firstNonEmpty(
    extractTagText(xml, ["Aliquota", "AliquotaServico", "AliquotaServicos", "AliquotaIss"])
  );
  const aliquotaIss = normalizeAliquotaToPercent(aliquotaRaw);

  if (valorFinal <= 0) {
    return { issRetido: ehRetido, aliquotaIss: aliquotaIss || null, retencao: null };
  }

  return {
    issRetido: true,
    aliquotaIss: aliquotaIss || null,
    retencao: {
      impostoCodigo: 101,
      impostoNome: "ISS",
      valor: round2(valorFinal),
      aliquota: aliquotaIss || (baseCalculo > 0 ? Number(((valorFinal / baseCalculo) * 100).toFixed(4)) : 0),
      baseCalculo: round2(baseCalculo),
      origem: "xml_abrasf",
      evidencia: "ValorIssRetido/IssRetido",
    },
  };
}

/**
 * Detecta versão do ABRASF pelo namespace ou pela estrutura.
 */
function detectAbrasfVersion(xml) {
  const ns = /xmlns[^=]*="[^"]*abrasf[^"]*"/i.exec(xml);
  const versao = /versao="([\d.]+)"/i.exec(xml);
  if (versao && versao[1]) return `abrasf_${versao[1].replace(".", "_")}`;
  if (ns) return "abrasf_unknown";
  return "abrasf_unknown";
}

/**
 * Indica se um XML é ABRASF com base em marcadores estruturais.
 * É usado pelo dispatcher.
 */
function isAbrasf(xml) {
  const s = String(xml || "");
  return (
    /xmlns[^=]*="[^"]*abrasf[^"]*"/i.test(s) ||
    (/<Nfse\b/.test(s) && /<InfNfse\b/.test(s)) ||
    (/<CompNfse\b/.test(s) && /<InfNfse\b/.test(s))
  );
}

/**
 * Parser principal ABRASF.
 */
function parseAbrasf(xmlRaw) {
  const xml = String(xmlRaw || "");
  const doc = createCanonicalDoc();

  doc.tipo = "NFSE";
  doc.formatoOrigem = detectAbrasfVersion(xml);
  doc._rawText = xml;
  doc._auditoria.parser = "abrasf";

  // Número / série
  doc.numeroDocumento =
    firstNonEmpty(
      extractTagText(xml, ["Numero"]),
      extractTagText(xml, ["NumeroNfse"])
    ) || "";
  doc.serieDocumento =
    firstNonEmpty(extractTagText(xml, ["Serie"])) || "1";

  // Datas
  doc.dataEmissao = parseDateToISODate(
    firstNonEmpty(
      extractTagText(xml, ["DataEmissao"]),
      extractTagText(xml, ["DataEmissaoNfse"]),
      extractTagText(xml, ["Competencia"]),
      extractTagText(xml, ["DataEmissaoRps"])
    )
  );

  // Prestador (emissor da nota = fornecedor pro ExternalErp)
  // Prestador pode estar em: <Prestador><CpfCnpj><Cnpj>, <PrestadorServico><IdentificacaoPrestador><Cnpj>
  const prestadorCnpjs = [
    // ABRASF 1.00 BH: PrestadorServico/IdentificacaoPrestador/Cnpj
    // ABRASF 2.04 DF: Prestador/CpfCnpj/Cnpj (dentro de Declaração)
    ...extractAllTagTexts(xml, ["Cnpj", "CNPJ"]),
  ];
  // Heurística: o primeiro CNPJ que aparece DEPOIS da tag "Prestador"
  const prestadorIdx = xml.search(/<(PrestadorServico|Prestador)\b/i);
  const tomadorIdx = xml.search(/<(TomadorServico|Tomador)\b/i);

  let prestadorCnpj = "";
  let tomadorCnpj = "";

  if (prestadorIdx >= 0) {
    // Pega o primeiro CNPJ dentro do bloco do prestador
    // Limitamos ao próximo bloco (tomador) se existir
    const bloco = xml.slice(
      prestadorIdx,
      tomadorIdx > prestadorIdx ? tomadorIdx : undefined
    );
    const m = /<(?:Cnpj|CNPJ)>([^<]+)</i.exec(bloco);
    if (m) prestadorCnpj = onlyDigits(m[1]);
  }
  if (tomadorIdx >= 0) {
    const bloco = xml.slice(tomadorIdx);
    const m = /<(?:Cnpj|CNPJ)>([^<]+)</i.exec(bloco);
    if (m) tomadorCnpj = onlyDigits(m[1]);
  }

  // Fallback: primeiro CNPJ do XML é o prestador (comum em NFSe)
  if (!prestadorCnpj && prestadorCnpjs.length > 0) {
    prestadorCnpj = onlyDigits(prestadorCnpjs[0]);
  }

  doc.prestadorCnpj = prestadorCnpj;
  doc.tomadorCnpj = tomadorCnpj;

  doc.prestadorNome =
    firstNonEmpty(
      // Razão social do prestador (dentro do bloco PrestadorServico)
      // Pegamos TODAS e escolhemos a primeira após "Prestador"
      (() => {
        if (prestadorIdx < 0) return null;
        const bloco = xml.slice(
          prestadorIdx,
          tomadorIdx > prestadorIdx ? tomadorIdx : undefined
        );
        const m = /<RazaoSocial>([^<]+)</i.exec(bloco);
        return m ? m[1].trim() : null;
      })(),
      extractTagText(xml, ["RazaoSocial"])
    ) || null;

  doc.tomadorNome =
    firstNonEmpty(
      (() => {
        if (tomadorIdx < 0) return null;
        const bloco = xml.slice(tomadorIdx);
        const m = /<RazaoSocial>([^<]+)</i.exec(bloco);
        return m ? m[1].trim() : null;
      })()
    ) || null;

  // Valor nominal (bruto dos serviços)
  // Busca em várias posições possíveis, pega o maior que for > 0 (evita pegar zero antes do real)
  const valoresServicos = [
    ...extractAllTagTexts(xml, ["ValorServicos"]),
  ].map(toMoney).filter((v) => v > 0);
  doc.valorNominal = valoresServicos.length > 0 ? Math.max(...valoresServicos) : 0;

  // Base de cálculo (às vezes difere do valorServicos devido a deduções)
  const baseCalculoTag = toMoney(extractTagText(xml, ["BaseCalculo"]));
  const baseCalculo = baseCalculoTag > 0 ? baseCalculoTag : doc.valorNominal;

  // Retenções federais (PIS/COFINS/CSLL/IRRF)
  const retencoesFederais = extractRetencoesAbrasf(xml, baseCalculo);

  // ISS retido
  const iss = extractIssRetidoAbrasf(xml, baseCalculo);
  doc.issRetido = iss.issRetido;
  doc.aliquotaIss = iss.aliquotaIss;

  doc.retencoes = [...retencoesFederais];
  if (iss.retencao) doc.retencoes.push(iss.retencao);
  doc.retencoes.sort((a, b) => a.impostoCodigo - b.impostoCodigo);

  // Valor retido total (soma)
  doc.valorRetidoTotal = round2(
    doc.retencoes.reduce((acc, r) => acc + r.valor, 0)
  );

  // Valor líquido: preferir tag explícita; senão deriva
  const valorLiquidoTag = toMoney(
    firstNonEmpty(
      extractTagText(xml, ["ValorLiquidoNfse"]),
      extractTagText(xml, ["ValorLiquido"])
    )
  );
  if (valorLiquidoTag > 0) {
    doc.valorLiquido = valorLiquidoTag;
  } else if (doc.valorNominal > 0) {
    doc.valorLiquido = round2(doc.valorNominal - doc.valorRetidoTotal);
  }

  // Discriminação / histórico / observações
  doc.historico =
    firstNonEmpty(
      extractTagText(xml, ["Discriminacao", "DiscriminacaoServico", "DiscriminacaoServicos"])
    ) || null;
  doc.observacoes =
    firstNonEmpty(extractTagText(xml, ["OutrasInformacoes"])) || null;

  // v13: Código do serviço (LC 116 ou código municipal). Prioridade:
  //   1. ItemListaServico  — código LC 116 (ex: "01.05") — ABRASF padrão, maior cobertura
  //   2. CodigoServico     — código municipal (ex: "2684") — algumas prefeituras próprias
  //   3. CodigoTributacaoMunicipio — fallback municipal
  doc.codigoServico =
    firstNonEmpty(
      extractTagText(xml, ["ItemListaServico"]) ||
      extractTagText(xml, ["CodigoServico"]) ||
      extractTagText(xml, ["CodigoTributacaoMunicipio"])
    ) || null;

  return doc;
}

module.exports = {
  isAbrasf,
  parseAbrasf,
};

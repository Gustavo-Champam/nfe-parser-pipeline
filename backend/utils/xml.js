// backend/utils/xml.js

const {
  toMoney,
  structuredRetencoesFromNFSe,
  extractRetencoesFromText,
  summarizeRetencoes,
  classificarDocumentoFiscal,
} = require("./retencoes");

function onlyDigits(v) {
  return String(v || "").replace(/\D+/g, "");
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function normalizeSpaces(str) {
  return decodeXmlEntities(str).replace(/\r/g, "\n").replace(/[ \t]+/g, " ").trim();
}

function toNumberBR(v) {
  if (v === undefined || v === null || v === "") return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;

  let s = String(v).trim();
  if (!s) return 0;

  s = s.replace(/\s/g, "").replace(/R\$/gi, "");

  const hasDot = s.includes(".");
  const hasComma = s.includes(",");

  if (hasDot && hasComma) {
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (hasComma) {
    s = s.replace(",", ".");
  }

  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function firstNonEmpty(...vals) {
  return vals.find((v) => v !== undefined && v !== null && String(v).trim() !== "");
}

function extractTagText(xml, tagNames) {
  const tags = Array.isArray(tagNames) ? tagNames : [tagNames];

  for (const tag of tags) {
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
    const m = String(xml || "").match(re);
    if (m && m[1] !== undefined) {
      const val = normalizeSpaces(m[1]);
      if (val !== "") return val;
    }
  }

  return "";
}

function extractAllTagTexts(xml, tagNames) {
  const tags = Array.isArray(tagNames) ? tagNames : [tagNames];
  const out = [];

  for (const tag of tags) {
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "gi");
    let m;
    while ((m = re.exec(String(xml || ""))) !== null) {
      const val = normalizeSpaces(m[1]);
      if (val !== "") out.push(val);
    }
  }

  return out;
}

function extractDateText(xml, tagNames) {
  const raw = extractTagText(xml, tagNames);
  if (!raw) return "";

  const s = raw.trim();

  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);

  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;

  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  return "";
}

function inferTipoDocumento(xml) {
  const raw = String(xml || "").toLowerCase();

  if (
    raw.includes("<infnfse") ||
    raw.includes("<compnfse") ||
    raw.includes("<nfse") ||
    raw.includes("nota fiscal de serviço")
  ) {
    return "NFSE";
  }

  if (raw.includes("<nfe") || raw.includes("<infnfe")) {
    return "NFE";
  }

  return "XML";
}

function extractPrestadorDocumento(xml) {
  return onlyDigits(
    firstNonEmpty(
      extractTagText(xml, [
        "Cnpj",
        "CNPJ",
        "CpfCnpj",
        "CNPJCPF",
      ]),
      extractTagText(xml, [
        "CnpjPrestador",
        "PrestadorCnpj",
        "CpfCnpjPrestador",
        "DocumentoPrestador",
      ])
    )
  );
}

function extractTomadorDocumento(xml) {
  return onlyDigits(
    firstNonEmpty(
      extractTagText(xml, [
        "CnpjTomador",
        "CpfCnpjTomador",
        "DocumentoTomador",
        "CpfCnpj",
      ]),
      extractTagText(xml, ["CNPJTomador", "CPFCNPJTomador"])
    )
  );
}

function extractNumeroDocumento(xml) {
  return firstNonEmpty(
    extractTagText(xml, [
      "Numero",
      "NumeroNfse",
      "NumeroNota",
      "nNF",
      "numeroNF",
      "NumNota",
    ]),
    extractTagText(xml, ["NumeroDocumento", "NumDoc"])
  );
}

function extractSerieDocumento(xml) {
  return firstNonEmpty(
    extractTagText(xml, ["Serie", "serie", "SerieDocumento"]),
    "1"
  );
}

function extractValorNominal(xml) {
  return toMoney(
    firstNonEmpty(
      extractTagText(xml, [
        "ValorServicos",
        "ValorServico",
        "ValorNfse",
        "ValorNota",
        "vNF",
        "ValorTotal",
      ]),
      extractTagText(xml, ["Valor", "ValorNominal"])
    )
  );
}

function extractValorLiquido(xml, valorNominal, valorRetido) {
  const informado = toMoney(
    firstNonEmpty(
      extractTagText(xml, [
        "ValorLiquidoNfse",
        "ValorLiquido",
        "ValorLiq",
        "ValorAPagar",
      ])
    )
  );

  if (informado > 0) return informado;
  if (valorNominal > 0 && valorRetido > 0) return toMoney(valorNominal - valorRetido);
  return valorNominal;
}

function extractAliquotaServico(xml) {
  return toMoney(
    firstNonEmpty(
      extractTagText(xml, ["Aliquota", "AliquotaServico", "AliquotaServicos", "AliquotaIss"]),
      0
    )
  );
}

function extractIssRetido(xml) {
  const raw = firstNonEmpty(
    extractTagText(xml, ["IssRetido", "ISSRetido", "issRetido"]),
    ""
  )
    .trim()
    .toLowerCase();

  if (["1", "true", "sim", "s", "retido"].includes(raw)) return "1";
  return "0";
}

function extractDiscriminacao(xml) {
  return firstNonEmpty(
    extractTagText(xml, [
      "Discriminacao",
      "DiscriminacaoServico",
      "DiscriminacaoServicos",
      "Descricao",
      "xProd",
      "detalhes",
    ]),
    ""
  );
}

function extractVencimento(xml) {
  return firstNonEmpty(
    extractDateText(xml, ["DataVencimento", "Vencimento", "DataVencto"]),
    ""
  );
}

function extractDataEmissao(xml) {
  return firstNonEmpty(
    extractDateText(xml, [
      "DataEmissao",
      "DataEmissaoNfse",
      "DhEmi",
      "dEmi",
      "Competencia",
      "DataGeracao",
    ]),
    ""
  );
}

function extractLinhaDigitavel(xml) {
  return firstNonEmpty(
    extractTagText(xml, ["LinhaDigitavel", "linhaDigitavel"]),
    ""
  );
}

function extractCodigoBarras(xml) {
  return firstNonEmpty(
    extractTagText(xml, ["CodigoBarras", "codigoBarras", "CodBarra"]),
    ""
  );
}

function extractRazaoPrestador(xml) {
  return firstNonEmpty(
    extractTagText(xml, [
      "RazaoSocialPrestador",
      "RazaoSocial",
      "xNome",
      "NomePrestador",
    ]),
    ""
  );
}

function extractNatureText(xml) {
  return normalizeSpaces(String(xml || "").replace(/<[^>]+>/g, " "));
}

function buildValoresNFSe(xml) {
  return {
    ValorIr: toMoney(extractTagText(xml, ["ValorIr", "ValorIR", "ValorIRRF", "ValorIrrf"])),
    ValorPis: toMoney(extractTagText(xml, ["ValorPis", "ValorPIS"])),
    ValorCofins: toMoney(extractTagText(xml, ["ValorCofins", "ValorCOFINS"])),
    ValorCsll: toMoney(extractTagText(xml, ["ValorCsll", "ValorCSLL"])),
    ValorInss: toMoney(extractTagText(xml, ["ValorInss", "ValorINSS"])),
    ValorIss: toMoney(extractTagText(xml, ["ValorIss", "ValorISS"])),
    Aliquota: toMoney(
      firstNonEmpty(
        extractTagText(xml, ["Aliquota", "AliquotaServico", "AliquotaServicos", "AliquotaIss"]),
        0
      )
    ),
  };
}

async function parseXmlToDoc(xmlRaw) {
  const xml = decodeXmlEntities(String(xmlRaw || ""));
  const tipo = inferTipoDocumento(xml);

  const numeroDocumento = extractNumeroDocumento(xml);
  const serieDocumento = extractSerieDocumento(xml);
  const dataEmissao = extractDataEmissao(xml);
  const dataVencimento = extractVencimento(xml);
  const linhaDigitavel = extractLinhaDigitavel(xml);
  const codigoBarras = extractCodigoBarras(xml);

  const cnpjPrestador = extractPrestadorDocumento(xml);
  const cnpjTomador = extractTomadorDocumento(xml);

  const valorNominal = extractValorNominal(xml);
  const issRetido = extractIssRetido(xml);
  const valoresNFSe = buildValoresNFSe(xml);
  const discriminacao = extractDiscriminacao(xml);
  const rawText = extractNatureText(xml);

  let retencoesDetalhes = structuredRetencoesFromNFSe({
    valores: valoresNFSe,
    issRetido,
    valorNominal,
    coletorCpfCnpj: "",
  });

  if (!retencoesDetalhes.length && discriminacao) {
    retencoesDetalhes = extractRetencoesFromText(discriminacao, {
      valorNominal,
      valorLiquido: 0,
      coletorCpfCnpj: "",
    });
  }

  if (!retencoesDetalhes.length && rawText) {
    retencoesDetalhes = extractRetencoesFromText(rawText, {
      valorNominal,
      valorLiquido: 0,
      coletorCpfCnpj: "",
    });
  }

  const resumoRet = summarizeRetencoes(retencoesDetalhes);
  const valorRetido = resumoRet.total || 0;
  const valorLiquido = extractValorLiquido(xml, valorNominal, valorRetido);

  const historicoBase =
    firstNonEmpty(
      extractTagText(xml, ["Historico"]),
      numeroDocumento
        ? `BOLETO ${extractRazaoPrestador(xml) || ""} ${numeroDocumento}`.trim()
        : ""
    ) || "DOC XML";

  const doc = {
    tipo,
    _rawText: rawText,
    numeroDocumento: numeroDocumento || "",
    serieDocumento: serieDocumento || "1",
    dataEmissao: dataEmissao || "",
    dataVencimento: dataVencimento || "",
    linhaDigitavel: linhaDigitavel || null,
    codigoBarras: codigoBarras || null,

    // no seu fluxo, o fornecedor/prestador é quem vai em PessoaCnpjCpf
    pessoaCnpjCpf: cnpjPrestador || "",
    fornecedorCnpj: cnpjPrestador || "",
    prestadorCnpj: cnpjPrestador || "",
    cnpjEmitente: cnpjPrestador || "",
    cnpjTomador: cnpjTomador || "",

    valorNominal,
    valorLiquido,
    valorRetido,

    valoresNFSe,
    issRetido,
    retencoesDetalhes,

    beneficiarioNome: extractRazaoPrestador(xml) || null,
    historico: historicoBase,
  };

  const classificacao = classificarDocumentoFiscal({
    dados: doc,
    retencoesDetalhes: doc.retencoesDetalhes,
    preferencia: doc.tipoLancamento || "auto",
  });

  doc.classificacaoFiscal = classificacao.classificacao;
  doc.motivoClassificacaoFiscal = classificacao.motivo;

  if (!doc.tipoLancamento || doc.tipoLancamento === "auto") {
    doc.tipoLancamento =
      classificacao.classificacao === "RETENCAO" ? "retencao" : "normal";
  }

  return doc;
}

module.exports = {
  parseXmlToDoc,
  toNumberBR,
  onlyDigits,
};
// backend/utils/xmlNormalize.js
const { XMLParser } = require("fast-xml-parser");

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  removeNSPrefix: true,
  trimValues: true,
});

// helpers
const onlyDigits = (v) => (v || "").toString().replace(/\D+/g, "");
const first = (...vals) => vals.find(v => v !== undefined && v !== null && String(v).trim() !== "") || "";

function normalizeValor(v, defaultVal = "0.00") {
  if (v === null || v === undefined) return defaultVal;
  if (typeof v === "number") return v.toFixed(2);

  let s = String(v).trim();
  if (!s) return defaultVal;

  // Formato BR: 10.280,51 → 10280.51
  if (s.includes(",") && (s.match(/,/g) || []).length === 1) {
    s = s.replace(/\./g, "").replace(",", ".");
  }

  const num = Number(s.replace(/[^\d.-]/g, ""));
  if (!isFinite(num)) return defaultVal;
  return num.toFixed(2);
}

function normalizeDateToNFe(d) {
  if (!d) return new Date().toISOString().substring(0, 19);
  d = String(d).trim();

  // 2025-12-01T11:44:21
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(d)) return d.substring(0, 19);

  // 2025-12-01
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return `${d}T00:00:00`;

  // 01/12/2025
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(d)) {
    const [dd, mm, yyyy] = d.split("/");
    return `${yyyy}-${mm}-${dd}T00:00:00`;
  }

  return d;
}

// --------- PREFEITURA SP / PADRÃO "LIKE PREF-SP" EM OBJETO SIMPLIFICADO ---------

/**
 * Estrutura simplificada que vamos usar para gerar um nfeProc independente da origem
 * {
 *  numero, codigoVerificacao, dataEmissao,
 *  cnpjPrestador, razaoPrestador, logradouroPrest, numeroPrest, complPrest, bairroPrest,
 *  cidadePrest, ufPrest, cepPrest,
 *  cnpjTomador, razaoTomador, logradouroTom, numeroTom, complTom, bairroTom,
 *  cidadeTom, ufTom, cepTom,
 *  valorServicos, discriminacao
 * }
 */
function buildNfeFromPrefLike(info) {
  const i = info || {};

  const numero = String(i.numero || "0");
  const dataEmissao = normalizeDateToNFe(i.dataEmissao);
  const vServ = normalizeValor(i.valorServicos);

  const cnpjPrest = onlyDigits(i.cnpjPrestador);
  const cnpjTom = onlyDigits(i.cnpjTomador);

  const cepPrest = onlyDigits(i.cepPrest || "");
  const cepTom = onlyDigits(i.cepTom || "");

  const cMunPrest = onlyDigits(i.cidadePrest || "") || "3550308";
  const cMunTom = onlyDigits(i.cidadeTom || "") || "3106200";

  const ufPrest = i.ufPrest || "SP";
  const ufTom = i.ufTom || "MG";

  const razaoPrest = (i.razaoPrestador || "PRESTADOR DESCONHECIDO").toString();
  const razaoTom = (i.razaoTomador || "TOMADOR DESCONHECIDO").toString();
  const discrim = (i.discriminacao || "").toString();

  const logradouroPrest = (i.logradouroPrest || "").toString();
  const numeroPrest = (i.numeroPrest || "").toString();
  const complPrest = (i.complPrest || "").toString();
  const bairroPrest = (i.bairroPrest || "").toString();

  const logradouroTom = (i.logradouroTom || "").toString();
  const numeroTom = (i.numeroTom || "").toString();
  const complTom = (i.complTom || "").toString();
  const bairroTom = (i.bairroTom || "").toString();

  const fakeId = `NFe${cnpjPrest.substring(0, 8)}${numero.padStart(6, "0")}`;

  return `<?xml version="1.0" encoding="utf-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe>
    <infNFe Id="${fakeId}" versao="4.00">
      <ide>
        <cUF>35</cUF>
        <cNF>00000001</cNF>
        <natOp>Prestação de serviços (NFSe convertida)</natOp>
        <mod>55</mod>
        <serie>1</serie>
        <nNF>${numero}</nNF>
        <dhEmi>${dataEmissao}</dhEmi>
        <tpNF>1</tpNF>
        <idDest>1</idDest>
        <cMunFG>${cMunPrest}</cMunFG>
        <tpImp>1</tpImp>
        <tpEmis>1</tpEmis>
        <cDV>0</cDV>
        <tpAmb>1</tpAmb>
        <finNFe>1</finNFe>
        <indFinal>0</indFinal>
        <indPres>0</indPres>
        <procEmi>0</procEmi>
        <verProc>XmlBridge-NFSe</verProc>
      </ide>

      <emit>
        <CNPJ>${cnpjPrest}</CNPJ>
        <xNome>${razaoPrest}</xNome>
        <enderEmit>
          <xLgr>${logradouroPrest}</xLgr>
          <nro>${numeroPrest}</nro>
          <xCpl>${complPrest}</xCpl>
          <xBairro>${bairroPrest}</xBairro>
          <cMun>${cMunPrest}</cMun>
          <xMun>${cMunPrest}</xMun>
          <UF>${ufPrest}</UF>
          <CEP>${cepPrest}</CEP>
          <cPais>1058</cPais>
          <xPais>BRASIL</xPais>
        </enderEmit>
        <CRT>3</CRT>
      </emit>

      <dest>
        <CNPJ>${cnpjTom}</CNPJ>
        <xNome>${razaoTom}</xNome>
        <enderDest>
          <xLgr>${logradouroTom}</xLgr>
          <nro>${numeroTom}</nro>
          <xCpl>${complTom}</xCpl>
          <xBairro>${bairroTom}</xBairro>
          <cMun>${cMunTom}</cMun>
          <xMun>${cMunTom}</xMun>
          <UF>${ufTom}</UF>
          <CEP>${cepTom}</CEP>
          <cPais>1058</cPais>
          <xPais>BRASIL</xPais>
        </enderDest>
        <indIEDest>9</indIEDest>
      </dest>

      <det nItem="1">
        <prod>
          <cProd>1</cProd>
          <cEAN>SEM GTIN</cEAN>
          <xProd>SERVIÇOS</xProd>
          <NCM>00000000</NCM>
          <CFOP>5933</CFOP>
          <uCom>UN</uCom>
          <qCom>1.0000</qCom>
          <vUnCom>${vServ}</vUnCom>
          <vProd>${vServ}</vProd>
          <cEANTrib>SEM GTIN</cEANTrib>
          <uTrib>UN</uTrib>
          <qTrib>1.0000</qTrib>
          <vUnTrib>${vServ}</vUnTrib>
          <indTot>1</indTot>
        </prod>
        <imposto>
          <ICMS>
            <ICMS00>
              <orig>0</orig>
              <CST>00</CST>
              <modBC>3</modBC>
              <vBC>0.00</vBC>
              <pICMS>0.00</pICMS>
              <vICMS>0.00</vICMS>
            </ICMS00>
          </ICMS>
          <PIS>
            <PISNT>
              <CST>07</CST>
            </PISNT>
          </PIS>
          <COFINS>
            <COFINSNT>
              <CST>07</CST>
            </COFINSNT>
          </COFINS>
        </imposto>
      </det>

      <total>
        <ICMSTot>
          <vBC>0.00</vBC>
          <vICMS>0.00</vICMS>
          <vICMSDeson>0.00</vICMSDeson>
          <vFCP>0.00</vFCP>
          <vBCST>0.00</vBCST>
          <vST>0.00</vST>
          <vFCPST>0.00</vFCPST>
          <vFCPSTRet>0.00</vFCPSTRet>
          <vProd>${vServ}</vProd>
          <vFrete>0.00</vFrete>
          <vSeg>0.00</vSeg>
          <vDesc>0.00</vDesc>
          <vII>0.00</vII>
          <vIPI>0.00</vIPI>
          <vIPIDevol>0.00</vIPIDevol>
          <vPIS>0.00</vPIS>
          <vCOFINS>0.00</vCOFINS>
          <vOutro>0.00</vOutro>
          <vNF>${vServ}</vNF>
        </ICMSTot>
      </total>

      <infAdic>
        <infCpl>${discrim}</infCpl>
      </infAdic>
    </infNFe>
  </NFe>
</nfeProc>`;
}

// --------- ADAPTADORES PARA CADA TIPO DE NFSe ---------

// Prefeitura SP (RetornoConsulta / NFe solto com CPFCNPJPrestador)
function prefLikeFromPrefSpNfeNode(n) {
  const numero = first(
    n?.ChaveNFe?.NumeroNFe,
    n?.NumeroNFe,
    n?.Numero,
  );

  const codigoVerificacao = first(
    n?.ChaveNFe?.CodigoVerificacao,
    n?.CodigoVerificacao
  );

  const dataEmissao = first(
    n?.DataEmissaoNFe,
    n?.DataFatoGeradorNFe,
    n?.DataEmissaoRPS
  );

  const endPrest = n?.EnderecoPrestador || {};
  const endTom = n?.EnderecoTomador || {};

  const logradouroPrest = [endPrest?.TipoLogradouro, endPrest?.Logradouro].filter(Boolean).join(" ");
  const logradouroTom   = [endTom?.TipoLogradouro, endTom?.Logradouro].filter(Boolean).join(" ");

  return {
    numero,
    codigoVerificacao,
    dataEmissao,

    cnpjPrestador: onlyDigits(
      first(
        n?.CPFCNPJPrestador?.CNPJ,
        n?.CPFCNPJPrestador?.CPF
      )
    ),
    razaoPrestador: first(n?.RazaoSocialPrestador),

    logradouroPrest,
    numeroPrest: first(endPrest?.NumeroEndereco),
    complPrest: first(endPrest?.ComplementoEndereco),
    bairroPrest: first(endPrest?.Bairro),
    cidadePrest: first(endPrest?.Cidade),
    ufPrest: first(endPrest?.UF),
    cepPrest: first(endPrest?.CEP),

    cnpjTomador: onlyDigits(
      first(
        n?.CPFCNPJTomador?.CNPJ,
        n?.CPFCNPJTomador?.CPF
      )
    ),
    razaoTomador: first(n?.RazaoSocialTomador),

    logradouroTom,
    numeroTom: first(endTom?.NumeroEndereco),
    complTom: first(endTom?.ComplementoEndereco),
    bairroTom: first(endTom?.Bairro),
    cidadeTom: first(endTom?.Cidade),
    ufTom: first(endTom?.UF),
    cepTom: first(endTom?.CEP),

    valorServicos: normalizeValor(first(n?.ValorServicos)),
    discriminacao: first(n?.Discriminacao),
  };
}

// ABRASF 2.04 – Nfse (DF)
function prefLikeFromAbrasfInfNfse(inf) {
  const decl = inf?.DeclaracaoPrestacaoServico?.InfDeclaracaoPrestacaoServico || {};
  const serv = decl?.Servico || {};
  const prest = decl?.Prestador || {};
  const tom = decl?.TomadorServico || {};
  const endPrest = inf?.PrestadorServico?.Endereco || {};
  const endTom = tom?.Endereco || {};

  const numero = first(inf?.Numero, decl?.Rps?.IdentificacaoRps?.Numero);
  const codigoVerificacao = first(inf?.CodigoVerificacao);

  const dataEmissao = first(
    inf?.DataEmissao,
    decl?.Rps?.DataEmissao,
    decl?.Competencia
  );

  return {
    numero,
    codigoVerificacao,
    dataEmissao,

    cnpjPrestador: onlyDigits(
      first(
        prest?.CpfCnpj?.Cnpj,
        inf?.PrestadorServico?.CpfCnpj?.Cnpj
      )
    ),
    razaoPrestador: first(inf?.PrestadorServico?.RazaoSocial),

    logradouroPrest: first(endPrest?.Endereco),
    numeroPrest: first(endPrest?.Numero),
    complPrest: first(endPrest?.Complemento),
    bairroPrest: first(endPrest?.Bairro),
    cidadePrest: first(endPrest?.CodigoMunicipio),
    ufPrest: first(endPrest?.Uf),
    cepPrest: first(endPrest?.Cep),

    cnpjTomador: onlyDigits(first(tom?.IdentificacaoTomador?.CpfCnpj?.Cnpj)),
    razaoTomador: first(tom?.RazaoSocial),

    logradouroTom: first(endTom?.Endereco),
    numeroTom: first(endTom?.Numero),
    complTom: first(endTom?.Complemento),
    bairroTom: first(endTom?.Bairro),
    cidadeTom: first(endTom?.CodigoMunicipio),
    ufTom: first(endTom?.Uf),
    cepTom: first(endTom?.Cep),

    valorServicos: normalizeValor(
      first(
        serv?.Valores?.ValorServicos,
        inf?.ValoresNfse?.BaseCalculo,
        inf?.ValoresNfse?.ValorLiquidoNfse
      )
    ),
    discriminacao: first(serv?.Discriminacao, inf?.DescricaoCodigoTributacaoMunicípio),
  };
}

// NFSe Pinhais (<nfse><nf>...<prestador>...<tomador>...>)
function prefLikeFromPinhais(root) {
  const nf = root?.nf || {};
  const prest = root?.prestador || {};
  const tom = root?.tomador || {};
  const lista = (root?.itens && root.itens.lista) || {};
  const item = Array.isArray(lista) ? lista[0] : lista;

  const numero = first(nf?.numero_nfse);
  const dataEmissao = first(nf?.data_nfse, nf?.data_fato);

  return {
    numero,
    codigoVerificacao: first(
      nf?.cod_verificador_autenticidade,
      nf?.chave_acesso_nfse_nacional
    ),
    dataEmissao,

    cnpjPrestador: onlyDigits(prest?.cpfcnpj),
    razaoPrestador: "PRESTADOR NFSe MUNICIPAL",

    logradouroPrest: "",
    numeroPrest: "",
    complPrest: "",
    bairroPrest: "",
    cidadePrest: first(prest?.cidade),
    ufPrest: "",

    cnpjTomador: onlyDigits(tom?.cpfcnpj),
    razaoTomador: first(tom?.nome_razao_social),

    logradouroTom: first(tom?.logradouro),
    numeroTom: first(tom?.numero_residencia),
    complTom: first(tom?.complemento),
    bairroTom: first(tom?.bairro),
    cidadeTom: first(tom?.cidade),
    ufTom: first(tom?.estado),
    cepTom: first(tom?.cep),

    valorServicos: normalizeValor(first(nf?.valor_total)),
    discriminacao: first(item?.descritivo),
  };
}

// WKRadarNFSe → pegar RetornoConsulta.NFe (igual aos exemplos que você mandou)
function extractNFeFromWkRadar(root) {
  const ret = root?.Retornos?.RetornoNFSeXML;
  const list = Array.isArray(ret) ? ret : ret ? [ret] : [];

  for (const r of list) {
    const rc = r?.RetornoConsulta;
    if (rc && rc.NFe) return rc.NFe;
  }
  return null;
}

// --------- FUNÇÃO PRINCIPAL ---------

async function normalizeXmlToNFePattern(xmlString) {
  const xml = String(xmlString || "").trim();
  if (!xml) return xmlString;

  // Se já for NFe padrão SEFAZ, não mexe
  if (/<(nfeProc|NFe)\b[^>]*xmlns="http:\/\/www\.portalfiscal\.inf\.br\/nfe"/i.test(xml)) {
    return xmlString;
  }

  let obj;
  try {
    obj = parser.parse(xml);
  } catch (e) {
    console.error("normalizeXmlToNFePattern: erro ao parsear XML:", e.message || e);
    return xmlString;
  }

  const rootName = Object.keys(obj)[0];
  const root = obj[rootName];

  // 1) Prefeitura SP – RetornoConsulta direto
  if (rootName === "RetornoConsulta" && root?.NFe) {
    const info = prefLikeFromPrefSpNfeNode(root.NFe);
    return buildNfeFromPrefLike(info);
  }

  // 2) Prefeitura SP – NFe solto com CPFCNPJPrestador
  if (rootName === "NFe" && root?.CPFCNPJPrestador) {
    const info = prefLikeFromPrefSpNfeNode(root);
    return buildNfeFromPrefLike(info);
  }

  // 3) WK Radar NFSe – extrair RetornoConsulta.NFe
  if (rootName === "WKRadarNFSe") {
    const n = extractNFeFromWkRadar(root);
    if (n) {
      const info = prefLikeFromPrefSpNfeNode(n);
      return buildNfeFromPrefLike(info);
    }
  }

  // 4) ABRASF 2.04 – Nfse (DF)
  if ((rootName === "Nfse" || rootName === "nfse") && (root.InfNfse || root.infNfse)) {
    const inf = root.InfNfse || root.infNfse;
    const info = prefLikeFromAbrasfInfNfse(inf);
    return buildNfeFromPrefLike(info);
  }

  // 5) NFSe municipal Pinhais – <nfse><nf>...
  if ((rootName === "nfse" || rootName === "Nfse") && root.nf && root.tomador) {
    const info = prefLikeFromPinhais(root);
    return buildNfeFromPrefLike(info);
  }

  // 6) Não reconheceu nenhum padrão → devolve como veio
  return xmlString;
}

module.exports = {
  normalizeXmlToNFePattern,
};

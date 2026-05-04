const xml2js = require("xml2js");

async function parseXMLNota(xmlString) {
  const parser = new xml2js.Parser({
    explicitArray: false,
    ignoreAttrs: false,
    tagNameProcessors: [xml2js.processors.stripPrefix]
  });
  const json = await parser.parseStringPromise(xmlString);

  let tipo = "DESCONHECIDO";
  let numero = "", serie = "", chaveAcesso = "";
  let emitenteCnpj = "", tomadorCnpj = "";
  let valor = 0, emissao = null;

  // NFe
  const nfe = json?.nfeProc?.NFe?.infNFe || json?.NFe?.infNFe || null;
  if (nfe) {
    tipo = "NFE";
    numero = nfe.ide?.nNF || "";
    serie = nfe.ide?.serie || "";
    chaveAcesso = json?.nfeProc?.protNFe?.infProt?.chNFe || (nfe?.["$"]?.Id || "").replace("NFe", "");
    emitenteCnpj = nfe.emit?.CNPJ || "";
    tomadorCnpj = nfe.dest?.CNPJ || nfe.dest?.CPF || "";
    valor = parseFloat(nfe.total?.ICMSTot?.vNF || "0");
    emissao = nfe.ide?.dhEmi || nfe.ide?.dEmi || null;
    return { tipo, numero, serie, chaveAcesso, emitenteCnpj, tomadorCnpj, valor, emissao };
  }

  // NFSe (varia por prefeitura)
  const nfse = json?.CompNfse || json?.Nfse || json?.ConsultarNfseResposta;
  const inf = nfse?.Nfse?.InfNfse || nfse?.InfNfse;
  if (inf) {
    tipo = "NFSE";
    numero = inf.Numero || inf.IdentificacaoNfse?.Numero || "";
    serie = inf.Serie || "";
    chaveAcesso = inf.CodigoVerificacao || "";
    emitenteCnpj = inf.PrestadorServico?.IdentificacaoPrestador?.Cnpj || "";
    tomadorCnpj = inf.TomadorServico?.IdentificacaoTomador?.CpfCnpj?.Cnpj || inf.TomadorServico?.IdentificacaoTomador?.CpfCnpj?.Cpf || "";
    valor = parseFloat(inf.Servico?.Valores?.ValorLiquidoNfse || inf.Servico?.Valores?.ValorServicos || "0");
    emissao = inf.DataEmissao || null;
    return { tipo, numero, serie, chaveAcesso, emitenteCnpj, tomadorCnpj, valor, emissao };
  }

  return { tipo, numero, serie, chaveAcesso, emitenteCnpj, tomadorCnpj, valor, emissao };
}

module.exports = { parseXMLNota };


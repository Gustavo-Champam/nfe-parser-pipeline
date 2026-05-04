const { parseStringPromise } = require('xml2js');

function first(obj, arr) {
  let cur = obj;
  for (const k of arr) {
    if (!cur) return null;
    cur = cur[k];
    if (Array.isArray(cur)) cur = cur[0];
  }
  return (typeof cur === 'string' || typeof cur === 'number') ? String(cur) : null;
}
function toNum(v) {
  if (!v) return null;
  const n = Number(String(v).replace(/[^\d,.-]/g, '').replace('.', '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

async function parseXml(xml) {
  const json = await parseStringPromise(xml, { explicitArray: true, trim: true });

  // NF-e
  try {
    const nfe = (json.nfeProc && json.nfeProc.NFe) || json.NFe;
    const inf = nfe && (Array.isArray(nfe) ? nfe[0] : nfe).infNFe;
    const inf0 = inf && (Array.isArray(inf) ? inf[0] : inf);
    const ide = inf0?.ide?.[0];
    const emit = inf0?.emit?.[0];
    const total = inf0?.total?.[0]?.ICMSTot?.[0];

    const numero = first(ide, ['nNF']) || first(ide, ['NNF']);
    const cnpj = first(emit, ['CNPJ']) || first(emit, ['CPF']);
    const valor = first(total, ['vNF']) || first(total, ['vProd']);
    const dt = first(ide, ['dhEmi']) || first(ide, ['dEmi']);

    if (numero || cnpj || valor) {
      return { tipo: 'NFE', numero, cnpj, valor: toNum(valor), dataEmissao: dt ? new Date(dt) : null };
    }
  } catch {}

  // NFS-e (variaÃ§Ãµes)
  try {
    const comp = json.CompNfse || json.ConsultaNfseResposta || json.Nfse;
    const nfse = comp && (comp.Nfse || comp.ListaNfse) || json.Nfse;
    const inf = nfse && (Array.isArray(nfse) ? nfse[0] : nfse).InfNfse;
    const inf0 = inf && (Array.isArray(inf) ? inf[0] : inf);

    const numero = first(inf0, ['Numero']) || first(inf0, ['IdentificacaoRps','Numero']);
    const dt = first(inf0, ['DataEmissao']);
    const prest = first(inf0, ['PrestadorServico','IdentificacaoPrestador','Cnpj']) ||
                  first(inf0, ['PrestadorServico','IdentificacaoPrestador','CpfCnpj','Cnpj']);
    const tom = first(inf0, ['TomadorServico','IdentificacaoTomador','CpfCnpj','Cnpj']) ||
                first(inf0, ['TomadorServico','IdentificacaoTomador','Cnpj']);
    const valor = first(inf0, ['Servico','Valores','ValorLiquidoNfse']) ||
                  first(inf0, ['Servico','Valores','ValorServicos']);

    return { tipo: 'NFSE', numero, cnpj: prest || tom || null, valor: toNum(valor), dataEmissao: dt ? new Date(dt) : null };
  } catch {}

  return { tipo: 'DESCONHECIDO', numero: null, cnpj: null, valor: null, dataEmissao: null };
}

module.exports = { parseXml };


const fs = require('fs');
const xml2js = require('xml2js');
const pdf = require('pdf-parse');

const onlyDigits = (s='') => String(s).replace(/\D+/g,'');
const fixDec = (s) => {
  if (s == null) return null;
  const n = String(s).replace(/\./g, '').replace(',', '.');
  const v = Number(n);
  return Number.isFinite(v) ? v : null;
};
const formatCNPJ = (v='') => {
  const d = onlyDigits(v).padStart(14,'0').slice(-14);
  return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
};

async function parseXML(filePath) {
  const xml = fs.readFileSync(filePath, 'utf8');
  const j = await xml2js.parseStringPromise(xml, { explicitArray: true, ignoreAttrs: false });
  const NFe = j?.nfeProc?.NFe?.[0] || j?.NFe?.[0];
  const inf = NFe?.infNFe?.[0];
  const ide = inf?.ide?.[0] || {};
  const emit = inf?.emit?.[0] || {};
  const total = inf?.total?.[0]?.ICMSTot?.[0] || {};

  const numeroNota = ide?.nNF?.[0] || null;
  const serie = ide?.serie?.[0] || null;
  const dataEmissao = ide?.dhEmi?.[0] || ide?.dEmi?.[0] || null;
  const valor = fixDec(total?.vNF?.[0]);
  const cnpjEmitente = emit?.CNPJ?.[0] || emit?.CPF?.[0] || null;

  return {
    numeroNota: numeroNota ? String(numeroNota) : null,
    serie: serie ? String(serie) : '1',
    dataEmissao,
    valor,
    cnpjEmitente: cnpjEmitente ? formatCNPJ(cnpjEmitente) : null,
    bruto: { ide, emit, total }
  };
}

async function parsePDF(filePath) {
  const buf = fs.readFileSync(filePath);
  const data = await pdf(buf);
  const t = data.text;

  const reCNPJ = /CNPJ[:\s]*([\d.\-\/]{14,18})/i;
  const reNumero = /NFe?\s*(?:n[uÃº]mero|No\.?|NÂº)[:\s]*([0-9]{3,})/i;
  const reValor = /Valor\s*(?:Total)?\s*R?\$?\s*([\d\.\,]+)/i;
  const reEmissao = /(Data\s*de\s*Emiss[aÃ£]o|Emiss[aÃ£]o)[:\s]*([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i;

  const cnpj = (t.match(reCNPJ)?.[1]) || null;
  const numero = (t.match(reNumero)?.[1]) || null;
  const valor = fixDec(t.match(reValor)?.[1] || null);
  const dt = (t.match(reEmissao)?.[2]) || null;
  const dataEmissao = dt ? dt.split('/').reverse().join('-') : null;

  return {
    numeroNota: numero || null,
    serie: '1',
    dataEmissao,
    valor,
    cnpjEmitente: cnpj ? formatCNPJ(cnpj) : null,
    bruto: { preview: t.slice(0, 4000) }
  };
}

exports.parseNotaFromFile = async (filePath, mime, original) => {
  if ((mime || '').includes('xml') || /\.xml$/i.test(original)) return await parseXML(filePath);
  if ((mime || '').includes('pdf') || /\.pdf$/i.test(original)) return await parsePDF(filePath);
  return { numeroNota: null, serie: '1', dataEmissao: null, valor: null, cnpjEmitente: null, bruto: {} };
};

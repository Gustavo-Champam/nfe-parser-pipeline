const { XMLParser } = require('fast-xml-parser');
const pdfParse = require('pdf-parse');

// SaÃ­da: req.nfe = { NumeroDocumento, SerieDocumento, ValorLiquido, DataEmissao, CnpjCpf, chaveAcesso }
async function parseFromXML(buffer) {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' });
  const text = buffer.toString('utf8');
  const xml = parser.parse(text);

  const infNFe = xml?.nfeProc?.NFe?.infNFe || xml?.NFe?.infNFe || null;
  if (!infNFe) return {};

  const ide = infNFe.ide || {};
  const emit = infNFe.emit || {};
  const dest = infNFe.dest || {};

  const numero = ide.nNF || ide.cNF || null;
  const serie = ide.serie || 1;
  const dataEmissao = ide.dhEmi || ide.dEmi || new Date().toISOString();

  const total = infNFe.total || {};
  const ICMSTot = total.ICMSTot || {};
  const valor = Number(ICMSTot.vNF || 0);

  const cnpjCpf = dest.CNPJ || dest.CPF || emit.CNPJ || emit.CPF || '';
  const chaveAcesso = xml?.nfeProc?.protNFe?.infProt?.chNFe || infNFe?.Id?.replace(/^NFe/, '') || null;

  return {
    NumeroDocumento: numero,
    SerieDocumento: String(serie),
    ValorLiquido: valor,
    DataEmissao: dataEmissao,
    CnpjCpf: cnpjCpf,
    chaveAcesso
  };
}

async function parseFromPDF(buffer) {
  const data = await pdfParse(buffer);
  const text = (data.text || '').replace(/\s+/g, ' ');

  const cnpjMatch = text.match(/(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})/);
  const valorMatch = text.match(/(?:Valor (?:Total|da Nota)|VNF)[:\s]*R?\$?\s*([\d\.,]+)/i);
  const numeroMatch = text.match(/N[Âºo]\s*[:\-]?\s*(\d{4,})/i) || text.match(/nNF[:\s]+(\d{4,})/i);
  const serieMatch = text.match(/S[eÃ©]rie[:\s]+(\d{1,3})/i);
  const dataMatch = text.match(/(?:Emiss[aÃ£]o|Data)[:\s]+(\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})/i);

  const toNumber = (v) => {
    if (!v) return 0;
    v = v.replace(/\./g, '').replace(',', '.');
    const n = parseFloat(v);
    return isNaN(n) ? 0 : n;
  };

  return {
    NumeroDocumento: numeroMatch ? numeroMatch[1] : `PDF-${Date.now()}`,
    SerieDocumento: serieMatch ? serieMatch[1] : '1',
    ValorLiquido: toNumber(valorMatch ? valorMatch[1] : '0'),
    DataEmissao: dataMatch ? new Date(dataMatch[1].split('/').reverse().join('-')).toISOString() : new Date().toISOString(),
    CnpjCpf: cnpjMatch ? cnpjMatch[1] : '',
    chaveAcesso: null
  };
}

async function extractNFe(req, res, next) {
  try {
    if (!req.files || req.files.length === 0) {
      req.nfe = {};
      return next();
    }
    const f = req.files[0];
    const buf = f.buffer;
    const name = (f.originalname || '').toLowerCase();
    const mime = (f.mimetype || '').toLowerCase();

    if (name.endsWith('.xml') || mime.includes('xml')) {
      req.nfe = await parseFromXML(buf);
    } else if (name.endsWith('.pdf') || mime.includes('pdf')) {
      req.nfe = await parseFromPDF(buf);
    } else {
      req.nfe = {};
    }
    next();
  } catch (err) {
    console.error('[extractNFe] erro:', err.message);
    req.nfe = {};
    next();
  }
}

module.exports = { extractNFe };


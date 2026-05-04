const fs = require('fs/promises');
const pdfParse = require('pdf-parse');

function take(text, regs) {
  for (const r of regs) {
    const m = text.match(r);
    if (m?.[1]) return m[1].trim();
  }
  return null;
}
function toNum(v) {
  if (!v) return null;
  const n = Number(String(v).replace(/[^\d,.-]/g, '').replace('.', '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

async function parsePdf(filePath) {
  const data = await fs.readFile(filePath);
  const pdf = await pdfParse(data);
  const text = (pdf.text || '').replace(/\s+/g, ' ');

  const cnpj = take(text, [/CNPJ[^\d]*([\d.\-\/]{14,18})/i]);
  const numero = take(text, [/NF-?e?\s*â„–?\s*([0-9]{3,9})/i, /NÂº\s*([0-9]{3,9})/i]);
  const valor = take(text, [/Valor\s*Total[^\d]*([\d\.,]+)/i, /Total\s*R\$\s*([\d\.,]+)/i]);
  const dataEmissao = take(text, [/Emiss[aÃ£]o[^\d]*(\d{2}\/\d{2}\/\d{4})/]);

  return {
    tipo: 'DESCONHECIDO',
    numero: numero || null,
    cnpj: cnpj ? cnpj.replace(/[^\d]/g, '') : null,
    valor: toNum(valor),
    dataEmissao: dataEmissao ? new Date(dataEmissao.split('/').reverse().join('-')) : null
  };
}

module.exports = { parsePdf };


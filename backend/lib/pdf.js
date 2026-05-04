const pdfParse = require("pdf-parse");

const onlyDigits = (s="") => String(s).replace(/\D/g,"");

function findChave44(text){
  const m = text.replace(/\s+/g,'').match(/(\d{44})/);
  return m ? m[1] : null;
}

function findNumero(text){
  // Tenta â€œNÃºmeroâ€, â€œNÂºâ€, â€œNoâ€, etc.
  const m = text.match(/(NÃºmero|NÂº|No|Num\.?):?\s*([0-9]{1,12})/i);
  return m ? m[2] : null;
}

function findSerie(text){
  const m = text.match(/SÃ©rie:?\s*([0-9A-Za-z\-]{1,5})/i);
  return m ? m[1] : null;
}

function findValor(text){
  const m = text.match(/Valor\s*(Total|dos\s*ServiÃ§os|da\s*NF[eE])[:\s]*([\d\.\,]+)/i);
  if(!m) return null;
  const n = Number(m[2].replace(/\./g,'').replace(',','.'));
  return Number.isFinite(n) ? n : null;
}

function findCNPJ(text,label){
  const rx = new RegExp(`${label}[^\\d]*(\\d{2}\\.\\d{3}\\.\\d{3}\\/(\\d{4})\\-(\\d{2})|\\d{14})`,"i");
  const m = text.match(rx);
  return m ? onlyDigits(m[1]) : null;
}

async function parsePdf(buffer){
  const data = await pdfParse(buffer);
  const t = (data.text || "").replace(/\u00A0/g,' ');
  const chave = findChave44(t);
  const numero = findNumero(t);
  const serie  = findSerie(t) || "1";
  const valor  = findValor(t);

  const emit = findCNPJ(t, "Emitente|Prestador|Fornecedor") || null;
  const dest = findCNPJ(t, "DestinatÃ¡rio|Tomador") || null;

  return {
    origem: "PDF",
    tipo: chave ? "NFe" : "NFSe",
    chaveAcesso: chave || null,
    numeroDocumento: numero || null,
    serieDocumento: serie,
    valorNominal: valor,
    valorLiquido: valor,
    cnpjEmitente: emit,
    cnpjTomador: dest
  };
}

module.exports = { parsePdf };


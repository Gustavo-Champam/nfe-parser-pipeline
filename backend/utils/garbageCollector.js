// backend/utils/garbageCollector.js

const fs = require('fs');
const path = require('path');
const cron = require('node-cron');

const UPLOAD_TMP = path.join(__dirname, '..', 'uploads', 'tmp');
const UPLOAD_STORE = path.join(__dirname, '..', 'uploads', 'store');

// Configuração: Quantos dias os arquivos devem ficar salvos antes de serem apagados?
const DIAS_RETENCAO = 15;
const RETENTION_PERIOD_MS = DIAS_RETENCAO * 24 * 60 * 60 * 1000;

function cleanDirectory(directory) {
  if (!fs.existsSync(directory)) return;

  const files = fs.readdirSync(directory);
  const now = Date.now();
  let deletedCount = 0;

  files.forEach((file) => {
    // Ignora arquivos ocultos do sistema (como .gitkeep)
    if (file.startsWith('.')) return;

    const filePath = path.join(directory, file);
    
    try {
      const stats = fs.statSync(filePath);
      const age = now - stats.mtimeMs; // Calcula a idade do arquivo em milissegundos

      if (age > RETENTION_PERIOD_MS) {
        fs.unlinkSync(filePath);
        deletedCount++;
      }
    } catch (err) {
      console.error(`[Garbage Collector] Erro ao verificar/deletar o arquivo ${file}:`, err.message);
    }
  });

  if (deletedCount > 0) {
    console.log(`?? [Garbage Collector] Faxina em '${path.basename(directory)}': ${deletedCount} arquivos antigos removidos.`);
  }
}

function startGarbageCollector() {
  // Roda todos os dias de madrugada, exatamente às 03:00 AM
  cron.schedule('0 3 * * *', () => {
    console.log('?? [Garbage Collector] Iniciando varredura de arquivos antigos (PDFs/XMLs)...');
    cleanDirectory(UPLOAD_TMP);
    cleanDirectory(UPLOAD_STORE);
  });
  
  console.log(`?? [Garbage Collector] Programado! Arquivos com mais de ${DIAS_RETENCAO} dias serão apagados diariamente às 03:00 AM.`);
}

module.exports = startGarbageCollector;
// backend/utils/db.js

require("dotenv").config();
const mongoose = require("mongoose");
const fs = require("fs");
const path = require("path");

async function connectMongo() {
  // Pega a URL do .env ou usa o localhost como fallback
  const uri = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/example-db";
  mongoose.set("strictQuery", true);

  const options = { 
    autoIndex: true 
  };

  // Se a URL for do AWS DocumentDB, configura o certificado de seguran√ßa
  if (uri.includes("docdb.amazonaws.com")) {
    // Aponta para o arquivo global-bundle.pem que deve estar na mesma pasta do server.js
    const certPath = path.join(__dirname, "..", "global-bundle.pem");
    
    if (fs.existsSync(certPath)) {
      options.tls = true;
      options.tlsCAFile = certPath;
      console.log("Ì†ΩÌ¥í Certificado AWS (global-bundle.pem) injetado com sucesso!");
    } else {
      console.error("‚ö†Ô∏è ERRO CR√çTICO: URL da AWS detectada, mas o arquivo 'global-bundle.pem' n√£o foi encontrado na pasta backend!");
    }
  }

  // Faz a conex√£o com o banco
  await mongoose.connect(uri, options);
}

module.exports = { connectMongo };
const mongoose = require("mongoose");

const NotaSchema = new mongoose.Schema({
  userId:    { type: mongoose.Types.ObjectId, ref: "User", index: true, default: null },
  status:    { type: String, default: "recebida", index: true }, // recebida|processando|enviada|integrado|erro
  dados:     { type: Object, default: {} },
  externalErp:    { type: Object, default: {} }, // payload, retorno, tokenId, ultimaConsulta...
  filesMeta: {
    type: [
      {
        // id interno do arquivo para download
        id:         { type: String, required: true },
        // nome original enviado pelo usuário
        name:       { type: String, required: true },
        mime:       { type: String, default: "application/octet-stream" },
        size:       { type: Number, default: 0 },
        sha256:     { type: String, default: null },
        // onde o arquivo está armazenado (no servidor)
        storedName: { type: String, required: true },
        storedPath: { type: String, required: true },
        // classificação simples pra UI (nf|boleto|outro)
        kind:       { type: String, default: "outro" }
      }
    ],
    default: []
  },
  resumo: {
    numero: { type: String, default: "-" },
    valor:  { type: Number, default: 0 },
    cnpj:   { type: String, default: "-" },
    tipo:   { type: String, default: "" },
    lancamento: { type: String, default: "" },
    retencoesTotal: { type: Number, default: 0 },
    retencoesQtd: { type: Number, default: 0 }
  }
},{ timestamps:true, strict:true });

NotaSchema.index({ createdAt: -1 });

module.exports = mongoose.model("Nota", NotaSchema, "notas");

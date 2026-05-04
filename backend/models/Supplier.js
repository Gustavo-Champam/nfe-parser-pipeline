// backend/models/Supplier.js
//
// Cadastro de fornecedor com dados bancários/forma de pagamento fixos.
//
// Por que MongoDB? Porque é o que já temos rodando. Não é dado crítico
// (pode ser recriado a partir das notas já enviadas) e é naturalmente
// documento-shaped.
//
// Campo-chave: `cnpj` (normalizado sem formatação). Único.
//
// Uso:
//   - Antes de montar payload, sistema busca fornecedor por CNPJ
//   - Se tiver cadastro, preenche forma de pagamento + dados bancários
//   - Se não tiver, os campos ficam vazios e o fiscal cadastra uma vez

const mongoose = require("mongoose");

const FornecedorSchema = new mongoose.Schema(
  {
    // Chave única — sempre apenas dígitos (14 pro CNPJ)
    cnpj: { type: String, required: true, unique: true, index: true },
    razaoSocial: { type: String, default: "" },
    nomeFantasia: { type: String, default: "" },

    // Forma de pagamento padrão: PIX, boleto, TED, etc
    formaPagamentoPadrao: {
      type: String,
      enum: ["pix", "boleto", "ted", "doc", "debito", "cartao", ""],
      default: "",
    },

    // Dados bancários
    banco: {
      codigo: { type: Number, default: 0 },     // Ex: 341 (Itaú), 237 (Bradesco)
      nome: { type: String, default: "" },      // Ex: "Itaú Unibanco"
    },
    agencia: { type: String, default: "" },
    conta: { type: String, default: "" },
    dv: { type: String, default: "" },
    tipoConta: {
      type: String,
      enum: ["corrente", "poupanca", ""],
      default: "",
    },

    // PIX
    chavePix: { type: String, default: "" },
    tipoChavePix: {
      type: String,
      enum: ["cnpj", "cpf", "email", "telefone", "aleatoria", ""],
      default: "",
    },

    // Metadados de auditoria
    criadoPor: { type: String, default: "" },
    atualizadoPor: { type: String, default: "" },
    ativo: { type: Boolean, default: true },
  },
  { timestamps: true, strict: true }
);

FornecedorSchema.index({ ativo: 1, razaoSocial: 1 });

// Sanitização: garante que cnpj seja só dígitos
FornecedorSchema.pre("save", function (next) {
  if (this.cnpj) this.cnpj = String(this.cnpj).replace(/\D/g, "");
  if (this.chavePix && this.tipoChavePix === "cnpj") {
    this.chavePix = String(this.chavePix).replace(/\D/g, "");
  }
  next();
});

module.exports = mongoose.model("Fornecedor", FornecedorSchema, "fornecedores");

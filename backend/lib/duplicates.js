// backend/lib/duplicates.js
//
// Detecta notas duplicadas antes de enviar ao ExternalErp.
//
// Uma nota é considerada duplicata se:
//   - Mesmo CNPJ do prestador
//   - Mesmo número do documento
//   - Mesma série (ou sem série)
//   - Criada nos últimos 90 dias
//   - Status é "enviada" ou "integrado" (já foi pro ExternalErp)

const crypto = require("crypto");
const Nota = require("../models/Document");

/**
 * Calcula hash determinístico de conteúdo do arquivo (SHA-256).
 */
function hashArquivo(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

/**
 * Busca duplicata por chave de negócio (cnpj + numero + serie).
 * Retorna nota existente ou null.
 */
async function findDuplicataPorChave({ cnpj, numero, serie = "" }) {
  const cnpjLimpo = String(cnpj || "").replace(/\D/g, "");
  const numeroLimpo = String(numero || "").trim();
  if (!cnpjLimpo || !numeroLimpo) return null;

  const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

  const query = {
    "dados.pessoaCnpjCpf": cnpjLimpo,
    "dados.numeroDocumento": numeroLimpo,
    createdAt: { $gte: cutoff },
    status: { $in: ["enviada", "integrado", "concluida"] },
  };
  if (serie) {
    query["dados.serieDocumento"] = String(serie).trim();
  }
  return Nota.findOne(query).lean();
}

/**
 * Busca duplicata por hash de arquivo (mesmo arquivo subido 2x).
 */
async function findDuplicataPorHash(hash) {
  if (!hash) return null;
  return Nota.findOne({ "filesMeta.sha256": hash }).lean();
}

/**
 * Verifica duplicata em todas as formas. Retorna resultado estruturado
 * com nota encontrada (se houver) e motivo.
 */
async function checkDuplicata({ cnpj, numero, serie, hashArquivos = [] }) {
  // Checar hash primeiro (mais barato se o indice sha256 existe)
  for (const h of hashArquivos) {
    const dup = await findDuplicataPorHash(h);
    if (dup) {
      return {
        duplicada: true,
        motivo: "mesmo arquivo já foi enviado anteriormente",
        notaExistente: {
          id: String(dup._id),
          numero: dup.resumo?.numero,
          status: dup.status,
          createdAt: dup.createdAt,
        },
      };
    }
  }

  // Depois chave de negócio
  if (cnpj && numero) {
    const dup = await findDuplicataPorChave({ cnpj, numero, serie });
    if (dup) {
      return {
        duplicada: true,
        motivo: `nota ${numero} do CNPJ ${cnpj} já foi enviada em ${new Date(dup.createdAt).toLocaleDateString("pt-BR")}`,
        notaExistente: {
          id: String(dup._id),
          numero: dup.resumo?.numero,
          status: dup.status,
          createdAt: dup.createdAt,
        },
      };
    }
  }

  return { duplicada: false };
}

module.exports = {
  hashArquivo,
  findDuplicataPorChave,
  findDuplicataPorHash,
  checkDuplicata,
};

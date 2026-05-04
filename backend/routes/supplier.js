// backend/routes/fornecedor.js
//
// CRUD de fornecedores (cadastro com dados bancários).
//
// Endpoints:
//   GET    /api/fornecedor             → lista todos (pagina)
//   GET    /api/fornecedor/:cnpj       → busca por CNPJ (chave única)
//   POST   /api/fornecedor             → cria novo
//   PATCH  /api/fornecedor/:cnpj       → atualiza (merge)
//   DELETE /api/fornecedor/:cnpj       → soft delete (marca ativo=false)
//   GET    /api/fornecedor/search?q=   → busca por nome parcial
//
// A ideia é simples: usuário cadastra uma vez os dados bancários de cada
// fornecedor recorrente. Quando chegar uma nota, o payload ExternalErp pega
// esses dados do cadastro automaticamente.

const express = require("express");
const Fornecedor = require("../models/Supplier");
const requireAuth = require("../middleware/auth");

const router = express.Router();

function onlyDigits(s) {
  return String(s || "").replace(/\D/g, "");
}

function sanitizeCnpj(v) {
  const d = onlyDigits(v);
  if (d.length !== 14) return null;
  return d;
}

// Validação do payload de entrada
function validarFornecedor(body, { partial = false } = {}) {
  const erros = [];
  const out = {};

  if (!partial || body.cnpj !== undefined) {
    const cnpj = sanitizeCnpj(body.cnpj);
    if (!cnpj) erros.push("CNPJ inválido (deve ter 14 dígitos)");
    else out.cnpj = cnpj;
  }

  const camposStr = [
    "razaoSocial", "nomeFantasia",
    "agencia", "conta", "dv",
    "chavePix",
  ];
  for (const campo of camposStr) {
    if (body[campo] !== undefined) {
      out[campo] = String(body[campo] || "").trim();
    }
  }

  if (body.formaPagamentoPadrao !== undefined) {
    const f = String(body.formaPagamentoPadrao || "").toLowerCase().trim();
    const validos = ["pix", "boleto", "ted", "doc", "debito", "cartao", ""];
    if (!validos.includes(f)) {
      erros.push(`forma de pagamento inválida: ${f}. Use: ${validos.filter(Boolean).join(", ")}`);
    } else {
      out.formaPagamentoPadrao = f;
    }
  }

  if (body.tipoConta !== undefined) {
    const t = String(body.tipoConta || "").toLowerCase().trim();
    if (!["corrente", "poupanca", ""].includes(t)) {
      erros.push("tipo de conta inválido (use: corrente, poupanca, ou vazio)");
    } else {
      out.tipoConta = t;
    }
  }

  if (body.tipoChavePix !== undefined) {
    const t = String(body.tipoChavePix || "").toLowerCase().trim();
    if (!["cnpj", "cpf", "email", "telefone", "aleatoria", ""].includes(t)) {
      erros.push("tipo de chave PIX inválido");
    } else {
      out.tipoChavePix = t;
    }
  }

  if (body.banco && typeof body.banco === "object") {
    out.banco = {
      codigo: Number(body.banco.codigo) || 0,
      nome: String(body.banco.nome || "").trim(),
    };
    if (out.banco.codigo < 0 || out.banco.codigo > 999) {
      erros.push("código do banco deve ser entre 0 e 999");
    }
  }

  return { ok: erros.length === 0, erros, dados: out };
}

// -----------------------------------------------------------------------------
// GET /api/fornecedor — lista
// -----------------------------------------------------------------------------
router.get("/", requireAuth, async (req, res, next) => {
  try {
    const ativo = req.query.ativo !== "false"; // default: só ativos
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const skip = Math.max(0, Number(req.query.skip) || 0);

    const filter = { ativo };
    const [lista, total] = await Promise.all([
      Fornecedor.find(filter)
        .sort({ razaoSocial: 1, cnpj: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Fornecedor.countDocuments(filter),
    ]);

    res.json({ total, limit, skip, items: lista });
  } catch (e) {
    next(e);
  }
});

// -----------------------------------------------------------------------------
// GET /api/fornecedor/search?q=
// -----------------------------------------------------------------------------
router.get("/search", requireAuth, async (req, res, next) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q) return res.json({ items: [] });

    const qCnpj = onlyDigits(q);
    const filter = { ativo: true };
    if (qCnpj.length >= 6) {
      filter.cnpj = { $regex: qCnpj };
    } else {
      filter.$or = [
        { razaoSocial: { $regex: q, $options: "i" } },
        { nomeFantasia: { $regex: q, $options: "i" } },
      ];
    }

    const lista = await Fornecedor.find(filter).limit(20).lean();
    res.json({ items: lista });
  } catch (e) {
    next(e);
  }
});

// -----------------------------------------------------------------------------
// GET /api/fornecedor/:cnpj
// -----------------------------------------------------------------------------
router.get("/:cnpj", requireAuth, async (req, res, next) => {
  try {
    const cnpj = sanitizeCnpj(req.params.cnpj);
    if (!cnpj) return res.status(400).json({ error: "CNPJ inválido" });

    const fornecedor = await Fornecedor.findOne({ cnpj }).lean();
    if (!fornecedor) return res.status(404).json({ error: "fornecedor não encontrado" });

    res.json(fornecedor);
  } catch (e) {
    next(e);
  }
});

// -----------------------------------------------------------------------------
// POST /api/fornecedor — cria
// -----------------------------------------------------------------------------
router.post("/", requireAuth, async (req, res, next) => {
  try {
    const v = validarFornecedor(req.body);
    if (!v.ok) return res.status(400).json({ error: "dados inválidos", detalhes: v.erros });

    const existe = await Fornecedor.findOne({ cnpj: v.dados.cnpj });
    if (existe) {
      return res.status(409).json({
        error: "fornecedor já cadastrado (use PATCH pra atualizar)",
        cnpj: v.dados.cnpj,
      });
    }

    v.dados.criadoPor = req.user?.email || req.user?._id || "desconhecido";
    v.dados.atualizadoPor = v.dados.criadoPor;
    v.dados.ativo = true;

    const novo = await Fornecedor.create(v.dados);
    res.status(201).json(novo);
  } catch (e) {
    next(e);
  }
});

// -----------------------------------------------------------------------------
// PATCH /api/fornecedor/:cnpj — atualiza
// -----------------------------------------------------------------------------
router.patch("/:cnpj", requireAuth, async (req, res, next) => {
  try {
    const cnpj = sanitizeCnpj(req.params.cnpj);
    if (!cnpj) return res.status(400).json({ error: "CNPJ inválido" });

    const v = validarFornecedor({ ...req.body, cnpj }, { partial: true });
    if (!v.ok) return res.status(400).json({ error: "dados inválidos", detalhes: v.erros });

    // Remove cnpj do patch (não deixa mudar chave)
    const patch = { ...v.dados };
    delete patch.cnpj;
    patch.atualizadoPor = req.user?.email || req.user?._id || "desconhecido";

    const atualizado = await Fornecedor.findOneAndUpdate(
      { cnpj },
      { $set: patch },
      { new: true, runValidators: true }
    );
    if (!atualizado) return res.status(404).json({ error: "fornecedor não encontrado" });

    res.json(atualizado);
  } catch (e) {
    next(e);
  }
});

// -----------------------------------------------------------------------------
// DELETE /api/fornecedor/:cnpj — soft delete
// -----------------------------------------------------------------------------
router.delete("/:cnpj", requireAuth, async (req, res, next) => {
  try {
    const cnpj = sanitizeCnpj(req.params.cnpj);
    if (!cnpj) return res.status(400).json({ error: "CNPJ inválido" });

    const atualizado = await Fornecedor.findOneAndUpdate(
      { cnpj },
      { $set: { ativo: false, atualizadoPor: req.user?.email || "desconhecido" } },
      { new: true }
    );
    if (!atualizado) return res.status(404).json({ error: "fornecedor não encontrado" });

    res.json({ ok: true, cnpj, ativo: false });
  } catch (e) {
    next(e);
  }
});

// -----------------------------------------------------------------------------
// Helper pra outras rotas: busca fornecedor por CNPJ (pra enriquecer payload)
// -----------------------------------------------------------------------------
async function buscarFornecedorParaPayload(cnpj) {
  const c = sanitizeCnpj(cnpj);
  if (!c) return null;
  return Fornecedor.findOne({ cnpj: c, ativo: true }).lean();
}

module.exports = router;
module.exports.buscarFornecedorParaPayload = buscarFornecedorParaPayload;
module.exports.__test__ = { validarFornecedor, sanitizeCnpj };

// backend/routes/export.js
//
// Export de notas em CSV (Excel abre direto).
//
// Endpoints:
//   GET /api/export/notas.csv?dataDe=YYYY-MM-DD&dataAte=YYYY-MM-DD&status=...

const express = require("express");
const Nota = require("../models/Document");
const requireAuth = require("../middleware/auth");

const router = express.Router();

function escapeCsv(v) {
  if (v == null) return "";
  const s = String(v);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function formatDate(d) {
  if (!d) return "";
  try {
    return new Date(d).toLocaleString("pt-BR");
  } catch {
    return "";
  }
}

function formatBR(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "";
  return v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

router.get("/notas.csv", requireAuth, async (req, res) => {
  try {
    const filtro = {};
    if (req.query.status) filtro.status = req.query.status;
    if (req.query.dataDe || req.query.dataAte) {
      filtro.createdAt = {};
      if (req.query.dataDe) filtro.createdAt.$gte = new Date(req.query.dataDe);
      if (req.query.dataAte) filtro.createdAt.$lte = new Date(req.query.dataAte + "T23:59:59");
    }

    const notas = await Nota.find(filtro).sort({ createdAt: -1 }).limit(5000).lean();

    // Header BOM + Excel-friendly CSV
    const headers = [
      "Data", "Status", "Número", "Série", "CNPJ Prestador", "Razão Social",
      "Valor Nominal", "Valor Líquido", "Total Retido", "Qtd Retenções",
      "Tipo", "IRRF", "PIS", "COFINS", "CSLL", "ISS", "INSS",
      "Data Emissão", "Data Vencimento", "Token ExternalErp", "Motivo Erro",
    ];

    let csv = "\uFEFF"; // BOM UTF-8 pro Excel abrir com acentos
    csv += headers.join(",") + "\n";

    for (const n of notas) {
      const d = n.dados || {};
      const r = n.resumo || {};
      const rets = d.retencoesDetalhes || d.retencoes || [];
      const byNome = (nome) => {
        const x = rets.find((x) => (x.impostoNome || "").toUpperCase() === nome);
        return x ? formatBR(x.valor) : "";
      };

      const row = [
        formatDate(n.createdAt),
        n.status || "",
        r.numero || d.numeroDocumento || "",
        d.serieDocumento || "",
        r.cnpj || d.pessoaCnpjCpf || "",
        d.fornecedorNome || d.prestadorNome || "",
        formatBR(d.valorNominal),
        formatBR(d.valorLiquido),
        formatBR(r.retencoesTotal || d.valorRetidoTotal),
        String(r.retencoesQtd || rets.length || 0),
        r.lancamento || d.tipoLancamento || "",
        byNome("IRRF"),
        byNome("PIS"),
        byNome("COFINS"),
        byNome("CSLL"),
        byNome("ISS"),
        byNome("INSS"),
        formatDate(d.dataEmissao),
        formatDate(d.dataVencimento),
        n.externalErp?.tokenId || "",
        n.externalErp?.motivoErro || "",
      ];
      csv += row.map(escapeCsv).join(",") + "\n";
    }

    const filename = `notas_${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(csv);
  } catch (e) {
    res.status(500).json({ erro: e.message });
  }
});

module.exports = router;

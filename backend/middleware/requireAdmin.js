// backend/middleware/requireAdmin.js
//
// v12: Exige que o usuário autenticado tenha role="admin".
// Usa-se DEPOIS de requireAuth (que preenche req.user).
//
// Uso:
//   const requireAuth = require("./middleware/auth");
//   const requireAdmin = require("./middleware/requireAdmin");
//   router.post("/rota-perigosa", requireAuth, requireAdmin, handler);

module.exports = function requireAdmin(req, res, next) {
  if (!req.user) {
    // Não deveria acontecer se requireAuth rodou antes. Defesa em profundidade.
    return res.status(401).json({ ok: false, error: "Não autenticado" });
  }
  if (req.user.role !== "admin") {
    return res.status(403).json({
      ok: false,
      error: "Apenas administradores podem executar essa ação",
    });
  }
  next();
};

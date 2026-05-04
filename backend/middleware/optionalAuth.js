const { verify } = require("../utils/jwt");
module.exports = function optionalAuth(req,res,next){
  const h = req.headers.authorization || "";
  const m = h.match(/^Bearer (.+)$/i);
  if (!m) return next();
  try { req.user = verify(m[1]); } catch {}
  next();
};

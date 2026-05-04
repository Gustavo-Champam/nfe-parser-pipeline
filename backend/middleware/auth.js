const { verify } = require("../utils/jwt");
module.exports = function(req,res,next){
  const h = req.headers.authorization || "";
  const m = h.match(/^Bearer (.+)$/i);
  if(!m) return res.status(401).json({ ok:false, error:"Token ausente" });
  try{
    req.user = verify(m[1]);
    next();
  }catch(e){
    return res.status(401).json({ ok:false, error:"Token inválido" });
  }
};

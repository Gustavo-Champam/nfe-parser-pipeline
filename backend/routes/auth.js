// backend/routes/auth.js
const express = require("express");
const bcrypt = require("bcryptjs");
const User = require("../models/User");
const { sign } = require("../utils/jwt");
const { buildAuthUrl, exchangeCodeForTokens, getUserInfo } = require("../utils/sso");
const logger = require("../lib/logger");

const router = express.Router();

// callback do FRONT (onde cai com ?token=...)
const FRONTEND_SSO_CALLBACK =
  process.env.SSO_CALLBACK_URL || "http://localhost:8080/sso-callback.html";

// ---------- REGISTRO LOCAL ----------
router.post("/register", async (req, res) => {
  try {
    const { username, password, email, name } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ ok: false, error: "Informe username e password." });
    }

    const exists = await User.findOne({ username });
    if (exists) return res.status(409).json({ ok: false, error: "Usuário já existe." });

    const hash = await bcrypt.hash(password, 10);
    const u = await User.create({ username, email, name, password: hash });
    return res.json({ ok: true, id: u._id });
  } catch (e) {
    logger.error("Erro no /register:", { error: String(e?.message || e) });
    return res.status(500).json({ ok: false, error: "Falha ao registrar." });
  }
});

// ---------- LOGIN LOCAL ----------
router.post("/login", async (req, res) => {
  try {
    const { username, email, password } = req.body || {};
    if (!password || (!username && !email)) {
      return res.status(400).json({ ok: false, error: "Informe username ou email e password." });
    }

    const q = username ? { username } : { email };
    const u = await User.findOne(q);
    if (!u) return res.status(401).json({ ok: false, error: "Credenciais inválidas." });

    // se veio do SSO e não tem senha local
    if (!u.password) {
      return res.status(401).json({ ok: false, error: "Usuário SSO. Use login corporativo." });
    }

    const ok = await bcrypt.compare(password, u.password).catch(() => false);
    if (!ok) return res.status(401).json({ ok: false, error: "Credenciais inválidas." });

    const token = sign({ uid: String(u._id), username: u.username, role: u.role || "user" });
    return res.json({ ok: true, token, user: { id: u._id, username: u.username, email: u.email, role: u.role || "user" } });
  } catch (e) {
    logger.error("Erro no /login:", { error: String(e?.message || e) });
    return res.status(500).json({ ok: false, error: "Falha ao autenticar." });
  }
});

// ---------- SSO SSO Provider (OIDC) ----------

// 1) inicia fluxo
router.get("/sso/login", (req, res) => {
  try {
    const state = req.query.state || "";
    const url = buildAuthUrl(state);
    return res.redirect(url);
  } catch (e) {
    logger.error("Erro em /sso/login:", { error: String(e?.message || e) });
    return res.status(500).send("Falha ao iniciar login SSO.");
  }
});

// 2) callback
router.get("/sso/callback", async (req, res) => {
  try {
    const { code, state, error } = req.query || {};

    if (error) {
      logger.error("Erro retornado pelo SSO Provider:", { error: String(error?.message || error) });
      return res.status(400).send(`Erro no SSO: ${error}`);
    }
    if (!code) return res.status(400).send("Code ausente no retorno do SSO.");

    // troca code -> tokens (usa BASIC se configurado)
    const tokens = await exchangeCodeForTokens(code);
    const accessToken = tokens?.access_token;

    if (!accessToken) {
      logger.error("Tokens sem access_token:", { error: String(tokens?.message || tokens) });
      return res.status(500).send("Falha ao obter access_token do SSO.");
    }

    // pega profile
    const profile = await getUserInfo(accessToken);

    const email = profile?.email;
    const username = profile?.preferred_username || profile?.username || email;
    const name = profile?.name || profile?.given_name || username;

    if (!email) {
      logger.error("Profile sem email:", { error: String(profile?.message || profile) });
      return res.status(500).send("Perfil do SSO não contém e-mail.");
    }

    // garante usuário local
    let user = await User.findOne({ email });
    if (!user) {
      user = await User.create({
        username: username || email, // garante unique
        email,
        name,
        password: "", // SSO
      });
    }

    // JWT interno
    const jwtToken = sign({
      uid: String(user._id),
      username: user.username,
      email: user.email,
      role: user.role || "user",
      sso: true,
    });

    // redireciona pro front
    const url = new URL(FRONTEND_SSO_CALLBACK);
    url.searchParams.set("token", jwtToken);
    if (state) url.searchParams.set("state", state);

    return res.redirect(url.toString());
  } catch (e) {
    // isso aqui é o que vai te dizer o MOTIVO real em vez de “504”
    const details = e?.response?.data || e?.message || e;
    logger.error("Erro em /sso/callback:", { error: String(details?.message || details) });
    return res.status(500).send("Falha ao concluir login SSO.");
  }
});

module.exports = router;

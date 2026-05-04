// backend/utils/sso.js
const axios = require("axios");
const qs = require("qs");

const ISSUER = process.env.SSO_ISSUER || "https://oauth.id.sso.example.com";
const AUTH_URL = `${ISSUER}/oauth2/auth`;
const TOKEN_URL = `${ISSUER}/oauth2/token`;
const USERINFO_URL = `${ISSUER}/userinfo`;

const CLIENT_ID = process.env.SSO_CLIENT_ID;
const CLIENT_SECRET = process.env.SSO_CLIENT_SECRET;
const REDIRECT_URI = process.env.SSO_REDIRECT_URI;

// "post" (client_secret_post) ou "basic" (client_secret_basic)
const CLIENT_AUTH = (process.env.SSO_CLIENT_AUTH || "basic").toLowerCase();

function assertEnv() {
  const missing = [];
  if (!CLIENT_ID) missing.push("SSO_CLIENT_ID");
  if (!CLIENT_SECRET) missing.push("SSO_CLIENT_SECRET");
  if (!REDIRECT_URI) missing.push("SSO_REDIRECT_URI");
  if (missing.length) throw new Error(`Faltando env: ${missing.join(", ")}`);
}

function buildAuthUrl(state = "") {
  assertEnv();
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: "openid email profile",
  });

  if (state) params.set("state", state);
  return `${AUTH_URL}?${params.toString()}`;
}

async function exchangeCodeForTokens(code) {
  assertEnv();

  const data = {
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT_URI,
    client_id: CLIENT_ID,
  };

  const axiosConfig = {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: 15000, // evita 504 “cego”
  };

  if (CLIENT_AUTH === "basic") {
    axiosConfig.auth = { username: CLIENT_ID, password: CLIENT_SECRET };
  } else {
    data.client_secret = CLIENT_SECRET; // post
  }

  const res = await axios.post(TOKEN_URL, qs.stringify(data), axiosConfig);
  return res.data;
}

async function getUserInfo(accessToken) {
  const res = await axios.get(USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
    timeout: 15000,
  });
  return res.data;
}

module.exports = {
  buildAuthUrl,
  exchangeCodeForTokens,
  getUserInfo,
};

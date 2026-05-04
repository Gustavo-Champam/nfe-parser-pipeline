// backend/lib/externalErp/client.js
//
// Cliente HTTP do ExternalErp (OAuth + chamadas REST).
//
// CORREÇÕES:
//  1. Cache do TOKEN agora cacheia a PROMISE (não o token pronto),
//     eliminando race condition em burst de requests.
//  2. Retry com backoff exponencial em 429 / 5xx transitórios.
//  3. Timeouts explícitos em todas as chamadas.
//  4. Logs estruturados (prefixo [externalErp]) para rastreio.

const axios = require("axios");
const qs = require("qs");

const BASE = (process.env.ERP_BASE_URL || "").replace(/\/+$/, "");
const TOKEN_URL =
  process.env.ERP_TOKEN_URL ||
  BASE + (process.env.ERP_TOKEN_PATH || "/connect/token");
const INCLUSAO_URL =
  process.env.ERP_INCLUSAO_URL ||
  BASE + (process.env.ERP_INCLUSAO_PATH || "/api/Financeiro/InclusaoParcela");
const CONSULTA_URL =
  process.env.ERP_CONSULTA_URL ||
  BASE + "/api/Financeiro/ConsultarDocumento";

const REQUEST_TIMEOUT = Number(process.env.ERP_REQUEST_TIMEOUT_MS || 60000);
const TOKEN_TIMEOUT = Number(process.env.ERP_TOKEN_TIMEOUT_MS || 30000);

let cache = { token: null, exp: 0 };
let inflightToken = null;

async function requestToken() {
  const grant = (process.env.ERP_GRANT_TYPE || "password").toLowerCase();
  const clientId =
    process.env.ERP_CLIENT_ID || process.env.ERP_USERNAME || "";
  const clientSecret =
    process.env.ERP_CLIENT_SECRET || process.env.ERP_PASSWORD || "";
  const scope = process.env.ERP_SCOPE || "";

  const form =
    grant === "client_credentials"
      ? {
          grant_type: "client_credentials",
          client_id: clientId,
          client_secret: clientSecret,
          scope,
        }
      : {
          grant_type: "password",
          username: process.env.ERP_USERNAME,
          password: process.env.ERP_PASSWORD,
          client_id: clientId || undefined,
          client_secret: clientSecret || undefined,
          scope,
        };

  const { data } = await axios.post(TOKEN_URL, qs.stringify(form), {
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    timeout: TOKEN_TIMEOUT,
  });

  const tok = data?.access_token || data?.token || null;
  if (!tok) {
    const err = new Error(
      `Token OAuth vazio. Resposta: ${JSON.stringify(data)}`
    );
    err.response = { tokenUrl: TOKEN_URL, data };
    throw err;
  }

  const ttl = data?.expires_in ? Number(data.expires_in) * 1000 : 30 * 60 * 1000;
  return { token: tok, ttl };
}

async function getToken() {
  if (cache.token && Date.now() < cache.exp - 60_000) return cache.token;
  if (inflightToken) return inflightToken;

  inflightToken = (async () => {
    try {
      const { token, ttl } = await requestToken();
      cache = { token, exp: Date.now() + ttl };
      return token;
    } finally {
      inflightToken = null;
    }
  })();

  return inflightToken;
}

/**
 * Executa uma chamada axios com retry simples em 429/503/504.
 * Backoff: 500ms, 1500ms, 4500ms. Só tenta de novo se for idempotente
 * (GET) ou se o retry for explicitamente permitido.
 */
async function withRetry(fn, opts = {}) {
  const { tries = 3, allowPostRetry = false, label = "externalErp" } = opts;
  let lastErr;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = err?.response?.status;
      const retryable = status === 429 || status === 503 || status === 504;
      if (!retryable) throw err;
      if (attempt === tries - 1) break;
      // Para POST, só retenta se o chamador explicitamente permitir
      if (!allowPostRetry && fn.isPost) break;
      const delay = Math.min(500 * Math.pow(3, attempt), 10000);
      console.warn(
        `[${label}] retry em ${delay}ms (tentativa ${attempt + 1}/${tries}, status ${status})`
      );
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

async function postInclusaoParcela(payload) {
  const token = await getToken();

  const doRequest = async () =>
    axios.post(INCLUSAO_URL, payload, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: REQUEST_TIMEOUT,
    });

  try {
    const resp = await doRequest();
    return { data: resp.data, status: resp.status, url: INCLUSAO_URL };
  } catch (e) {
    // Se o token expirou no meio, zera cache e tenta de novo UMA vez.
    if (e?.response?.status === 401) {
      console.warn(
        "[externalErp] 401 em InclusaoParcela — limpando cache do token e retentando"
      );
      cache = { token: null, exp: 0 };
      const freshToken = await getToken();
      try {
        const resp = await axios.post(INCLUSAO_URL, payload, {
          headers: { Authorization: `Bearer ${freshToken}` },
          timeout: REQUEST_TIMEOUT,
        });
        return { data: resp.data, status: resp.status, url: INCLUSAO_URL };
      } catch (e2) {
        throw buildExternalErpError(e2);
      }
    }
    throw buildExternalErpError(e);
  }
}

function buildExternalErpError(e) {
  const r = e?.response || {};
  const info = {
    status: r.status || null,
    url: INCLUSAO_URL,
    base: BASE,
    tokenUrl: TOKEN_URL,
    response: typeof r.data === "string" ? r.data : r.data || null,
    message: e?.message || String(e),
  };
  const err = new Error(`ExternalErp POST falhou (${info.status || "??"})`);
  err.response = info;
  return err;
}

async function consultarDocumento(tokenId) {
  const token = await getToken();
  const url = `${CONSULTA_URL}?request.documento.tokenId=${encodeURIComponent(
    tokenId
  )}&request.documento.apenasSituacaoProcessamento=S`;

  return withRetry(
    async () => {
      const resp = await axios.get(url, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: REQUEST_TIMEOUT,
      });
      return resp.data;
    },
    { label: "externalErp-consulta" }
  );
}

/**
 * v11: Consulta documento por filtros (CNPJ + número), não só por tokenId.
 * Útil pra descobrir se uma nota foi integrada mesmo se perdermos o tokenId,
 * e pra checar status atual (se foi desbloqueada manualmente, etc).
 *
 * @param {Object} filtros
 * @param {string} filtros.pessoaCnpjCpf - CNPJ do fornecedor
 * @param {string} filtros.numeroDocumento - Número do documento
 * @param {string} [filtros.serieDocumento] - Série (opcional)
 * @param {string} [filtros.filialCnpj] - CNPJ da filial (default: ERP_EMPRESA_CNPJ)
 */
async function consultarDocumentoPorFiltros(filtros = {}) {
  const token = await getToken();
  const filialCnpj = String(
    filtros.filialCnpj ||
    process.env.ERP_FILIAL_CNPJ ||
    process.env.ERP_EMPRESA_CNPJ ||
    ""
  ).replace(/\D/g, "");

  const params = new URLSearchParams();
  if (filialCnpj) params.set("request.documento.filialCnpj", filialCnpj);
  if (filtros.pessoaCnpjCpf) {
    params.set(
      "request.documento.pessoaCnpjCpf",
      String(filtros.pessoaCnpjCpf).replace(/\D/g, "")
    );
  }
  if (filtros.numeroDocumento) {
    params.set("request.documento.numeroDocumento", String(filtros.numeroDocumento));
  }
  if (filtros.serieDocumento) {
    params.set("request.documento.serieDocumento", String(filtros.serieDocumento));
  }
  params.set("request.documento.apenasSituacaoProcessamento", "S");

  const url = `${CONSULTA_URL}?${params.toString()}`;

  return withRetry(
    async () => {
      const resp = await axios.get(url, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: REQUEST_TIMEOUT,
      });
      return resp.data;
    },
    { label: "externalErp-consulta-filtros" }
  );
}

/**
 * v12: Formata CNPJ pro formato que o endpoint de ParcelasSuspensas exige:
 *   "00.000.000/0000-00" (com máscara).
 * Aceita entrada com ou sem máscara.
 */
function formatCnpjComMascara(raw) {
  const d = String(raw || "").replace(/\D/g, "");
  if (d.length !== 14) return String(raw || "");
  return d.replace(
    /^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/,
    "$1.$2.$3/$4-$5"
  );
}

/**
 * v12: Consulta parcelas suspensas no ExternalErp (bloqueadas por validação fiscal).
 *
 * @param {Object} opts
 * @param {string} [opts.empresaCnpj] - CNPJ empresa (default: ERP_EMPRESA_CNPJ)
 * @param {string} [opts.filialCnpj]  - CNPJ filial  (default: ERP_FILIAL_CNPJ)
 * @param {string} [opts.tipoConsulta="0,1"] - "0"=CR, "1"=CP, "0,1"=ambos
 * @param {string} [opts.pessoaCnpjCpf] - filtrar por fornecedor específico
 * @param {string} [opts.vencimentoIni] - data início (ISO)
 * @param {string} [opts.vencimentoFim] - data fim (ISO)
 * @returns {Promise<{ CRESuspensos: Array, CPASuspensos: Array }>}
 */
async function consultarParcelasSuspensas(opts = {}) {
  const token = await getToken();

  const empresaCnpj = formatCnpjComMascara(
    opts.empresaCnpj || process.env.ERP_EMPRESA_CNPJ
  );
  const filialCnpj = formatCnpjComMascara(
    opts.filialCnpj || process.env.ERP_FILIAL_CNPJ || empresaCnpj
  );
  const tipoConsulta = opts.tipoConsulta || "0,1";

  const params = new URLSearchParams();
  params.set("empresaCnpj", empresaCnpj);
  params.set("filialCnpj", filialCnpj);
  params.set("tipoConsulta", tipoConsulta);
  if (opts.pessoaCnpjCpf) {
    params.set("pessoaCnpjCpf", formatCnpjComMascara(opts.pessoaCnpjCpf));
  }
  if (opts.vencimentoIni) params.set("vencimentoIni", opts.vencimentoIni);
  if (opts.vencimentoFim) params.set("vencimentoFim", opts.vencimentoFim);

  const url = `${BASE}/api/Financeiro/ConsultarParcelasSuspensas?${params.toString()}`;

  return withRetry(
    async () => {
      const resp = await axios.get(url, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: REQUEST_TIMEOUT,
      });
      // Normaliza resposta: sempre retorna arrays (nunca null)
      const data = resp.data || {};
      return {
        CRESuspensos: Array.isArray(data.CRESuspensos) ? data.CRESuspensos : [],
        CPASuspensos: Array.isArray(data.CPASuspensos) ? data.CPASuspensos : [],
      };
    },
    { label: "externalErp-parcelas-suspensas" }
  );
}

/**
 * v12: Libera parcelas suspensas no ExternalErp (desbloqueio via API).
 *
 * @param {Object} opts
 * @param {number[]} opts.numerosAP - lista de NumeroAP vindos de consultarParcelasSuspensas
 * @param {number} [opts.tipoProcessamento=1] - 1=Liberar, 2=Suspender
 * @param {string} [opts.empresaCnpj] - CNPJ empresa (sem máscara pro POST)
 * @param {string} [opts.filialCnpj]  - CNPJ filial
 * @param {string} [opts.codigoConfiguracao] - CodigoConfiguracao do ExternalErp
 *   (vem do ERP_CONF_LIBERAR_PARCELA no .env; em dúvida, deixe vazio)
 * @returns {Promise<{ CodigoRetorno, Mensagem, TokenId, ... }>}
 */
async function liberarParcelasSuspensas(opts = {}) {
  if (!Array.isArray(opts.numerosAP) || opts.numerosAP.length === 0) {
    throw new Error("numerosAP obrigatório (array não-vazio)");
  }

  const token = await getToken();

  // Aqui o POST costuma aceitar sem máscara (igual InclusaoParcela em prod).
  // Se o ExternalErp reclamar, tentamos com máscara (retry abaixo).
  const empresaRaw = String(
    opts.empresaCnpj || process.env.ERP_EMPRESA_CNPJ || ""
  ).replace(/\D/g, "");
  const filialRaw = String(
    opts.filialCnpj || process.env.ERP_FILIAL_CNPJ || empresaRaw
  ).replace(/\D/g, "");

  const body = {
    FilialCnpj: filialRaw,
    CnpjEmpresa: empresaRaw,
    NumerosAP: opts.numerosAP.map((n) => Number(n)).filter(Number.isFinite),
    CodigoConfiguracao:
      opts.codigoConfiguracao ||
      process.env.ERP_CONF_LIBERAR_PARCELA ||
      "",
    TipoProcessamento:
      typeof opts.tipoProcessamento === "number" ? opts.tipoProcessamento : 1,
  };

  const url = `${BASE}/api/Financeiro/LiberarParcelasSuspensas`;

  try {
    const resp = await axios.post(url, body, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: REQUEST_TIMEOUT,
    });
    return resp.data;
  } catch (e) {
    // Se token expirou, renova e tenta de novo
    if (e?.response?.status === 401) {
      cache = { token: null, exp: 0 };
      const fresh = await getToken();
      const resp = await axios.post(url, body, {
        headers: { Authorization: `Bearer ${fresh}` },
        timeout: REQUEST_TIMEOUT,
      });
      return resp.data;
    }
    throw buildExternalErpError(e);
  }
}

/**
 * v12: Consulta o status do processamento de liberação via TokenId.
 * Usado pra polling após liberarParcelasSuspensas().
 *
 * @param {string} tokenId - TokenId retornado por liberarParcelasSuspensas
 * @returns {Promise<{ CodigoRetorno, StatusProcessamento, ParcelasProcessadas, ... }>}
 */
async function consultarProcessamentoLiberacao(tokenId) {
  if (!tokenId) throw new Error("tokenId obrigatório");

  const token = await getToken();
  const url = `${BASE}/api/Financeiro/ConsultarParcelasLiberadasSuspensas?input.tokenId=${encodeURIComponent(
    tokenId
  )}`;

  return withRetry(
    async () => {
      const resp = await axios.get(url, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: REQUEST_TIMEOUT,
      });
      return resp.data;
    },
    { label: "externalErp-consultar-liberacao" }
  );
}

/**
 * v12: Libera parcelas e faz polling até o ExternalErp confirmar resultado.
 * Helper de alto nível — chama POST Liberar + GET polling em loop.
 *
 * @param {Object} opts - mesmos de liberarParcelasSuspensas, + polling opts
 * @param {number} [opts.maxPollingMs=15000] - timeout total do polling
 * @param {number} [opts.pollingIntervalMs=2000] - intervalo entre consultas
 * @returns {Promise<{ status: "ok"|"erro"|"timeout", tokenId, detalhe }>}
 */
async function liberarParcelasComPolling(opts = {}) {
  const maxMs = Number(opts.maxPollingMs || 15000);
  const stepMs = Number(opts.pollingIntervalMs || 2000);

  // 1) POST pra enfileirar
  const iniciado = await liberarParcelasSuspensas(opts);
  const tokenId = iniciado?.TokenId;
  if (!tokenId) {
    return {
      status: iniciado?.CodigoRetorno === 0 ? "ok" : "erro",
      tokenId: null,
      detalhe: iniciado,
    };
  }

  // 2) GET polling
  const deadline = Date.now() + maxMs;
  let ultimo = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, stepMs));
    try {
      ultimo = await consultarProcessamentoLiberacao(tokenId);
    } catch (e) {
      // se falhou o GET, tenta de novo até timeout
      continue;
    }
    const statusStr = String(ultimo?.StatusProcessamento || "").toLowerCase();
    // Status comuns: "processado", "concluido", "erro", "processando"
    if (
      ultimo?.CodigoRetorno === 0 &&
      (statusStr.includes("process") && !statusStr.includes("processando")) ||
      statusStr.includes("conclu")
    ) {
      return { status: "ok", tokenId, detalhe: ultimo };
    }
    if (statusStr.includes("erro")) {
      return { status: "erro", tokenId, detalhe: ultimo };
    }
  }

  return {
    status: "timeout",
    tokenId,
    detalhe: ultimo,
  };
}

module.exports = {
  getToken,
  postInclusaoParcela,
  consultarDocumento,
  consultarDocumentoPorFiltros,
  // v12
  consultarParcelasSuspensas,
  liberarParcelasSuspensas,
  consultarProcessamentoLiberacao,
  liberarParcelasComPolling,
  formatCnpjComMascara,
  __urls: { BASE, TOKEN_URL, INCLUSAO_URL, CONSULTA_URL },
  // exposto apenas para testes:
  _resetCache: () => {
    cache = { token: null, exp: 0 };
    inflightToken = null;
  },
};

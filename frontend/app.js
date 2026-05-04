// =============================================================================
// nfe-parser-pipeline — demo UI logic
// Plain vanilla JS, no framework, no build step.
// =============================================================================

const API = {
  parse: "/api/demo/parse",
  fixtures: "/api/demo/fixtures",
  fixtureContent: (name) => `/api/demo/fixtures/${encodeURIComponent(name)}`,
};

// ─── DOM refs ────────────────────────────────────────────────────────────────
const $dropzone = document.getElementById("dropzone");
const $fileInput = document.getElementById("file-input");
const $fixtureList = document.getElementById("fixture-list");
const $output = document.getElementById("output");
const $inputStatus = document.getElementById("input-status");
const $outputMeta = document.getElementById("output-meta");

// ─── Fixture loading ─────────────────────────────────────────────────────────
async function loadFixtures() {
  try {
    const r = await fetch(API.fixtures);
    const data = await r.json();
    renderFixtureList(data.fixtures || []);
  } catch (err) {
    $fixtureList.innerHTML =
      '<div style="color: var(--text-muted); font-size: 11px;">[ no fixtures available — start the server with `node backend/server.js` ]</div>';
  }
}

function renderFixtureList(fixtures) {
  if (!fixtures.length) {
    $fixtureList.innerHTML =
      '<div style="color: var(--text-muted); font-size: 11px;">[ no fixtures bundled ]</div>';
    return;
  }
  $fixtureList.innerHTML = fixtures
    .map((f) => {
      const formatHint = guessFormatFromFilename(f.name);
      return `
        <button class="fixture-btn" data-name="${escapeAttr(f.name)}">
          <span>${escapeHtml(f.name)}</span>
          <span class="meta">
            <span>${formatHint}</span>
            <span>${formatBytes(f.size)}</span>
            <span class="arrow">→</span>
          </span>
        </button>
      `;
    })
    .join("");

  $fixtureList.querySelectorAll(".fixture-btn").forEach((btn) => {
    btn.addEventListener("click", () => loadFixture(btn.dataset.name));
  });
}

function guessFormatFromFilename(name) {
  if (/abrasf_1/i.test(name)) return "abrasf 1.00";
  if (/abrasf_2/i.test(name)) return "abrasf 2.04";
  if (/sefaz/i.test(name)) return "nfe sefaz";
  if (/prefsp/i.test(name)) return "prefeitura sp";
  return "xml";
}

async function loadFixture(name) {
  setInputStatus(`loading ${name}...`);
  try {
    const r = await fetch(API.fixtureContent(name));
    const xml = await r.text();
    await parseXml(xml, name);
  } catch (err) {
    showError("Failed to load fixture", err.message);
  }
}

// ─── File upload (drag + click) ──────────────────────────────────────────────
$dropzone.addEventListener("click", (e) => {
  if (e.target.tagName !== "INPUT") $fileInput.click();
});

$dropzone.addEventListener("dragover", (e) => {
  e.preventDefault();
  $dropzone.classList.add("drag-over");
});

$dropzone.addEventListener("dragleave", () => {
  $dropzone.classList.remove("drag-over");
});

$dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  $dropzone.classList.remove("drag-over");
  const file = e.dataTransfer.files[0];
  if (file) handleFile(file);
});

$fileInput.addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (file) handleFile(file);
});

async function handleFile(file) {
  if (file.size > 10 * 1024 * 1024) {
    showError("File too large", "Max 10 MB allowed");
    return;
  }
  setInputStatus(`reading ${file.name}...`);
  const xml = await file.text();
  await parseXml(xml, file.name);
}

// ─── Core: send XML to /api/demo/parse ───────────────────────────────────────
async function parseXml(xml, sourceName) {
  setInputStatus(`parsing ${sourceName}...`);
  showLoading();

  try {
    const r = await fetch(API.parse, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ xml }),
    });

    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      showError(err.error || "Parse failed", err.message || `HTTP ${r.status}`);
      setInputStatus("");
      return;
    }

    const result = await r.json();
    renderResult(result, sourceName);
    setInputStatus(`✓ ${sourceName}`);
  } catch (err) {
    showError("Network error", err.message);
    setInputStatus("");
  }
}

// ─── Result rendering ────────────────────────────────────────────────────────
function renderResult(result, sourceName) {
  const { format, doc, timing } = result;
  $outputMeta.textContent = `${timing.elapsedMs}ms · ${format}`;

  const retencoes = doc.retencoes || [];
  const retTotal = retencoes.reduce((s, r) => s + Number(r.valor || 0), 0);
  const warnings = (doc._auditoria && doc._auditoria.warnings) || [];

  $output.innerHTML = `
    <div class="summary">
      <div class="summary-cell">
        <div class="key">tipo</div>
        <div class="value accent">${escapeHtml(doc.tipo || "—")}</div>
      </div>
      <div class="summary-cell">
        <div class="key">format</div>
        <div class="value dim">${escapeHtml(doc.formatoOrigem || format || "—")}</div>
      </div>
      <div class="summary-cell">
        <div class="key">numero</div>
        <div class="value">${escapeHtml(doc.numeroDocumento || "—")}</div>
      </div>
      <div class="summary-cell">
        <div class="key">cnpj prestador</div>
        <div class="value dim">${formatCnpj(doc.prestadorCnpj)}</div>
      </div>
      <div class="summary-cell">
        <div class="key">valor nominal</div>
        <div class="value">${formatBRL(doc.valorNominal)}</div>
      </div>
      <div class="summary-cell">
        <div class="key">retenções</div>
        <div class="value ${retTotal > 0 ? "warn" : "dim"}">${formatBRL(retTotal)}</div>
      </div>
      <div class="summary-cell">
        <div class="key">valor líquido</div>
        <div class="value accent">${formatBRL(doc.valorLiquido)}</div>
      </div>
      <div class="summary-cell">
        <div class="key">data emissão</div>
        <div class="value dim">${escapeHtml(doc.dataEmissao || "—")}</div>
      </div>
    </div>

    ${renderRetencoesTable(retencoes)}
    ${renderMathCheck(doc, retTotal)}
    ${renderWarnings(warnings)}

    <div class="section">
      <div class="section-title">canonical doc (raw json)</div>
      <pre class="json-block">${syntaxHighlight(stripBigFields(doc))}</pre>
    </div>
  `;
}

function renderRetencoesTable(retencoes) {
  if (!retencoes.length) {
    return `
      <div class="section">
        <div class="section-title">retenções</div>
        <div style="color: var(--text-muted); font-size: 12px; padding: 8px 0;">
          [ no retentions extracted from this document ]
        </div>
      </div>
    `;
  }

  return `
    <div class="section">
      <div class="section-title">retenções (${retencoes.length})</div>
      <table class="retentions">
        <thead>
          <tr>
            <th>imposto</th>
            <th>valor</th>
            <th>alíquota</th>
            <th>origem</th>
          </tr>
        </thead>
        <tbody>
          ${retencoes
            .map(
              (r) => `
            <tr>
              <td class="tax-name">${escapeHtml(r.impostoNome || r.impostoCodigo || "?")}</td>
              <td class="value">${formatBRL(r.valor)}</td>
              <td class="value dim">${r.aliquota ? r.aliquota + "%" : "—"}</td>
              <td class="dim">${escapeHtml(r.origem || "—")}</td>
            </tr>
          `
            )
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderMathCheck(doc, retTotal) {
  const gross = Number(doc.valorNominal || 0);
  const net = Number(doc.valorLiquido || 0);
  if (gross === 0) return "";

  const expected = gross - retTotal;
  const diff = Math.abs(expected - net);
  const ok = diff <= 0.02;

  return `
    <div class="section">
      <div class="section-title">math invariant</div>
      <div style="font-family: var(--mono); font-size: 12px; color: ${ok ? "var(--accent)" : "var(--error)"};">
        ${ok ? "✓" : "✗"} gross − retentions = net
        &nbsp;·&nbsp;
        <span style="color: var(--text-dim);">${formatBRL(gross)} − ${formatBRL(retTotal)} = ${formatBRL(expected)}</span>
        &nbsp;
        ${ok ? "" : `<span style="color: var(--error);">(declared: ${formatBRL(net)}, diff ${formatBRL(diff)})</span>`}
      </div>
    </div>
  `;
}

function renderWarnings(warnings) {
  if (!warnings.length) return "";
  return `
    <div class="warnings">
      <div class="title">audit warnings (${warnings.length})</div>
      <ul>
        ${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}
      </ul>
    </div>
  `;
}

// ─── UI helpers ──────────────────────────────────────────────────────────────
function showLoading() {
  $output.innerHTML = `
    <div class="loading">
      <div class="spinner"></div>
      <span>parsing document...</span>
    </div>
  `;
}

function showError(title, message) {
  $output.innerHTML = `
    <div class="error-banner">
      <div class="title">✗ ${escapeHtml(title)}</div>
      <div>${escapeHtml(message || "")}</div>
    </div>
    <div style="color: var(--text-muted); font-size: 11px; line-height: 1.7;">
      Make sure the backend is running:<br>
      <code style="color: var(--accent);">cd backend && npm install && node server.js</code>
    </div>
  `;
}

function setInputStatus(text) {
  $inputStatus.textContent = text;
  $inputStatus.style.color = text.startsWith("✓")
    ? "var(--accent)"
    : "var(--text-muted)";
}

// ─── Formatters ──────────────────────────────────────────────────────────────
function formatBRL(n) {
  if (n === undefined || n === null || isNaN(Number(n))) return "—";
  return Number(n).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

function formatCnpj(cnpj) {
  if (!cnpj) return "—";
  const clean = String(cnpj).replace(/\D/g, "");
  if (clean.length !== 14) return cnpj;
  return clean.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
}

function formatBytes(b) {
  if (b < 1024) return b + " B";
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + " KB";
  return (b / 1024 / 1024).toFixed(1) + " MB";
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeAttr(s) {
  return escapeHtml(s);
}

// JSON syntax highlighting (very small, ~25 lines)
function syntaxHighlight(obj) {
  let json = JSON.stringify(obj, null, 2);
  json = escapeHtml(json);
  return json.replace(
    /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(\.\d+)?([eE][+\-]?\d+)?)/g,
    (match) => {
      let cls = "n";
      if (/^"/.test(match)) {
        cls = /:$/.test(match) ? "k" : "s";
      } else if (/true|false/.test(match)) {
        cls = "b";
      } else if (/null/.test(match)) {
        cls = "nl";
      }
      return `<span class="${cls}">${match}</span>`;
    }
  );
}

// Strip the giant _rawText field from JSON view (keeps the panel readable)
function stripBigFields(doc) {
  const clone = { ...doc };
  if (clone._rawText && clone._rawText.length > 200) {
    clone._rawText = `[${clone._rawText.length} chars truncated for display]`;
  }
  return clone;
}

// ─── Boot ────────────────────────────────────────────────────────────────────
loadFixtures();

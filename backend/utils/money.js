const DIGITS_IMPLY_CENTS = String(process.env.ERP_DIGITS_IMPLY_CENTS || process.env.DIGITS_IMPLY_CENTS || "0") === "1";

function toMoney(input) {
  if (input === undefined || input === null) return 0;

  if (typeof input === "number") {
    return Number.isFinite(input) ? Math.round((input + Number.EPSILON) * 100) / 100 : 0;
  }

  let s = String(input).trim();
  s = s.replace(/\s|R\$\u00A0?|R\$/gi, ""); // remove "R$" e espaços (inclui NBSP)

  const hasComma = s.includes(",");
  const hasDot   = s.includes(".");

  if (hasComma && hasDot) {
    if (s.lastIndexOf(",") > s.lastIndexOf(".")) {
      s = s.replace(/\./g, "").replace(",", "."); // "1.234,56" -> "1234.56"
    } else {
      s = s.replace(/,/g, "");                    // "1,234.56" -> "1234.56"
    }
  } else if (hasComma) {
    s = s.replace(/\./g, "").replace(",", ".");   // "1234,56" -> "1234.56"
  }

  if (/^\d+$/.test(s)) {                          // só dígitos
    const n = parseInt(s, 10);
    return DIGITS_IMPLY_CENTS ? Math.round(n) / 100 : n;
  }

  const n = Number(s);
  return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : 0;
}

module.exports = { toMoney };

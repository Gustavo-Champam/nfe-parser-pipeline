function prune(value, depth = 3, maxStr = 4000, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value.length > maxStr ? value.slice(0, maxStr) + "..." : value;
  if (typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  if (depth <= 0) return "[Truncated]";
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, 50).map(v => prune(v, depth - 1, maxStr, seen));
  const out = {};
  for (const k of Object.keys(value).slice(0, 50)) out[k] = prune(value[k], depth - 1, maxStr, seen);
  return out;
}
function safeJson(value, depth = 3, maxStr = 4000) {
  try { return prune(value, depth, maxStr); }
  catch (_e) { try { return String(value).slice(0, maxStr); } catch { return null; } }
}
module.exports = { safeJson };

// backend/lib/logger.js
//
// Logger estruturado em JSON.
//
// Produz linhas JSON com timestamp, level, context e msg.
// Fácil de jogar pra CloudWatch/Datadog/ELK depois.
//
// Em dev (NODE_ENV != production), formata colorido pra humanos ler.

const isProd = process.env.NODE_ENV === "production";

const COLORS = {
  debug: "\x1b[90m",
  info: "\x1b[36m",
  warn: "\x1b[33m",
  error: "\x1b[31m",
  reset: "\x1b[0m",
};

function write(level, msg, context = {}) {
  const entry = {
    t: new Date().toISOString(),
    level,
    msg,
    ...context,
  };

  if (isProd) {
    process.stdout.write(JSON.stringify(entry) + "\n");
  } else {
    const c = COLORS[level] || "";
    const ctxStr = Object.keys(context).length
      ? " " + Object.entries(context).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`).join(" ")
      : "";
    process.stdout.write(`${c}[${level}]${COLORS.reset} ${msg}${ctxStr}\n`);
  }
}

function child(context) {
  return {
    debug: (msg, c = {}) => write("debug", msg, { ...context, ...c }),
    info: (msg, c = {}) => write("info", msg, { ...context, ...c }),
    warn: (msg, c = {}) => write("warn", msg, { ...context, ...c }),
    error: (msg, c = {}) => write("error", msg, { ...context, ...c }),
  };
}

module.exports = {
  debug: (msg, c) => write("debug", msg, c),
  info: (msg, c) => write("info", msg, c),
  warn: (msg, c) => write("warn", msg, c),
  error: (msg, c) => write("error", msg, c),
  child,
};

// Settings come from environment variables and a few command-line flags.
// Secrets (the consumer key and secret) come from the environment only and are never printed.

export const WRITE_GROUPS = ["orders", "stock", "prices", "refunds", "gateway-refunds"];
export const CONFIRM_MODES = ["elicit", "token"];

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export class ConfigError extends Error {}

/** Parse command-line flags. Secrets are not accepted as flags, so they never land in shell history. */
export function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let value;
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq !== -1) [arg, value] = [arg.slice(0, eq), arg.slice(eq + 1)];
    const takeValue = () => {
      if (value !== undefined) return value;
      const next = argv[++i];
      if (next === undefined || next.startsWith("--")) throw new ConfigError(`Missing value for ${arg}`);
      return next;
    };
    const noValue = () => {
      if (value !== undefined) throw new ConfigError(`${arg} does not take a value`);
      return true;
    };
    switch (arg) {
      case "--help": case "-h": opts.help = noValue(); break;
      case "--version": case "-v": opts.version = noValue(); break;
      case "--check": opts.check = noValue(); break;
      case "--show-customer-data": opts.showCustomerData = noValue(); break;
      case "--allow-writes": opts.allowWrites = takeValue(); break;
      case "--confirm-mode": opts.confirmMode = takeValue(); break;
      case "--consumer-key": case "--consumer-secret": case "--key": case "--secret":
        throw new ConfigError(`${arg} is not supported: set WOO_CONSUMER_KEY and WOO_CONSUMER_SECRET in the environment instead`);
      default: throw new ConfigError(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

/** Turn a comma-separated list such as "stock,prices" into a set of write groups. */
export function parseWriteGroups(text) {
  const groups = new Set();
  for (const part of String(text ?? "").split(",")) {
    const name = part.trim().toLowerCase();
    if (!name || name === "none") continue;
    if (!WRITE_GROUPS.includes(name)) throw new ConfigError(`Unknown write group "${part.trim()}". Use one or more of: ${WRITE_GROUPS.join(", ")}`);
    groups.add(name);
  }
  // Sending money back through the gateway is a kind of refund, so it needs the refund tool.
  if (groups.has("gateway-refunds")) groups.add("refunds");
  return groups;
}

/** Check the store address. HTTPS is required, because the keys travel in an Authorization header. */
export function checkUrl(text) {
  if (!text || !String(text).trim()) throw new ConfigError("WOO_URL is not set. Set it to your store address, for example https://shop.example.com");
  let url;
  try {
    url = new URL(String(text).trim());
  } catch {
    throw new ConfigError("WOO_URL is not a valid address. Use the full address, for example https://shop.example.com");
  }
  if (url.username || url.password) throw new ConfigError("WOO_URL must not contain a user name or password");
  if (url.search || url.hash) throw new ConfigError("WOO_URL must not contain a query string or #fragment");
  if (url.protocol === "http:" && !LOCAL_HOSTS.has(url.hostname)) {
    throw new ConfigError("WOO_URL must use https:// (plain http:// is allowed only for localhost)");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ConfigError("WOO_URL must start with https://");
  const base = url.href.replace(/\/+$/, "");
  return `${base}/wp-json/wc/v3`;
}

function flag(text) {
  return /^(1|true|yes|on)$/i.test(String(text ?? "").trim());
}

function positiveInt(text, name, fallback, max) {
  if (text === undefined || text === "") return fallback;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new ConfigError(`${name} must be a whole number from 1 to ${max}`);
  return n;
}

/** Build the full configuration. Throws ConfigError with a message that never contains a secret. */
export function loadConfig(env = process.env, opts = {}) {
  const apiBase = checkUrl(env.WOO_URL);
  const key = String(env.WOO_CONSUMER_KEY ?? "").trim();
  const secret = String(env.WOO_CONSUMER_SECRET ?? "").trim();
  if (!key || !secret) throw new ConfigError("WOO_CONSUMER_KEY and WOO_CONSUMER_SECRET must both be set (create them in WooCommerce > Settings > Advanced > REST API)");

  const writes = parseWriteGroups(opts.allowWrites ?? env.WOO_ALLOW_WRITES);
  const confirmMode = String(opts.confirmMode ?? env.WOO_CONFIRM_MODE ?? "elicit").trim().toLowerCase();
  if (!CONFIRM_MODES.includes(confirmMode)) throw new ConfigError(`Confirm mode must be one of: ${CONFIRM_MODES.join(", ")}`);
  // With tokens the model could approve its own change. Money must never move on that basis.
  if (confirmMode === "token" && writes.has("gateway-refunds")) {
    throw new ConfigError("gateway-refunds cannot be used with --confirm-mode=token: refunds through the payment gateway need an approval prompt from the MCP client (elicitation)");
  }

  return {
    apiBase,
    key,
    secret,
    writes,
    confirmMode,
    showCustomerData: opts.showCustomerData === true || flag(env.WOO_SHOW_CUSTOMER_DATA),
    timeoutMs: positiveInt(env.WOO_TIMEOUT_MS, "WOO_TIMEOUT_MS", 15000, 120000),
    maxCallsPerMinute: positiveInt(env.WOO_MAX_CALLS_PER_MINUTE, "WOO_MAX_CALLS_PER_MINUTE", 60, 1000),
  };
}

/** A short description of the settings that is safe to print: no key, no secret. */
export function describe(config) {
  return [
    `Store API: ${config.apiBase}`,
    `Writes enabled: ${config.writes.size ? [...config.writes].join(", ") : "none (read-only)"}`,
    `Confirmation: ${config.confirmMode === "elicit" ? "asks the user through the MCP client" : "asks the user through the MCP client; confirmation token only for clients that cannot ask (weaker)"}`,
    `Customer data: ${config.showCustomerData ? "shown" : "hidden"}`,
  ].join("\n");
}

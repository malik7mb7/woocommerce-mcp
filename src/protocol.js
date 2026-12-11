// MCP over stdio: newline-delimited JSON-RPC 2.0. Zero dependencies.
// Dual-era: answers the stateless 2026-07-28 revision (per-request _meta, server/discover,
// multi round-trip requests) and the older initialize handshake (2025-11-25 and before).

import { NAME, VERSION } from "./version.js";
import { ProtocolError } from "./app.js";

export const MODERN_VERSIONS = ["2026-07-28"];
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
export const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CAPS = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER = "io.modelcontextprotocol/serverInfo";

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const UNSUPPORTED_VERSION = -32022;

const MAX_LINE_BYTES = 1024 * 1024;
const ELICIT_TIMEOUT_MS = 10 * 60 * 1000;

const SERVER_INFO = { name: NAME, version: VERSION };

/** True when the client said it can show a form to the user (elicitation, form mode). */
export function supportsFormElicitation(capabilities) {
  const e = capabilities?.elicitation;
  if (!e || typeof e !== "object") return false;
  return Boolean(e.form) || !e.url; // An empty object means form mode (2025-11-25).
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * One connection. `send(message)` writes one JSON-RPC message. Feed incoming lines to `receive(line)`.
 */
export function createSession({ app, instructions = "", send, log = () => {} }) {
  const scrub = app.scrub ?? ((text) => String(text));
  let legacy = null; // { version, capabilities } after initialize
  let nextId = 1;
  const pending = new Map(); // our request id -> { resolve, reject, timer }

  const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
  const error = (id, code, message, data) => send({ jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } });

  /** Ask the client something (legacy era only: server-to-client requests). */
  function request(method, params) {
    const id = `srv-${nextId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("no answer from the client"));
      }, ELICIT_TIMEOUT_MS);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });
      send({ jsonrpc: "2.0", id, method, params });
    });
  }

  function handleResponse(message) {
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(String(message.error.message ?? "client error").slice(0, 200)));
    else waiter.resolve(message.result);
  }

  function modernResult(result, cacheable) {
    const out = { resultType: "complete", ...result, _meta: { [META_SERVER]: SERVER_INFO } };
    if (cacheable) Object.assign(out, { ttlMs: 300000, cacheScope: "private" });
    return out;
  }

  async function toolsCall(params, call) {
    if (!isObject(params) || typeof params.name !== "string") throw new ProtocolError(INVALID_PARAMS, "tools/call needs a tool name");
    if (params.arguments !== undefined && !isObject(params.arguments)) throw new ProtocolError(INVALID_PARAMS, "tools/call arguments must be an object");
    return app.callTool(params.name, params.arguments ?? {}, call);
  }

  async function handleModern(id, method, params, meta) {
    const version = meta[META_VERSION];
    if (!MODERN_VERSIONS.includes(version)) {
      return error(id, UNSUPPORTED_VERSION, "Unsupported protocol version", { supported: SUPPORTED_VERSIONS, requested: String(version).slice(0, 40) });
    }
    if (!isObject(meta[META_CAPS])) return error(id, INVALID_PARAMS, `Missing ${META_CAPS} in _meta. Send it on every request (an empty object is fine).`);
    const capabilities = meta[META_CAPS];
    switch (method) {
      case "server/discover":
        return reply(id, modernResult({ supportedVersions: SUPPORTED_VERSIONS, capabilities: { tools: {} }, instructions }, true));
      case "tools/list":
        return reply(id, modernResult({ tools: app.listTools() }, true));
      case "tools/call": {
        const result = await toolsCall(params, {
          era: "modern",
          elicitation: supportsFormElicitation(capabilities),
          requestState: params.requestState,
          inputResponses: isObject(params.inputResponses) ? params.inputResponses : undefined,
        });
        if (result.inputRequired) {
          return reply(id, { resultType: "input_required", ...result.inputRequired, _meta: { [META_SERVER]: SERVER_INFO } });
        }
        return reply(id, modernResult(result, false));
      }
      default:
        return error(id, METHOD_NOT_FOUND, `Method not found: ${String(method).slice(0, 80)}`);
    }
  }

  async function handleLegacy(id, method, params) {
    switch (method) {
      case "ping":
        return reply(id, {});
      case "tools/list":
        return reply(id, { tools: app.listTools() });
      case "tools/call": {
        const result = await toolsCall(params, {
          era: "legacy",
          // Elicitation exists since 2025-06-18; the "mode" field since 2025-11-25.
          elicitation: legacy.version >= "2025-06-18" && supportsFormElicitation(legacy.capabilities),
          omitMode: legacy.version < "2025-11-25",
          elicit: (elicitParams) => request("elicitation/create", elicitParams),
        });
        return reply(id, result);
      }
      default:
        return error(id, METHOD_NOT_FOUND, `Method not found: ${String(method).slice(0, 80)}`);
    }
  }

  function initialize(id, params) {
    const asked = params.protocolVersion;
    const version = LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0];
    legacy = { version, capabilities: isObject(params.capabilities) ? params.capabilities : {} };
    return reply(id, { protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions });
  }

  async function handleRequest(message) {
    const { id, method } = message;
    const params = message.params === undefined ? {} : message.params;
    if (!isObject(params)) return error(id, INVALID_PARAMS, "params must be an object");
    const meta = isObject(params._meta) ? params._meta : {};
    try {
      if (method === "initialize") return initialize(id, params);
      if (meta[META_VERSION] !== undefined) return await handleModern(id, method, params, meta);
      if (legacy) return await handleLegacy(id, method, params);
      if (method === "ping") return reply(id, {});
      return error(id, INVALID_PARAMS, `Missing ${META_VERSION} in _meta. Send it on every request (protocol ${MODERN_VERSIONS[0]}), or call initialize first.`, { supported: SUPPORTED_VERSIONS });
    } catch (e) {
      if (e instanceof ProtocolError) return error(id, e.code, e.message, e.data);
      log(`[woocommerce-mcp] internal error in ${String(method).slice(0, 40)}: ${scrub(String(e?.message ?? e)).slice(0, 200)}`);
      return error(id, INTERNAL_ERROR, "Internal error");
    }
  }

  /** Handle one line of input. Returns a promise that settles when the message is handled. */
  async function receive(line) {
    if (!line.trim()) return;
    if (Buffer.byteLength(line) > MAX_LINE_BYTES) return error(null, INVALID_REQUEST, "Message too large");
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return error(null, PARSE_ERROR, "Parse error");
    }
    if (!isObject(message) || message.jsonrpc !== "2.0") return error(isObject(message) && "id" in message ? message.id : null, INVALID_REQUEST, "Invalid request");
    const hasId = "id" in message && (typeof message.id === "string" || typeof message.id === "number");
    if (typeof message.method === "string") {
      if (!hasId) return; // A notification (initialized, cancelled): nothing to answer.
      return handleRequest(message);
    }
    if (hasId && ("result" in message || "error" in message)) return handleResponse(message);
    return error(hasId ? message.id : null, INVALID_REQUEST, "Invalid request");
  }

  function close() {
    for (const [id, waiter] of pending) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("connection closed"));
      pending.delete(id);
    }
  }

  return { receive, close };
}

/** Run a session over a pair of streams (stdin/stdout by default). Resolves when input ends. */
export function serveStdio({ app, instructions, input = process.stdin, output = process.stdout, log }) {
  const send = (message) => output.write(JSON.stringify(message) + "\n");
  const session = createSession({ app, instructions, send, log });
  return new Promise((resolve) => {
    let buffer = "";
    let discarding = false; // after an oversized line, skip everything up to the next newline
    const inflight = new Set();
    input.setEncoding?.("utf8");
    input.on("data", (chunk) => {
      buffer += chunk;
      if (discarding) {
        const end = buffer.indexOf("\n");
        if (end === -1) {
          buffer = "";
          return;
        }
        buffer = buffer.slice(end + 1);
        discarding = false;
      }
      let index;
      while ((index = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, index).replace(/\r$/, "");
        buffer = buffer.slice(index + 1);
        const task = session.receive(line).catch(() => {});
        inflight.add(task);
        task.finally(() => inflight.delete(task));
      }
      if (Buffer.byteLength(buffer) > MAX_LINE_BYTES) {
        buffer = "";
        discarding = true;
        send({ jsonrpc: "2.0", id: null, error: { code: INVALID_REQUEST, message: "Message too large" } });
      }
    });
    input.on("end", async () => {
      if (buffer.trim() && !discarding) inflight.add(session.receive(buffer).catch(() => {}));
      session.close(); // Questions to the client can no longer be answered.
      await Promise.allSettled([...inflight]);
      resolve();
    });
  });
}

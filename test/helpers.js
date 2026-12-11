import { fileURLToPath } from "node:url";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createSession } from "../src/protocol.js";
import { createClient } from "../src/woo.js";
import { startFakeWoo, TEST_KEY, TEST_SECRET } from "./fake-woo.js";

export const root = fileURLToPath(new URL("..", import.meta.url));
export { TEST_KEY, TEST_SECRET };

/** A fake store plus an app wired to it. Options: writes, showCustomerData, confirmMode, env, fake. */
export async function setup(t, { writes = "", showCustomerData = false, confirmMode, env = {}, fake: fakeOptions, now } = {}) {
  const fake = await startFakeWoo(fakeOptions);
  t.after(() => fake.close());
  const config = loadConfig({
    WOO_URL: fake.url,
    WOO_CONSUMER_KEY: TEST_KEY,
    WOO_CONSUMER_SECRET: TEST_SECRET,
    WOO_ALLOW_WRITES: writes,
    WOO_SHOW_CUSTOMER_DATA: showCustomerData ? "1" : "",
    ...(confirmMode ? { WOO_CONFIRM_MODE: confirmMode } : {}),
    ...env,
  });
  const woo = createClient(config);
  const logs = [];
  const app = createApp({ config, woo, log: (line) => logs.push(line), ...(now ? { now } : {}) });
  return { fake, app, config, logs };
}

/**
 * An in-memory MCP client talking to a session.
 * onRequest(message) answers server-to-client requests (legacy elicitation).
 */
export function client(app, { onRequest, instructions = "test" } = {}) {
  const waiting = new Map();
  const sent = [];
  let nextId = 1;
  let session;
  const send = (message) => {
    sent.push(message);
    if (message.method && message.id !== undefined) {
      Promise.resolve(onRequest ? onRequest(message) : { action: "cancel" }).then((result) =>
        session.receive(JSON.stringify({ jsonrpc: "2.0", id: message.id, result })),
      );
      return;
    }
    const w = waiting.get(message.id);
    if (w) {
      waiting.delete(message.id);
      w(message);
    }
  };
  session = createSession({ app, instructions, send });
  const raw = (line) => session.receive(line);
  function request(method, params) {
    const id = nextId++;
    return new Promise((resolve) => {
      waiting.set(id, resolve);
      session.receive(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }));
    });
  }
  return { request, raw, sent, session };
}

export const META_VERSION = "io.modelcontextprotocol/protocolVersion";
export const META_CAPS = "io.modelcontextprotocol/clientCapabilities";

/** A client that speaks the stateless 2026-07-28 revision. */
export function modernClient(app, { elicitation = true, version = "2026-07-28" } = {}) {
  const c = client(app);
  const meta = () => ({ [META_VERSION]: version, [META_CAPS]: elicitation ? { elicitation: { form: {} } } : {}, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" } });
  return {
    ...c,
    call: (method, params = {}) => c.request(method, { ...params, _meta: meta() }),
    tool: async (name, args = {}, extra = {}) => (await c.request("tools/call", { name, arguments: args, ...extra, _meta: meta() })),
  };
}

/** A client that uses the legacy initialize handshake. answer(message) decides elicitation results. */
export async function legacyClient(app, { elicitation = true, version = "2025-11-25", answer } = {}) {
  const c = client(app, { onRequest: answer });
  const init = await c.request("initialize", { protocolVersion: version, capabilities: elicitation ? { elicitation: {} } : {}, clientInfo: { name: "test", version: "1" } });
  await c.raw(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
  return { ...c, init, tool: (name, args = {}) => c.request("tools/call", { name, arguments: args }) };
}

/** The JSON a tool call returned, whichever era. */
export const data = (response) => response.result?.structuredContent;
export const text = (response) => response.result?.content?.map((c) => c.text).join("\n") ?? "";

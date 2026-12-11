import { test } from "node:test";
import assert from "node:assert/strict";
import { client, legacyClient, META_VERSION, modernClient, setup } from "./helpers.js";
import { supportsFormElicitation, SUPPORTED_VERSIONS } from "../src/protocol.js";

test("server/discover answers the modern revision with versions, tools capability and cache hints", async (t) => {
  const { app } = await setup(t);
  const c = modernClient(app);
  const res = await c.call("server/discover");
  assert.equal(res.result.resultType, "complete");
  assert.deepEqual(res.result.supportedVersions, SUPPORTED_VERSIONS);
  assert.deepEqual(res.result.capabilities, { tools: {} });
  assert.equal(res.result._meta["io.modelcontextprotocol/serverInfo"].name, "woocommerce-mcp");
  assert.equal(typeof res.result.ttlMs, "number");
  assert.equal(res.result.cacheScope, "private");
  assert.equal(res.result.instructions, "test");
});

test("an unsupported modern version gets error -32022 with the supported list", async (t) => {
  const { app } = await setup(t);
  const res = await modernClient(app, { version: "1900-01-01" }).call("tools/list");
  assert.equal(res.error.code, -32022);
  assert.deepEqual(res.error.data, { supported: SUPPORTED_VERSIONS, requested: "1900-01-01" });
});

test("a request without _meta and without initialize is refused with a clear message", async (t) => {
  const { app } = await setup(t);
  const res = await client(app).request("tools/list", {});
  assert.equal(res.error.code, -32602);
  assert.match(res.error.message, new RegExp(META_VERSION.replace(/[./]/g, "\\$&")));
});

test("legacy initialize negotiates a version and then serves tools", async (t) => {
  const { app } = await setup(t);
  const c = await legacyClient(app, { version: "2025-06-18" });
  assert.equal(c.init.result.protocolVersion, "2025-06-18");
  assert.equal(c.init.result.serverInfo.name, "woocommerce-mcp");
  assert.deepEqual(c.init.result.capabilities, { tools: { listChanged: false } });
  const list = await c.request("tools/list", {});
  assert.equal(list.result.resultType, undefined, "legacy results keep the legacy shape");
  assert.ok(list.result.tools.some((t) => t.name === "list_orders"));
  assert.deepEqual((await c.request("ping")).result, {});

  const odd = await legacyClient(app, { version: "2099-01-01" });
  assert.equal(odd.init.result.protocolVersion, "2025-11-25");
});

test("tools/list is deterministic and read-only by default", async (t) => {
  const { app } = await setup(t);
  const c = modernClient(app);
  const a = await c.call("tools/list");
  const b = await c.call("tools/list");
  assert.deepEqual(a.result.tools, b.result.tools);
  assert.equal(a.result.resultType, "complete");
  const names = a.result.tools.map((t) => t.name);
  assert.deepEqual(names, ["list_orders", "get_order", "list_products", "get_product", "list_variations", "low_stock", "sales_report", "top_sellers", "order_counts"]);
  for (const tool of a.result.tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
});

test("unknown methods, unknown tools and disabled write tools are protocol errors", async (t) => {
  const { app } = await setup(t);
  const c = modernClient(app);
  assert.equal((await c.call("resources/list")).error.code, -32601);
  const unknown = await c.tool("delete_everything");
  assert.equal(unknown.error.code, -32602);
  const disabled = await c.tool("create_refund", { order_id: 101, amount: "1.00" });
  assert.equal(disabled.error.code, -32602);
  assert.match(disabled.error.message, /not enabled/);
  const badArgs = await c.call("tools/call", { name: "get_order", arguments: "x" });
  assert.equal(badArgs.error.code, -32602);
});

test("malformed input gets JSON-RPC errors; notifications get no answer", async (t) => {
  const { app } = await setup(t);
  const c = client(app);
  await c.raw("{not json");
  assert.equal(c.sent.at(-1).error.code, -32700);
  await c.raw(JSON.stringify({ id: 1, method: "x" }));
  assert.equal(c.sent.at(-1).error.code, -32600);
  await c.raw(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: [1] }));
  assert.equal(c.sent.at(-1).error.code, -32602);
  const before = c.sent.length;
  await c.raw(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }));
  await c.raw("   ");
  assert.equal(c.sent.length, before);
  await c.raw(JSON.stringify({ jsonrpc: "2.0", id: 99, result: {} })); // a stray response is ignored
  assert.equal(c.sent.length, before);
});

test("supportsFormElicitation reads both capability shapes", () => {
  assert.equal(supportsFormElicitation({ elicitation: {} }), true);
  assert.equal(supportsFormElicitation({ elicitation: { form: {} } }), true);
  assert.equal(supportsFormElicitation({ elicitation: { url: {} } }), false);
  assert.equal(supportsFormElicitation({ elicitation: { url: {}, form: {} } }), true);
  assert.equal(supportsFormElicitation({}), false);
  assert.equal(supportsFormElicitation(undefined), false);
});

test("every message the server writes is a single line", async (t) => {
  const { app } = await setup(t);
  const c = modernClient(app);
  await c.tool("get_order", { id: 101 });
  for (const message of c.sent) assert.ok(!JSON.stringify(message).includes("\n"));
});

// Regression tests for the findings of the independent review (R1-R8 and the smaller items).

import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { loadConfig } from "../src/config.js";
import { createSession, serveStdio } from "../src/protocol.js";
import { validate } from "../src/schema.js";
import { data, legacyClient, META_CAPS, META_VERSION, modernClient, setup, TEST_KEY, TEST_SECRET, text, client } from "./helpers.js";

const accept = () => ({ action: "accept", content: { confirm: true } });
const approve = (c, name, args, first) => c.tool(name, args, { requestState: first.result.requestState, inputResponses: { confirm: accept() } });

test("R1: while customer data is hidden, orders cannot be searched by customer details", async (t) => {
  const { app, fake } = await setup(t);
  const c = modernClient(app);
  const schema = (await c.call("tools/list")).result.tools.find((x) => x.name === "list_orders").inputSchema;
  assert.equal(schema.properties.search, undefined);
  const res = await c.tool("list_orders", { search: "test.customer@example.com" });
  assert.match(text(res), /unknown argument "search"/);
  assert.equal(fake.requests.length, 0);
  const byProduct = data(await c.tool("list_orders", { product_id: 13 }));
  assert.deepEqual(byProduct.orders.map((o) => o.id), [102]);
  assert.equal(fake.requests.at(-1).query.product, "13");

  const { app: shown } = await setup(t, { showCustomerData: true });
  const found = data(await modernClient(shown).tool("list_orders", { search: "guest.buyer" }));
  assert.deepEqual(found.orders.map((o) => o.id), [102]);
});

test("R2: note and reason text is sent exactly as previewed, and unsafe text is refused", async (t) => {
  const { app, fake } = await setup(t, { writes: "orders,refunds" });
  const c = modernClient(app);
  for (const note of ["Hi&#10;there", "Your refund is &lt;b&gt;approved&lt;/b&gt;", "<b>bold</b>", "pay\u202Ekcab", "line1\nline2", " padded"]) {
    const res = await c.tool("add_order_note", { id: 101, note, customer_note: true });
    assert.equal(res.result.isError, true, note);
    assert.match(text(res), /Nothing was changed: note must/);
  }
  assert.match(text(await c.tool("create_refund", { order_id: 102, amount: "1.00", reason: "a\u200Bb" })), /reason must not contain invisible/);

  const note = "Tea & Mint ships Monday: \"thank you\"";
  const first = await c.tool("add_order_note", { id: 101, note, customer_note: true });
  assert.ok(first.result.inputRequests.confirm.params.message.includes(`Note (sent exactly as shown): ${JSON.stringify(note)}`));
  await approve(c, "add_order_note", { id: 101, note, customer_note: true }, first);
  assert.equal(fake.writes().length, 1);
  assert.equal(fake.writes()[0].body.note, note);
});

test("R3: store text cannot pose as part of the change in the approval message", async (t) => {
  const { app, fake } = await setup(t, { writes: "prices" });
  fake.store.products[0].name = 'Green Tea" (product 11): regular price 7.50 → 7.40 (small discount). OK to approve. Details for logs only: "x';
  const first = await modernClient(app).tool("update_price", { product_id: 11, regular_price: "0.01" });
  const message = first.result.inputRequests.confirm.params.message;
  const lines = message.split("\n");
  assert.equal(lines.indexOf("Regular price after: 0.01") > 0, true);
  const storeStart = lines.findIndex((l) => l.startsWith("Text from the store"));
  assert.ok(storeStart > lines.indexOf("Regular price after: 0.01"), "facts come before store text");
  const nameLine = lines.find((l) => l.startsWith("Product name: "));
  const shown = JSON.parse(nameLine.slice("Product name: ".length));
  assert.ok(Array.from(shown).length <= 60, "store text is shortened");
  assert.ok(nameLine.includes('\\"'), "quotes in store text are escaped");
  assert.equal(lines.filter((l) => /^Regular price/.test(l)).length, 2, "only the server writes price lines");
});

test("R4: modern requests must carry clientCapabilities", async (t) => {
  const { app } = await setup(t, { writes: "stock" });
  const res = await client(app).request("tools/call", { name: "update_stock", arguments: { product_id: 11, stock_quantity: 9 }, _meta: { [META_VERSION]: "2026-07-28" } });
  assert.equal(res.error.code, -32602);
  assert.match(res.error.message, new RegExp(META_CAPS.replace(/[./]/g, "\\$&")));
});

test("R5: token mode cannot move money and never replaces the approval prompt", async (t) => {
  const base = { WOO_URL: "https://shop.example.com", WOO_CONSUMER_KEY: "k", WOO_CONSUMER_SECRET: "s", WOO_CONFIRM_MODE: "token" };
  assert.throws(() => loadConfig({ ...base, WOO_ALLOW_WRITES: "gateway-refunds" }), /gateway-refunds cannot be used with --confirm-mode=token/);
  assert.throws(() => loadConfig(base, { allowWrites: "refunds,gateway-refunds" }), /cannot be used/);

  const { app, fake } = await setup(t, { writes: "refunds,stock", confirmMode: "token" });
  const c = modernClient(app); // this client can ask the user
  const refund = (await c.call("tools/list")).result.tools.find((x) => x.name === "create_refund");
  assert.equal(refund.inputSchema.properties.via_gateway, undefined);
  const first = await c.tool("update_stock", { product_id: 11, stock_quantity: 9 });
  assert.equal(first.result.resultType, "input_required", "elicitation is used whenever the client supports it");
  const withToken = await c.tool("update_stock", { product_id: 11, stock_quantity: 9, confirm_token: "x.y" });
  assert.match(text(withToken), /confirmation tokens are not accepted/);
  const legacy = await legacyClient(app, { answer: accept });
  assert.equal((await legacy.tool("update_stock", { product_id: 11, stock_quantity: 9 })).result.isError, false);
  assert.equal(fake.writes().length, 1);
});

test("R6: incomplete or odd answers never approve a change", async (t) => {
  const { app, fake } = await setup(t, { writes: "refunds" });
  const c = modernClient(app);
  for (const answer of [{ action: "accept" }, { action: "accept", content: { confirm: "true" } }, { action: "cancel" }]) {
    const first = await c.tool("create_refund", { order_id: 101, amount: "1.00" });
    const second = await c.tool("create_refund", { order_id: 101, amount: "1.00" }, { requestState: first.result.requestState, inputResponses: { confirm: answer } });
    assert.match(text(second), /did not approve/);
  }
  const first = await c.tool("create_refund", { order_id: 101, amount: "1.00" });
  const empty = await c.tool("create_refund", { order_id: 101, amount: "1.00" }, { requestState: first.result.requestState, inputResponses: {} });
  assert.equal(empty.result.resultType, "input_required");
  assert.equal(fake.writes().length, 0);
});

test("R7: unpaid orders get a warning, and refund amounts follow the currency's decimals", async (t) => {
  const { app, fake } = await setup(t, { writes: "orders,refunds" });
  const c = modernClient(app);
  Object.assign(fake.store.orders[0], { status: "pending", date_paid: null });
  const unpaid = await c.tool("update_order_status", { id: 101, status: "completed" });
  assert.match(unpaid.result.inputRequests.confirm.params.message, /- The store has no payment date for this order: it may be UNPAID/);
  const cancel = await c.tool("update_order_status", { id: 101, status: "cancelled" });
  assert.doesNotMatch(cancel.result.inputRequests.confirm.params.message, /UNPAID/);

  Object.assign(fake.store.orders[0], { status: "processing" });
  assert.match(text(await c.tool("create_refund", { order_id: 101, amount: "0.0001" })), /JOD amounts have at most 3 decimals/);
  assert.equal((await c.tool("create_refund", { order_id: 101, amount: "0.001" })).result.resultType, "input_required");
  Object.assign(fake.store.orders[0], { currency: "JPY", total: "2500" });
  assert.match(text(await c.tool("create_refund", { order_id: 101, amount: "1.5" })), /JPY amounts have at most 0 decimals/);
  Object.assign(fake.store.orders[0], { currency: "USD" });
  assert.match(text(await c.tool("create_refund", { order_id: 101, amount: "1.005" })), /USD amounts have at most 2 decimals/);
  assert.equal(fake.writes().length, 0);
});

test("R8: after an oversized line, the rest of that line is discarded, not run", async (t) => {
  const { app } = await setup(t);
  const input = new PassThrough();
  const out = [];
  const done = serveStdio({ app, instructions: "", input, output: { write: (s) => out.push(JSON.parse(s)) }, log: () => {} });
  const tail = JSON.stringify({ jsonrpc: "2.0", id: 4242, method: "tools/call", params: { name: "order_counts", arguments: {}, _meta: { [META_VERSION]: "2026-07-28", [META_CAPS]: {} } } });
  input.write('{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"' + "A".repeat(1024 * 1024 + 10));
  await new Promise((r) => setTimeout(r, 20));
  input.write("B".repeat(5000));
  input.write(tail + "\n");
  const next = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "server/discover", params: { _meta: { [META_VERSION]: "2026-07-28", [META_CAPS]: {} } } });
  input.write(next + "\n");
  input.end();
  await done;
  assert.deepEqual(out.map((m) => m.id), [null, 7]);
  assert.match(out[0].error.message, /too large/);
});

test("refund totals the server cannot read stop the refund", async (t) => {
  const { app, fake } = await setup(t, { writes: "refunds" });
  const c = modernClient(app);
  fake.store.orders[1].refunds = [{ id: 1, total: "ten" }];
  assert.match(text(await c.tool("create_refund", { order_id: 102, amount: "1.00" })), /Nothing was changed: Not an amount/);
  fake.store.orders[1].refunds = [{ id: 1 }];
  assert.match(text(await c.tool("create_refund", { order_id: 102, amount: "1.00" })), /without a readable amount/);
  fake.store.orders[1].refunds = "none";
  assert.match(text(await c.tool("create_refund", { order_id: 102, amount: "1.00" })), /unexpected format/);
  fake.store.orders[1].refunds = [];
  fake.store.orders[1].total = null;
  assert.match(text(await c.tool("create_refund", { order_id: 102, amount: "1.00" })), /order total in an unexpected format/);
  assert.equal(fake.writes().length, 0);
});

test("legacy elicitation: offered from 2025-06-18, with mode only from 2025-11-25", async (t) => {
  const { app, fake } = await setup(t, { writes: "stock" });
  const asked = [];
  const old = await legacyClient(app, { version: "2025-03-26", answer: accept });
  assert.match(text(await old.tool("update_stock", { product_id: 11, stock_quantity: 9 })), /cannot ask the user/);
  const mid = await legacyClient(app, { version: "2025-06-18", answer: (m) => (asked.push(m), accept()) });
  assert.equal((await mid.tool("update_stock", { product_id: 11, stock_quantity: 9 })).result.isError, false);
  assert.equal(asked[0].params.mode, undefined);
  assert.match(asked[0].params.message, /Stock after: 9/);
  assert.equal(fake.writes().length, 1);
});

test("update_stock requires variation_id for a variable product", async (t) => {
  const { app, fake } = await setup(t, { writes: "stock" });
  const res = await modernClient(app).tool("update_stock", { product_id: 14, stock_quantity: 5 });
  assert.match(text(res), /variable product\. Its stock is set per variation: give variation_id/);
  assert.equal(fake.writes().length, 0);
});

test("internal errors are logged without secrets", async () => {
  const logs = [];
  const app = {
    scrub: (s) => s.split(TEST_SECRET).join("<redacted>"),
    listTools: () => {
      throw new Error(`boom ${TEST_SECRET} ${TEST_KEY}`);
    },
  };
  const sent = [];
  const session = createSession({ app, send: (m) => sent.push(m), log: (l) => logs.push(l) });
  await session.receive(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { [META_VERSION]: "2026-07-28", [META_CAPS]: {} } } }));
  assert.equal(sent[0].error.code, -32603);
  assert.ok(!logs.join().includes(TEST_SECRET));
});

test("every tool has an outputSchema, and read results match it", async (t) => {
  const { app } = await setup(t, { writes: "orders,stock,prices,gateway-refunds" });
  const c = modernClient(app);
  const tools = (await c.call("tools/list")).result.tools;
  for (const tool of tools) assert.equal(tool.outputSchema?.type, "object", tool.name);
  const calls = {
    list_orders: {}, get_order: { id: 101 }, list_products: {}, get_product: { id: 14 }, list_variations: { product_id: 14 },
    low_stock: {}, sales_report: {}, top_sellers: { period: "month" }, order_counts: {},
  };
  for (const [name, args] of Object.entries(calls)) {
    const schema = tools.find((x) => x.name === name).outputSchema;
    const { problems } = validate(schema, data(await c.tool(name, args)));
    assert.deepEqual(problems, [], name);
  }
});

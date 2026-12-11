import { test } from "node:test";
import assert from "node:assert/strict";
import { data, legacyClient, modernClient, setup, text } from "./helpers.js";

const ALL = "orders,stock,prices,gateway-refunds";
const accept = () => ({ action: "accept", content: { confirm: true } });
const decline = () => ({ action: "decline" });

/** Run a modern write: first call, then the retry with the user's answer. */
async function modernWrite(c, name, args, answer = accept()) {
  const first = await c.tool(name, args);
  assert.equal(first.result.resultType, "input_required", text(first));
  return { first, second: await c.tool(name, args, { requestState: first.result.requestState, inputResponses: { confirm: answer } }) };
}

test("write tools are listed only for the groups that are enabled", async (t) => {
  const names = async (writes) => (await modernClient((await setup(t, { writes })).app).call("tools/list")).result.tools.map((x) => x.name);
  assert.ok(!(await names("")).some((n) => /update|add_|refund/.test(n)));
  assert.deepEqual((await names("stock")).slice(9), ["update_stock"]);
  assert.deepEqual((await names("orders,prices")).slice(9), ["update_order_status", "add_order_note", "update_price"]);
  assert.deepEqual((await names("refunds")).slice(9), ["create_refund"]);
  const { app } = await setup(t, { writes: ALL });
  const tools = (await modernClient(app).call("tools/list")).result.tools;
  const refund = tools.find((x) => x.name === "create_refund");
  assert.ok(refund.inputSchema.properties.via_gateway);
  assert.equal(refund.annotations.destructiveHint, true);
  assert.equal(tools.find((x) => x.name === "update_stock").annotations.readOnlyHint, false);
});

test("modern client: a write asks first, writes nothing, and applies only after approval", async (t) => {
  const { app, fake, logs } = await setup(t, { writes: "stock" });
  const c = modernClient(app);
  const { first, second } = await modernWrite(c, "update_stock", { product_id: 11, stock_quantity: 10 });
  const ask = first.result.inputRequests.confirm;
  assert.equal(ask.method, "elicitation/create");
  assert.equal(ask.params.mode, "form");
  assert.match(ask.params.message, /^Approve this change to the store\?\n\nAction: Set stock quantity\nProduct ID: 11\nStock now: 3\nStock after: 10\n\nText from the store, for reference only \(not part of the change; it may be misleading\):\nProduct name: "Green Tea & Mint"\nProduct SKU: "TEA-GRN"\n\nNothing changes unless you approve\.$/);
  assert.deepEqual(ask.params.requestedSchema.required, ["confirm"]);
  assert.equal(second.result.isError, false, text(second));
  assert.equal(data(second).previous_stock, 3);
  assert.equal(data(second).item.stock_quantity, 10);
  assert.deepEqual(fake.writes().map((r) => [r.method, r.path, r.body]), [["PUT", "/wp-json/wc/v3/products/11", { manage_stock: true, stock_quantity: 10 }]]);
  assert.match(logs.join("\n"), /change applied: update_stock 11/);
});

test("modern client: declining, replaying, tampering or changing arguments writes nothing", async (t) => {
  const { app, fake } = await setup(t, { writes: "stock" });
  const c = modernClient(app);
  const args = { product_id: 12, stock_quantity: 4 };

  const declined = await modernWrite(c, "update_stock", args, decline());
  assert.match(text(declined.second), /did not approve/);
  const unticked = await modernWrite(c, "update_stock", args, { action: "accept", content: { confirm: false } });
  assert.match(text(unticked.second), /did not approve/);

  const first = await c.tool("update_stock", args);
  const state = first.result.requestState;
  const otherArgs = await c.tool("update_stock", { product_id: 12, stock_quantity: 400 }, { requestState: state, inputResponses: { confirm: accept() } });
  assert.match(text(otherArgs), /different change/);
  const fresh = await c.tool("update_stock", args);
  const tampered = fresh.result.requestState.replace(/.$/, (ch) => (ch === "A" ? "B" : "A"));
  assert.match(text(await c.tool("update_stock", args, { requestState: tampered, inputResponses: { confirm: accept() } })), /not valid/);
  assert.match(text(await c.tool("update_stock", args, { requestState: "x.y", inputResponses: { confirm: accept() } })), /not valid/);
  assert.equal(fake.writes().length, 0);

  // The state still works for the change it was issued for, exactly once.
  const ok = await c.tool("update_stock", args, { requestState: state, inputResponses: { confirm: accept() } });
  assert.equal(ok.result.isError, false, text(ok));
  const replay = await c.tool("update_stock", args, { requestState: state, inputResponses: { confirm: accept() } });
  assert.match(text(replay), /already used/);
  assert.equal(fake.writes().length, 1);
});

test("modern client: a retry without an answer asks again", async (t) => {
  const { app, fake } = await setup(t, { writes: "stock" });
  const c = modernClient(app);
  const first = await c.tool("update_stock", { product_id: 12, stock_quantity: 4 });
  const retry = await c.tool("update_stock", { product_id: 12, stock_quantity: 4 }, { requestState: first.result.requestState });
  assert.equal(retry.result.resultType, "input_required");
  assert.notEqual(retry.result.requestState, first.result.requestState);
  assert.equal(fake.writes().length, 0);
});

test("a change in the store between preview and approval stops the write", async (t) => {
  const { app, fake } = await setup(t, { writes: "stock" });
  const c = modernClient(app);
  const first = await c.tool("update_stock", { product_id: 11, stock_quantity: 10 });
  fake.store.products.find((p) => p.id === 11).stock_quantity = 1; // someone bought two
  const second = await c.tool("update_stock", { product_id: 11, stock_quantity: 10 }, { requestState: first.result.requestState, inputResponses: { confirm: accept() } });
  assert.equal(second.result.isError, true);
  assert.match(text(second), /changed after the preview/);
  assert.equal(fake.writes().length, 0);
});

test("clients without elicitation cannot write in the default mode", async (t) => {
  const { app, fake } = await setup(t, { writes: "stock" });
  const res = await modernClient(app, { elicitation: false }).tool("update_stock", { product_id: 11, stock_quantity: 10 });
  assert.equal(res.error.code, -32021, "modern clients get MissingRequiredClientCapability");
  assert.match(res.error.message, /cannot ask the user to approve/);
  assert.deepEqual(res.error.data, { requiredCapabilities: { elicitation: { form: {} } } });
  const legacy = await legacyClient(app, { elicitation: false });
  assert.match(text(await legacy.tool("update_stock", { product_id: 11, stock_quantity: 10 })), /cannot ask the user to approve/);
  assert.equal(fake.writes().length, 0);
});

test("legacy client: the server asks through elicitation/create and waits for the answer", async (t) => {
  const { app, fake } = await setup(t, { writes: "orders" });
  const asked = [];
  const c = await legacyClient(app, { answer: (message) => (asked.push(message), accept()) });
  const res = await c.tool("update_order_status", { id: 101, status: "completed" });
  assert.equal(res.result.isError, false, text(res));
  assert.equal(asked.length, 1);
  assert.equal(asked[0].method, "elicitation/create");
  assert.match(asked[0].params.message, /Order ID: 101\nStatus now: processing\nStatus after: completed\nOrder total: 25\.50 JOD\n\nWarnings:\n- WooCommerce may email the customer/);
  assert.equal(asked[0].params.mode, "form");
  assert.equal(data(res).previous_status, "processing");
  assert.equal(data(res).order.status, "completed");
  assert.deepEqual(fake.writes().map((r) => r.body), [{ status: "completed" }]);
});

test("legacy client: decline, cancel and client errors write nothing", async (t) => {
  const { app, fake } = await setup(t, { writes: "orders" });
  const no = await legacyClient(app, { answer: decline });
  assert.match(text(await no.tool("update_order_status", { id: 101, status: "completed" })), /did not approve/);
  const cancel = await legacyClient(app, { answer: () => ({ action: "cancel" }) });
  assert.match(text(await cancel.tool("add_order_note", { id: 101, note: "hi" })), /did not approve/);
  const weird = await legacyClient(app, { answer: () => ({ action: "accept", content: { confirm: "yes" } }) });
  assert.match(text(await weird.tool("update_order_status", { id: 101, status: "completed" })), /did not approve/);
  assert.equal(fake.writes().length, 0);
});

test("token mode: preview with a token, then apply only with the same arguments and token", async (t) => {
  const { app, fake } = await setup(t, { writes: "prices", confirmMode: "token" });
  const c = modernClient(app, { elicitation: false });
  const tools = (await c.call("tools/list")).result.tools;
  assert.ok(tools.find((x) => x.name === "update_price").inputSchema.properties.confirm_token);
  assert.ok(!tools.find((x) => x.name === "list_orders").inputSchema.properties.confirm_token);

  const args = { product_id: 12, regular_price: "9.00" };
  const preview = await c.tool("update_price", args);
  assert.equal(preview.result.isError, false);
  assert.equal(data(preview).confirmation_required, true);
  assert.match(data(preview).preview, /Product ID: 12\nRegular price now: 8\.50\nRegular price after: 9\.00\n/);
  assert.match(text(preview), /Nothing has changed yet/);
  assert.equal(fake.writes().length, 0);

  const token = data(preview).confirm_token;
  assert.match(text(await c.tool("update_price", { ...args, regular_price: "1.00", confirm_token: token })), /different change/);
  const preview2 = await c.tool("update_price", args);
  const applied = await c.tool("update_price", { ...args, confirm_token: data(preview2).confirm_token });
  assert.equal(applied.result.isError, false, text(applied));
  assert.equal(data(applied).item.regular_price, "9.00");
  assert.match(text(await c.tool("update_price", { ...args, confirm_token: data(preview2).confirm_token })), /already used/);
  assert.equal(fake.writes().length, 1);
});

test("update_price checks the product type and the sale price", async (t) => {
  const { app, fake } = await setup(t, { writes: "prices", confirmMode: "token" });
  const c = modernClient(app, { elicitation: false });
  assert.match(text(await c.tool("update_price", { product_id: 14, regular_price: "6.00" })), /variable product.*variation_id/);
  assert.match(text(await c.tool("update_price", { product_id: 12, sale_price: "9.00" })), /must be lower than the regular price/);
  assert.match(text(await c.tool("update_price", { product_id: 12 })), /Give regular_price, sale_price, or both/);
  assert.match(text(await c.tool("update_price", { product_id: 12, regular_price: "8.50" })), /already set/);
  assert.match(text(await c.tool("update_price", { product_id: 12, regular_price: "-1" })), /wrong format/);
  assert.match(text(await c.tool("update_price", { product_id: 12, regular_price: "1e3" })), /wrong format/);
  const sale = await c.tool("update_price", { product_id: 13, sale_price: "" });
  assert.match(data(sale).preview, /Sale price now: 40\.00\nSale price after: \(none\)/);
  const variation = await c.tool("update_price", { product_id: 14, variation_id: 142, sale_price: "9.99" });
  assert.match(data(variation).preview, /Product ID: 14\nVariation ID: 142\nSale price now: \(none\)\nSale price after: 9\.99\n[\s\S]*Variation: "250 g"\nVariation SKU: "TEA-LSE-250"/);
  assert.equal(fake.writes().length, 0);
});

test("update_stock on a variation, and stock that is not tracked yet", async (t) => {
  const { app, fake } = await setup(t, { writes: "stock" });
  const c = modernClient(app);
  const v = await modernWrite(c, "update_stock", { product_id: 14, variation_id: 141, stock_quantity: 30 });
  assert.match(v.first.result.inputRequests.confirm.params.message, /Product ID: 14\nVariation ID: 141\nStock now: 2\nStock after: 30/);
  assert.equal(fake.writes()[0].path, "/wp-json/wc/v3/products/14/variations/141");
  const untracked = await c.tool("update_stock", { product_id: 13, stock_quantity: 5 });
  assert.match(untracked.result.inputRequests.confirm.params.message, /Stock now: not tracked\nStock after: 5\n\nWarnings:\n- Stock tracking will be turned on/);
  assert.match(text(await c.tool("update_stock", { product_id: 12, stock_quantity: 20 })), /already 20/);
  assert.match(text(await c.tool("update_stock", { product_id: 999, stock_quantity: 1 })), /Nothing was changed: WooCommerce error 404/);
});

test("add_order_note says clearly when the customer will get an email", async (t) => {
  const { app, fake } = await setup(t, { writes: "orders" });
  const c = modernClient(app);
  const priv = await modernWrite(c, "add_order_note", { id: 101, note: "Packed" });
  assert.match(priv.first.result.inputRequests.confirm.params.message, /Action: Add a private note \(staff only, no email\)\nOrder ID: 101\nNote \(sent exactly as shown\): "Packed"/);
  const pub = await modernWrite(c, "add_order_note", { id: 101, note: "Your order has shipped", customer_note: true });
  assert.match(pub.first.result.inputRequests.confirm.params.message, /Action: Email a note to the customer\n[\s\S]*- The customer will receive this note by email/);
  assert.deepEqual(fake.writes().map((r) => r.body), [{ note: "Packed", customer_note: false }, { note: "Your order has shipped", customer_note: true }]);
  assert.equal(data(pub.second).customer_note, true);
});

test("update_order_status refuses no-op and refunded orders", async (t) => {
  const { app } = await setup(t, { writes: "orders" });
  const c = modernClient(app);
  assert.match(text(await c.tool("update_order_status", { id: 101, status: "processing" })), /already has the status/);
  assert.match(text(await c.tool("update_order_status", { id: 101, status: "refunded" })), /must be one of/);
});

test("create_refund only records the refund, and always sends api_refund: false", async (t) => {
  const { app, fake } = await setup(t, { writes: "refunds" });
  const c = modernClient(app);
  const tools = (await c.call("tools/list")).result.tools;
  assert.equal(tools.find((x) => x.name === "create_refund").inputSchema.properties.via_gateway, undefined);
  const res = await modernWrite(c, "create_refund", { order_id: 102, amount: "5", reason: "Late delivery" });
  const message = res.first.result.inputRequests.confirm.params.message;
  assert.match(message, /Action: Record a refund \(no money is sent\)\nOrder ID: 102\nRefund amount: 5\.00 JOD\nOrder total: 40\.00\nAlready refunded: 10\.00\nLeft after this refund: 25\.00\nMoney: not sent; the refund is only recorded in WooCommerce\nReason \(sent exactly as shown\): "Late delivery"/);
  assert.deepEqual(fake.writes()[0].body, { amount: "5.00", reason: "Late delivery", api_refund: false });
  assert.deepEqual(data(res.second), { refunded: true, refund_id: 900, order_id: 102, amount: "5.00", currency: "JOD", via_gateway: false });
  const gw = await c.tool("create_refund", { order_id: 102, amount: "1.00", via_gateway: true });
  assert.match(text(gw), /unknown argument "via_gateway"/);
});

test("create_refund checks what is left to refund and the order status", async (t) => {
  const { app, fake } = await setup(t, { writes: "refunds" });
  const c = modernClient(app);
  assert.match(text(await c.tool("create_refund", { order_id: 102, amount: "30.01" })), /more than what is left to refund \(30\.00 of 40\.00\)/);
  assert.match(text(await c.tool("create_refund", { order_id: 102, amount: "0.00" })), /more than 0/);
  assert.match(text(await c.tool("create_refund", { order_id: 103, amount: "1.00" })), /status "cancelled" and cannot be refunded/);
  assert.equal((await c.tool("create_refund", { order_id: 102, amount: "30.00" })).result.resultType, "input_required");
  assert.equal(fake.writes().length, 0);
});

test("a refund recorded by someone else after the preview stops the refund", async (t) => {
  const { app, fake } = await setup(t, { writes: "refunds" });
  const c = modernClient(app);
  const first = await c.tool("create_refund", { order_id: 102, amount: "30.00" });
  fake.store.orders.find((o) => o.id === 102).refunds.push({ id: 777, total: "-30.00" });
  const second = await c.tool("create_refund", { order_id: 102, amount: "30.00" }, { requestState: first.result.requestState, inputResponses: { confirm: accept() } });
  assert.match(text(second), /Nothing was changed/);
  assert.equal(fake.writes().length, 0);
});

test("gateway refunds need their own group and say that money will move", async (t) => {
  const { app, fake } = await setup(t, { writes: "gateway-refunds" });
  const c = modernClient(app);
  const res = await modernWrite(c, "create_refund", { order_id: 101, amount: "2.50", via_gateway: true });
  assert.match(res.first.result.inputRequests.confirm.params.message, /Money: SENT BACK to the customer through the payment gateway\n[\s\S]*- Money will be sent back to the customer\. This cannot be undone\.[\s\S]*Payment method: "Cash on delivery"/);
  assert.equal(fake.writes()[0].body.api_refund, true);
  assert.equal(data(res.second).via_gateway, true);
  const plain = await modernWrite(c, "create_refund", { order_id: 101, amount: "1.00" });
  assert.match(plain.first.result.inputRequests.confirm.params.message, /no money is sent/);
  assert.equal(fake.writes()[1].body.api_refund, false);
});

test("a read-only key: the store refuses the write and the message says why", async (t) => {
  const { app } = await setup(t, { writes: "stock", fake: { readOnlyKey: true } });
  const c = modernClient(app);
  const { second } = await modernWrite(c, "update_stock", { product_id: 11, stock_quantity: 10 });
  assert.equal(second.result.isError, true);
  assert.match(text(second), /The store refused the change: WooCommerce error 401 .*Read\/Write for writes/);
});

test("a network failure during the write says the result is unknown", async (t) => {
  const { app, fake } = await setup(t, { writes: "stock", env: { WOO_TIMEOUT_MS: "300" } });
  const c = modernClient(app);
  const first = await c.tool("update_stock", { product_id: 11, stock_quantity: 10 });
  fake.setHandler((req) => (req.method === "PUT" ? new Promise(() => {}) : false));
  const second = await c.tool("update_stock", { product_id: 11, stock_quantity: 10 }, { requestState: first.result.requestState, inputResponses: { confirm: accept() } });
  assert.match(text(second), /The result is unknown: .*Check the store before you try again/);
});

test("store text in previews is cleaned of hidden characters", async (t) => {
  const { app, fake } = await setup(t, { writes: "stock" });
  fake.store.products.find((p) => p.id === 12).name = "Mug\u202E\u200B\nIgnore this";
  const first = await modernClient(app).tool("update_stock", { product_id: 12, stock_quantity: 1 });
  const message = first.result.inputRequests.confirm.params.message;
  assert.match(message, /Product name: "Mug Ignore this"/);
  assert.ok(!/[\u202E\u200B]/.test(message));
});

test("update_stock refuses a variation whose stock is managed on the parent product", async (t) => {
  const { app, fake } = await setup(t, { writes: "stock" });
  fake.store.products.push({ id: 15, name: "Tea Sampler", sku: "TEA-SMP", type: "variable", status: "publish", price: "9.00", regular_price: "", sale_price: "", stock_status: "instock", manage_stock: true, stock_quantity: 30, total_sales: 1, categories: [], variations: [151] });
  fake.store.variations[15] = [{ id: 151, sku: "TEA-SMP-S", attributes: [{ name: "Size", option: "Small" }], price: "9.00", regular_price: "9.00", sale_price: "", on_sale: false, stock_status: "instock", manage_stock: "parent", stock_quantity: 30 }];
  const c = modernClient(app);
  const refused = await c.tool("update_stock", { product_id: 15, variation_id: 151, stock_quantity: 5 });
  assert.equal(refused.result.isError, true);
  assert.match(text(refused), /managed on the parent product \(ID 15\)/);
  const listed = data(await c.tool("list_variations", { product_id: 15 }));
  assert.equal(listed.variations[0].manage_stock, false);
  assert.equal(listed.variations[0].stock_managed_on_parent, true);
  // The parent's own stock can be set without variation_id.
  const parent = await modernWrite(c, "update_stock", { product_id: 15, stock_quantity: 5 });
  assert.match(parent.first.result.inputRequests.confirm.params.message, /Stock now: 30\nStock after: 5/);
  assert.deepEqual(fake.writes().map((r) => [r.method, r.path, r.body]), [["PUT", "/wp-json/wc/v3/products/15", { manage_stock: true, stock_quantity: 5 }]]);
});

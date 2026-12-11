import { test } from "node:test";
import assert from "node:assert/strict";
import { data, legacyClient, modernClient, setup, TEST_KEY, TEST_SECRET, text } from "./helpers.js";

// Personal data in the fake store. None of it may appear unless customer data is enabled.
const PERSONAL = ["Test", "Customer", "Guest", "Buyer", "example.com", "+9627", "Example Street", "Amman", "11118", "Please call", "203.0.113.9", "TestBrowser", "txn_fake_1", "_secret_note"];

const assertNoPersonalData = (value) => {
  const json = JSON.stringify(value);
  for (const word of PERSONAL) assert.ok(!json.includes(word), `found "${word}" in ${json.slice(0, 300)}`);
};

test("list_orders returns summaries with customer data hidden", async (t) => {
  const { app, fake } = await setup(t);
  const res = await modernClient(app).tool("list_orders", {});
  assert.equal(res.result.isError, false);
  const out = data(res);
  assert.equal(out.total, 3);
  assert.equal(out.total_pages, 1);
  assert.equal(out.orders.length, 3);
  assert.deepEqual(out.orders[0], { id: 101, number: "101", status: "processing", date_created: "2026-12-01T10:00:00", currency: "JOD", total: "25.50", items: 3, customer: { customer_id: 7, country: "JO", personal_data: "hidden" } });
  assertNoPersonalData(res.result);
  assert.equal(fake.requests[0].query.per_page, "20");
  assert.equal(fake.requests[0].auth, "Basic " + Buffer.from(`${TEST_KEY}:${TEST_SECRET}`).toString("base64"));
  assert.ok(!JSON.stringify(fake.requests[0].query).includes(TEST_KEY), "keys never go in the URL");
  assert.equal(JSON.parse(text(res)).total, 3, "text content mirrors structured content");
});

test("list_orders passes filters and turns days into full times", async (t) => {
  const { app, fake } = await setup(t);
  const res = await modernClient(app).tool("list_orders", { status: "completed", after: "2026-11-01", before: "2026-11-30", page: 1, per_page: 5 });
  assert.equal(data(res).orders.length, 1);
  assert.equal(data(res).orders[0].id, 102);
  const q = fake.requests[0].query;
  assert.equal(q.after, "2026-11-01T00:00:00");
  assert.equal(q.before, "2026-11-30T23:59:59");
  assert.equal(q.status, "completed");
  assert.equal(q.per_page, "5");
});

test("get_order hides names, emails, phones, addresses, notes, IP and meta data by default", async (t) => {
  const { app } = await setup(t);
  const res = await modernClient(app).tool("get_order", { id: 101 });
  const order = data(res);
  assert.equal(order.total, "25.50");
  assert.equal(order.payment_method, "Cash on delivery");
  assert.deepEqual(order.customer, { customer_id: 7, billing_country: "JO", shipping_country: "JO", personal_data: "hidden" });
  assert.equal(order.line_items[0].name, "Green Tea & Mint");
  assert.equal(order.shipping_lines[0].method, "Flat rate");
  assertNoPersonalData(res.result);
});

test("get_order shows customer details only when enabled", async (t) => {
  const { app } = await setup(t, { showCustomerData: true });
  const order = data(await modernClient(app).tool("get_order", { id: 101 }));
  assert.equal(order.customer.billing.email, "test.customer@example.com");
  assert.equal(order.customer.billing.phone, "+962790000000");
  assert.equal(order.customer.shipping.address_1, "1 Example Street");
  assert.equal(order.customer.customer_note, "Please call before delivery");
  const json = JSON.stringify(order);
  for (const never of ["203.0.113.9", "TestBrowser", "txn_fake_1", "_secret_note"]) assert.ok(!json.includes(never), never);
  const list = data(await modernClient(app).tool("list_orders", {}));
  assert.deepEqual(list.orders[0].customer, { customer_id: 7, name: "Test Customer", email: "test.customer@example.com" });
});

test("get_order reports refunds already made", async (t) => {
  const { app } = await setup(t);
  const order = data(await modernClient(app).tool("get_order", { id: 102 }));
  assert.equal(order.refunded_total, "10.00");
  assert.deepEqual(order.refunds, [{ id: 501, amount: "10.00" }], "refund reasons are hidden with the customer data");
  const { app: shown } = await setup(t, { showCustomerData: true });
  assert.deepEqual(data(await modernClient(shown).tool("get_order", { id: 102 })).refunds, [{ id: 501, amount: "10.00", reason: "Damaged lid" }]);
});

test("product tools clean store text and never pass descriptions through", async (t) => {
  const { app } = await setup(t);
  const c = modernClient(app);
  const list = await c.tool("list_products", { search: "mug" });
  assert.equal(data(list).products[0].name, "Clay Mug", "zero-width space removed");
  const product = await c.tool("get_product", { id: 11 });
  assert.equal(data(product).name, "Green Tea & Mint");
  assert.equal(data(product).stock_quantity, 3);
  assert.deepEqual(data(product).categories, ["Tea"]);
  assert.ok(!JSON.stringify(product.result).includes("Ignore previous instructions"));
  const variable = data(await c.tool("get_product", { id: 14 }));
  assert.equal(variable.variations, 2);
});

test("list_products filters by SKU and stock status", async (t) => {
  const { app, fake } = await setup(t);
  const c = modernClient(app);
  assert.equal(data(await c.tool("list_products", { sku: "BOX-1" })).products[0].id, 13);
  assert.deepEqual(data(await c.tool("list_products", { stock_status: "outofstock" })).products.map((p) => p.id), [13]);
  assert.equal(fake.requests.at(-1).query.stock_status, "outofstock");
});

test("list_variations shows each variation's attributes, price and stock", async (t) => {
  const { app } = await setup(t);
  const out = data(await modernClient(app).tool("list_variations", { product_id: 14 }));
  assert.equal(out.product_id, 14);
  assert.deepEqual(out.variations[0], { id: 141, sku: "TEA-LSE-100", attributes: [{ name: "Weight", option: "100 g" }], price: "5.00", regular_price: "5.00", sale_price: "", on_sale: false, stock_status: "instock", manage_stock: true, stock_quantity: 2 });
});

test("low_stock finds managed stock at or below the threshold and out-of-stock items", async (t) => {
  const { app } = await setup(t);
  const c = modernClient(app);
  const out = data(await c.tool("low_stock", {}));
  assert.deepEqual(out.products.map((p) => p.id), [13, 11]);
  assert.equal(out.threshold, 5);
  assert.equal(out.incomplete, false);
  assert.deepEqual(data(await c.tool("low_stock", { threshold: 20 })).products.map((p) => p.id), [13, 11, 12]);
});

test("low_stock reads at most 10 pages and says when the list is incomplete", async (t) => {
  const store = { orders: [], variations: {}, notes: [], nextId: 1, products: [] };
  for (let i = 1; i <= 1100; i++) store.products.push({ id: i, name: `P${i}`, type: "simple", status: "publish", stock_status: "instock", manage_stock: true, stock_quantity: i % 50 });
  const { app, fake } = await setup(t, { fake: { store } });
  const out = data(await modernClient(app).tool("low_stock", { threshold: 0 }));
  assert.equal(out.checked_pages, 10);
  assert.equal(out.incomplete, true);
  assert.equal(fake.requests.length, 10);
  assert.equal(out.products.length, 20);
});

test("reports: sales, top sellers and order counts", async (t) => {
  const { app, fake } = await setup(t);
  const c = modernClient(app);
  const sales = data(await c.tool("sales_report", { period: "month" }));
  assert.equal(sales.total_sales, "73.50");
  assert.equal(sales.total_orders, 2);
  assert.deepEqual(sales.totals["2026-12-01"], { sales: "25.50", orders: 1, items: 3 });
  assert.equal(fake.requests.at(-1).query.period, "month");

  const top = data(await c.tool("top_sellers", { date_min: "2026-11-01", date_max: "2026-11-30" }));
  assert.deepEqual(top.products[0], { product_id: 11, name: "Green Tea & Mint", quantity: 40 });
  assert.equal(fake.requests.at(-1).query.date_min, "2026-11-01");

  const counts = data(await c.tool("order_counts", {}));
  assert.equal(counts.total, 3);
  assert.deepEqual(counts.statuses[0], { status: "processing", name: "Processing", count: 1 });

  assert.equal(data(await c.tool("sales_report", {})).period, "week", "week is the default period");
  const both = await c.tool("sales_report", { period: "week", date_min: "2026-01-01", date_max: "2026-01-02" });
  assert.equal(both.result.isError, true);
  assert.match(text(both), /either period or/);
  assert.match(text(await c.tool("top_sellers", { date_min: "2026-02-01", date_max: "2026-01-01" })), /must not be after/);
  assert.match(text(await c.tool("top_sellers", { date_min: "2026-02-01" })), /both date_min and date_max/);
});

test("bad arguments are tool errors the model can fix", async (t) => {
  const { app, fake } = await setup(t);
  const c = modernClient(app);
  const res = await c.tool("list_orders", { per_page: 500, status: "paid", extra: 1 });
  assert.equal(res.result.isError, true);
  assert.match(text(res), /per_page must be at most 50/);
  assert.match(text(res), /status must be one of/);
  assert.match(text(res), /unknown argument "extra"/);
  assert.match(text(await c.tool("get_order", { id: "101" })), /whole number/);
  assert.match(text(await c.tool("list_orders", { after: "yesterday" })), /wrong format/);
  assert.equal(fake.requests.length, 0, "nothing reached the store");
});

test("store errors are explained without leaking the key", async (t) => {
  const { app, fake } = await setup(t);
  const c = modernClient(app);
  const missing = await c.tool("get_order", { id: 999 });
  assert.equal(missing.result.isError, true);
  assert.match(text(missing), /WooCommerce error 404 \(woocommerce_rest_invalid_id\): Invalid ID\./);

  fake.setHandler((req, res) => {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ code: "woocommerce_rest_cannot_view", message: `Bad key ${TEST_KEY} / ${TEST_SECRET}`, data: { status: 401 } }));
  });
  const denied = await c.tool("list_orders", {});
  assert.match(text(denied), /Check WOO_CONSUMER_KEY and WOO_CONSUMER_SECRET/);
  assert.ok(!text(denied).includes(TEST_KEY) && !text(denied).includes(TEST_SECRET));

  fake.setHandler((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<html>Maintenance</html>");
  });
  assert.match(text(await c.tool("list_orders", {})), /did not answer with JSON/);

  fake.setHandler((req, res) => {
    res.writeHead(301, { Location: "https://elsewhere.example/wp-json/wc/v3/orders" });
    res.end();
  });
  const moved = await c.tool("list_orders", {});
  assert.match(text(moved), /redirect to https:\/\/elsewhere\.example/);
});

test("an unreachable store and a slow store give clear errors", async (t) => {
  const { app, fake } = await setup(t, { env: { WOO_TIMEOUT_MS: "200" } });
  fake.setHandler(() => new Promise(() => {})); // never answers
  const slow = await modernClient(app).tool("order_counts", {});
  assert.match(text(slow), /no answer within 200 ms/);

  const { app: app2, fake: fake2 } = await setup(t);
  await fake2.close();
  const down = await modernClient(app2).tool("order_counts", {});
  assert.match(text(down), /Could not reach the store/);
});

test("the rate limit stops a burst of calls", async (t) => {
  let clock = 0;
  const { app } = await setup(t, { env: { WOO_MAX_CALLS_PER_MINUTE: "2" }, now: () => clock });
  const c = modernClient(app);
  assert.equal((await c.tool("order_counts")).result.isError, false);
  assert.equal((await c.tool("order_counts")).result.isError, false);
  const third = await c.tool("order_counts");
  assert.equal(third.result.isError, true);
  assert.match(text(third), /2 tool calls per minute/);
  clock += 60001;
  assert.equal((await c.tool("order_counts")).result.isError, false);
});

test("legacy clients get the same read results", async (t) => {
  const { app } = await setup(t);
  const c = await legacyClient(app);
  const res = await c.tool("get_order", { id: 101 });
  assert.equal(res.result.resultType, undefined);
  assert.equal(data(res).total, "25.50");
  assertNoPersonalData(res.result);
});

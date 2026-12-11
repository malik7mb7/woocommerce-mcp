import { test } from "node:test";
import assert from "node:assert/strict";
import { checkUrl, ConfigError, describe, loadConfig, parseArgs, parseWriteGroups } from "../src/config.js";
import { clean, decodeEntities, plainTextProblem, scrub, storeText } from "../src/text.js";
import { fromUnits, toUnits } from "../src/money.js";
import { validate } from "../src/schema.js";
import { createClient } from "../src/woo.js";
import { canonical, createConfirmer } from "../src/confirm.js";

const env = { WOO_URL: "https://shop.example.com", WOO_CONSUMER_KEY: "ck_unit_key_value", WOO_CONSUMER_SECRET: "cs_unit_secret_value" };

test("checkUrl requires https except for localhost", () => {
  assert.equal(checkUrl("https://shop.example.com/"), "https://shop.example.com/wp-json/wc/v3");
  assert.equal(checkUrl("https://example.com/shop"), "https://example.com/shop/wp-json/wc/v3");
  assert.equal(checkUrl("http://localhost:8080"), "http://localhost:8080/wp-json/wc/v3");
  assert.equal(checkUrl("http://127.0.0.1:9"), "http://127.0.0.1:9/wp-json/wc/v3");
  assert.throws(() => checkUrl("http://shop.example.com"), /https/);
  assert.throws(() => checkUrl("https://user:pass@shop.example.com"), /user name or password/);
  assert.throws(() => checkUrl("https://shop.example.com/?consumer_key=x"), /query string/);
  assert.throws(() => checkUrl("ftp://shop.example.com"), /https/);
  assert.throws(() => checkUrl("not a url"), /valid address/);
  assert.throws(() => checkUrl(""), /WOO_URL is not set/);
});

test("write groups parse, and gateway refunds imply refunds", () => {
  assert.deepEqual([...parseWriteGroups("")], []);
  assert.deepEqual([...parseWriteGroups("none")], []);
  assert.deepEqual([...parseWriteGroups(" Stock , prices ")], ["stock", "prices"]);
  assert.deepEqual([...parseWriteGroups("gateway-refunds")].sort(), ["gateway-refunds", "refunds"]);
  assert.throws(() => parseWriteGroups("stock,delete"), /Unknown write group "delete"/);
});

test("loadConfig defaults are read-only, hidden customer data, elicit confirmation", () => {
  const c = loadConfig(env);
  assert.equal(c.writes.size, 0);
  assert.equal(c.showCustomerData, false);
  assert.equal(c.confirmMode, "elicit");
  assert.equal(c.timeoutMs, 15000);
  assert.equal(c.maxCallsPerMinute, 60);
  const flags = loadConfig({ ...env, WOO_ALLOW_WRITES: "stock" }, { allowWrites: "prices", showCustomerData: true, confirmMode: "token" });
  assert.deepEqual([...flags.writes], ["prices"]);
  assert.equal(flags.showCustomerData, true);
  assert.equal(flags.confirmMode, "token");
  assert.equal(loadConfig({ ...env, WOO_SHOW_CUSTOMER_DATA: "yes" }).showCustomerData, true);
  assert.equal(loadConfig({ ...env, WOO_SHOW_CUSTOMER_DATA: "0" }).showCustomerData, false);
});

test("loadConfig errors never contain the secret", () => {
  assert.throws(() => loadConfig({ ...env, WOO_CONSUMER_SECRET: "" }), ConfigError);
  assert.throws(() => loadConfig({ ...env, WOO_CONFIRM_MODE: "yolo" }), /Confirm mode/);
  assert.throws(() => loadConfig({ ...env, WOO_TIMEOUT_MS: "0" }), /WOO_TIMEOUT_MS/);
  for (const bad of [{ WOO_URL: "http://shop.example.com" }, { WOO_ALLOW_WRITES: "x" }, { WOO_MAX_CALLS_PER_MINUTE: "abc" }]) {
    try {
      loadConfig({ ...env, ...bad });
      assert.fail("should throw");
    } catch (error) {
      assert.ok(!error.message.includes(env.WOO_CONSUMER_SECRET));
      assert.ok(!error.message.includes(env.WOO_CONSUMER_KEY));
    }
  }
  const text = describe(loadConfig(env));
  assert.ok(!text.includes(env.WOO_CONSUMER_SECRET) && !text.includes(env.WOO_CONSUMER_KEY));
  assert.match(text, /read-only/);
});

test("parseArgs refuses secrets on the command line and unknown options", () => {
  assert.deepEqual(parseArgs(["--allow-writes=stock", "--show-customer-data"]), { allowWrites: "stock", showCustomerData: true });
  assert.deepEqual(parseArgs(["--confirm-mode", "token"]), { confirmMode: "token" });
  assert.throws(() => parseArgs(["--consumer-secret", "x"]), /WOO_CONSUMER_SECRET/);
  assert.throws(() => parseArgs(["--allow-writes"]), /Missing value/);
  assert.throws(() => parseArgs(["--check=yes"]), /does not take a value/);
  assert.throws(() => parseArgs(["--nope"]), /Unknown option/);
});

test("clean removes hidden characters and caps length", () => {
  assert.equal(clean("Clay\u200B Mug\u202E\u2066"), "Clay Mug");
  assert.equal(clean("a\r\nb\tc"), "a b c");
  assert.equal(clean("tag\u{E0041}\u{E0042}s"), "tags");
  assert.equal(clean("شاي أخضر"), "شاي أخضر");
  assert.equal(clean("x".repeat(400)).length, 300);
  assert.ok(clean("x".repeat(400)).endsWith("…"));
  assert.equal(clean(null), "");
  assert.equal(decodeEntities("Tea &amp; Mint &#039;s &#x41; &bogus;"), "Tea & Mint 's A &bogus;");
  assert.equal(storeText("A &amp;\u200B B"), "A & B");
});

test("scrub removes keys, secrets and auth headers", () => {
  const out = scrub("key ck_abcdef0123456789 secret mysecretvalue Basic dXNlcjpwYXNzd29yZA==", ["mysecretvalue"]);
  assert.ok(!out.includes("ck_abcdef0123456789"));
  assert.ok(!out.includes("mysecretvalue"));
  assert.ok(!out.includes("dXNlcjpwYXNzd29yZA=="));
});

test("money units are exact", () => {
  assert.equal(toUnits("12.5"), 125000);
  assert.equal(toUnits("-10.00"), 100000);
  assert.equal(toUnits(""), 0);
  assert.equal(toUnits("0.1") + toUnits("0.2"), toUnits("0.3"));
  assert.equal(fromUnits(125000), "12.50");
  assert.equal(fromUnits(123450), "12.345");
  assert.equal(fromUnits(120001), "12.0001");
  assert.equal(fromUnits(0), "0.00");
  assert.throws(() => toUnits("1e3"), /Not an amount/);
});

test("validate checks types, ranges, patterns and unknown arguments", () => {
  const schema = {
    type: "object",
    properties: {
      id: { type: "integer", minimum: 1 },
      status: { type: "string", enum: ["a", "b"], default: "a" },
      day: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
      note: { type: "string", maxLength: 3 },
    },
    required: ["id"],
    additionalProperties: false,
  };
  assert.deepEqual(validate(schema, { id: 2 }).value, { id: 2, status: "a" });
  assert.match(validate(schema, {}).problems.join(), /id is required/);
  assert.match(validate(schema, { id: 1.5 }).problems.join(), /whole number/);
  assert.match(validate(schema, { id: 0 }).problems.join(), /at least 1/);
  assert.match(validate(schema, { id: 1, status: "c" }).problems.join(), /one of/);
  assert.match(validate(schema, { id: 1, day: "2026-1-1" }).problems.join(), /wrong format/);
  assert.match(validate(schema, { id: 1, note: "abcd" }).problems.join(), /at most 3/);
  assert.match(validate(schema, { id: 1, constructor: 1 }).problems.join(), /unknown argument/);
  assert.match(validate(schema, ["x"]).problems.join(), /must be an object/);
});

test("confirmation state is signed, bound, single-use and expires", () => {
  let t = 1000;
  const c = createConfirmer({ now: () => t, ttlMs: 100 });
  const state = c.issue({ tool: "update_stock", args: { product_id: 1, stock_quantity: 5 }, fingerprint: "fp" });
  assert.equal(c.redeem(state, { tool: "update_stock", args: { stock_quantity: 5, product_id: 1 } }).fingerprint, "fp");
  assert.match(c.redeem(state, { tool: "update_stock", args: { product_id: 1, stock_quantity: 5 } }).reason, /already used/);

  const other = c.issue({ tool: "update_stock", args: { product_id: 1, stock_quantity: 5 }, fingerprint: "fp" });
  assert.match(c.redeem(other, { tool: "update_stock", args: { product_id: 1, stock_quantity: 50 } }).reason, /different change/);
  assert.match(c.redeem(other, { tool: "update_price", args: { product_id: 1, stock_quantity: 5 } }).reason, /different change/);

  const [body, mac] = c.issue({ tool: "x", args: {}, fingerprint: "f" }).split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url")), f: "other" })).toString("base64url");
  assert.match(c.redeem(`${forged}.${mac}`, { tool: "x", args: {} }).reason, /not valid/);
  assert.match(c.redeem("garbage", { tool: "x", args: {} }).reason, /not valid/);

  const late = c.issue({ tool: "x", args: {}, fingerprint: "f" });
  t += 101;
  assert.match(c.redeem(late, { tool: "x", args: {} }).reason, /expired/);
  assert.equal(canonical({ b: 1, a: [2, { d: 1, c: 2 }] }), '{"a":[2,{"c":2,"d":1}],"b":1}');
});

test("variation selectors, fillers and other invisible variants are removed and refused", () => {
  assert.equal(clean("Tea\u{E0100}\u{E0101}\uFE0F\u034F\u3164\u115F"), "Tea");
  assert.equal(clean("a\u1160b\uFFA0c\uFE00d\u180Be\u17B4f\u2800g\u{1D173}h\u{1BCA0}i"), "abcdefghi");
  assert.notEqual(plainTextProblem("ok\u{E0100}\u{E0155}"), "");
  for (const hidden of ["\u034F", "\u115F", "\u1160", "\u3164", "\uFFA0", "\uFE00", "\uFE0E", "\uFE0F", "\u{E0100}", "\u{E01EF}", "\u2800"]) {
    assert.match(plainTextProblem(`a${hidden}b`), /invisible/, `U+${hidden.codePointAt(0).toString(16)}`);
  }
  // U+FE0F after an emoji only asks for the colour form of the emoji, so it stays.
  assert.equal(clean("Gift \u2764\uFE0F box"), "Gift \u2764\uFE0F box");
  assert.equal(plainTextProblem("Thank you \u2764\uFE0F"), "");
  assert.equal(clean("\u0661\u0662 \u0634\u0627\u064A"), "\u0661\u0662 \u0634\u0627\u064A");
});

test("a 401 from a plain http store says that real stores need HTTPS", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ code: "woocommerce_rest_cannot_view", message: "Sorry" }), { status: 401 });
  const local = createClient({ apiBase: "http://localhost:8080/wp-json/wc/v3", key: "ck_x", secret: "cs_x", fetchImpl });
  await assert.rejects(local.get("/orders"), (error) => /Check WOO_CONSUMER_KEY/.test(error.message) && /only over HTTPS/.test(error.message));
  const secure = createClient({ apiBase: "https://shop.example.com/wp-json/wc/v3", key: "ck_x", secret: "cs_x", fetchImpl });
  await assert.rejects(secure.get("/orders"), (error) => /Check WOO_CONSUMER_KEY/.test(error.message) && !/HTTPS/.test(error.message));
});

test("a large answer is refused before it is read in full", async () => {
  let pulled = 0;
  const chunk = new Uint8Array(1024 * 1024).fill(0x20);
  const endless = () => new ReadableStream({ pull(c) { pulled++; c.enqueue(chunk); } });
  const client = (headers) => createClient({ apiBase: "https://shop.example.com/wp-json/wc/v3", key: "ck_x", secret: "cs_x", fetchImpl: async () => new Response(endless(), { status: 200, headers }) });
  await assert.rejects(client({ "content-length": String(50 * 1024 * 1024) }).get("/orders"), /too large/);
  assert.ok(pulled <= 1, `read ${pulled} chunks although the length was announced`);
  pulled = 0;
  await assert.rejects(client({}).get("/orders"), /too large/);
  assert.ok(pulled < 10, `read ${pulled} chunks of an endless answer`);
});

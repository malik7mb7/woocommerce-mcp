import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { VERSION } from "../src/version.js";
import { startFakeWoo, TEST_KEY, TEST_SECRET } from "./fake-woo.js";
import { root } from "./helpers.js";

const CLI = join(root, "src", "cli.js");

/** Run the CLI as a child process. Only the variables given here reach it. */
function run(args, { env = {}, input = "" } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

const storeEnv = (url, extra = {}) => ({ WOO_URL: url, WOO_CONSUMER_KEY: TEST_KEY, WOO_CONSUMER_SECRET: TEST_SECRET, ...extra });

test("--help and --version", async () => {
  const help = await run(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--allow-writes <list>/);
  assert.match(help.stdout, /WOO_CONSUMER_SECRET/);
  const version = await run(["--version"]);
  assert.equal(version.stdout.trim(), VERSION);
  assert.equal(VERSION, JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version);
});

test("missing settings exit with code 2 and a helpful message", async () => {
  const res = await run([]);
  assert.equal(res.code, 2);
  assert.match(res.stderr, /WOO_URL is not set/);
  assert.equal(res.stdout, "", "stdout stays clean for the protocol");
  const bad = await run(["--allow-writes=everything"], { env: storeEnv("https://shop.example.com") });
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /Unknown write group "everything"/);
  assert.match((await run(["--consumer-secret", "abc"])).stderr, /set WOO_CONSUMER_KEY and WOO_CONSUMER_SECRET in the environment/);
});

test("--check talks to the store and never prints the key", async (t) => {
  const fake = await startFakeWoo();
  t.after(() => fake.close());
  const ok = await run(["--check"], { env: storeEnv(fake.url) });
  assert.equal(ok.code, 0, ok.stderr);
  assert.match(ok.stderr, /Writes enabled: none \(read-only\)/);
  assert.match(ok.stderr, /Customer data: hidden/);
  assert.match(ok.stderr, /OK: the store answered\. It has 4 products\./);
  const bad = await run(["--check"], { env: storeEnv(fake.url, { WOO_CONSUMER_SECRET: "cs_wrong_secret_value_12345" }) });
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /FAILED: WooCommerce error 401/);
  for (const out of [ok.stdout, ok.stderr, bad.stdout, bad.stderr]) {
    assert.ok(!out.includes(TEST_KEY) && !out.includes(TEST_SECRET) && !out.includes("cs_wrong_secret_value_12345"));
  }
});

test("end to end over stdio: legacy handshake, list and call, then exit when stdin closes", async (t) => {
  const fake = await startFakeWoo();
  t.after(() => fake.close());
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "e2e", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_order", arguments: { id: 101 } } },
  ];
  const res = await run([], { env: storeEnv(fake.url), input: lines.map((l) => JSON.stringify(l)).join("\n") + "\n" });
  assert.equal(res.code, 0, res.stderr);
  const out = res.stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(out.map((m) => m.id), [1, 2, 3]);
  assert.equal(out[0].result.protocolVersion, "2025-11-25");
  assert.equal(out[1].result.tools.length, 9);
  assert.equal(out[2].result.structuredContent.total, "25.50");
  assert.equal(out[2].result.structuredContent.customer.personal_data, "hidden");
  assert.match(res.stderr, /woocommerce-mcp 0\.1\.0 started/);
  assert.ok(!res.stderr.includes(TEST_KEY) && !res.stderr.includes(TEST_SECRET));
});

test("end to end over stdio: modern requests with writes enabled", async (t) => {
  const fake = await startFakeWoo();
  t.after(() => fake.close());
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } };
  const lines = [
    { jsonrpc: "2.0", id: "a", method: "server/discover", params: { _meta: meta } },
    { jsonrpc: "2.0", id: "b", method: "tools/call", params: { name: "update_stock", arguments: { product_id: 11, stock_quantity: 9 }, _meta: meta } },
  ];
  const res = await run(["--allow-writes", "stock"], { env: storeEnv(fake.url), input: lines.map((l) => JSON.stringify(l)).join("\n") + "\n" });
  const out = Object.fromEntries(res.stdout.trim().split("\n").map((l) => JSON.parse(l)).map((m) => [m.id, m]));
  assert.ok(out.a.result.supportedVersions.includes("2026-07-28"));
  assert.equal(out.b.result.resultType, "input_required");
  assert.equal(fake.writes().length, 0);
  assert.match(res.stderr, /Writes enabled: stock/);
});

test("permissions.json lists every tool with the calls it makes and the key permission it needs", () => {
  const manifest = JSON.parse(readFileSync(join(root, "permissions.json"), "utf8"));
  const config = loadConfig({ WOO_URL: "https://shop.example.com", WOO_CONSUMER_KEY: "k", WOO_CONSUMER_SECRET: "s", WOO_ALLOW_WRITES: "orders,stock,prices,gateway-refunds" });
  const { tools } = createApp({ config, woo: {} });
  assert.deepEqual(Object.keys(manifest.tools).sort(), tools.map((t) => t.name).sort());
  for (const tool of tools) {
    const entry = manifest.tools[tool.name];
    assert.equal(entry.group, tool.group ?? null, tool.name);
    assert.equal(entry.key_permission, tool.permission.key, tool.name);
    assert.deepEqual(entry.calls, tool.permission.calls, tool.name);
    assert.equal(entry.key_permission === "read", !tool.plan, `${tool.name}: only write tools may need a Read/Write key`);
    for (const call of entry.calls) {
      if (!tool.plan) assert.match(call, /^GET /, `${tool.name} is read-only`);
    }
  }
});

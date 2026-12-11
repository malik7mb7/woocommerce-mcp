#!/usr/bin/env node
// Start the fake WooCommerce store used by the tests, so you can try the server without a real store.
// All data is invented. The keys below are fake and work only with this demo store.

import { startFakeWoo, TEST_KEY, TEST_SECRET } from "../test/fake-woo.js";

const port = Number(process.argv[2] ?? 8787);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  process.stderr.write("Usage: node scripts/demo-store.mjs [port]\n");
  process.exit(2);
}
const demo = await startFakeWoo({ port });
process.stdout.write(
  [
    `Demo store running at ${demo.url} (invented data). Press Ctrl+C to stop.`,
    "",
    "Use these settings in another terminal:",
    `  WOO_URL=${demo.url}`,
    `  WOO_CONSUMER_KEY=${TEST_KEY}`,
    `  WOO_CONSUMER_SECRET=${TEST_SECRET}`,
    "",
  ].join("\n"),
);

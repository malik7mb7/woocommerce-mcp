#!/usr/bin/env node
// Command line entry. stdout carries the MCP protocol, so messages for people go to stderr.

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createApp, INSTRUCTIONS } from "./app.js";
import { ConfigError, describe, loadConfig, parseArgs, WRITE_GROUPS } from "./config.js";
import { serveStdio } from "./protocol.js";
import { NAME, VERSION } from "./version.js";
import { createClient, WooError } from "./woo.js";
import { scrub } from "./text.js";

export const HELP = `${NAME} ${VERSION}
An MCP server for one WooCommerce store. Read-only unless you enable writes.

Usage:
  ${NAME}                 Start the MCP server on stdio (your MCP client runs this)
  ${NAME} --check         Check that the store answers, then exit
  ${NAME} --help          Show this help
  ${NAME} --version       Show the version

Options:
  --allow-writes <list>   Enable write tools, comma-separated: ${WRITE_GROUPS.join(", ")}
  --show-customer-data    Include customer names, emails, phones and addresses
  --confirm-mode <mode>   elicit (default): the client asks the user to approve each change
                          token: a weaker fallback for clients without elicitation

Environment:
  WOO_URL                 Store address, for example https://shop.example.com (required)
  WOO_CONSUMER_KEY        REST API consumer key (required)
  WOO_CONSUMER_SECRET     REST API consumer secret (required)
  WOO_ALLOW_WRITES, WOO_SHOW_CUSTOMER_DATA, WOO_CONFIRM_MODE   Same as the options above
  WOO_TIMEOUT_MS          Store request timeout (default 15000)
  WOO_MAX_CALLS_PER_MINUTE  Tool call limit (default 60)
`;

/** Run the command. Returns the exit code; when it starts the server, resolves when stdin closes. */
export async function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr, stdin = process.stdin, fetchImpl } = {}) {
  const say = (text) => stderr.write(text.endsWith("\n") ? text : text + "\n");
  let opts;
  let config;
  try {
    opts = parseArgs(argv);
    if (opts.help) {
      stdout.write(HELP);
      return 0;
    }
    if (opts.version) {
      stdout.write(`${VERSION}\n`);
      return 0;
    }
    config = loadConfig(env, opts);
  } catch (error) {
    if (error instanceof ConfigError) {
      say(`${NAME}: ${error.message}\nRun "${NAME} --help" for the settings.`);
      return 2;
    }
    throw error;
  }

  const woo = createClient({ ...config, fetchImpl });

  if (opts.check) {
    say(describe(config));
    try {
      const result = await woo.get("/products", { per_page: 1, _fields: "id" });
      say(`OK: the store answered. It has ${result.total ?? "an unknown number of"} products.`);
      return 0;
    } catch (error) {
      say(`FAILED: ${error instanceof WooError ? error.message : woo.scrub(String(error?.message ?? error))}`);
      return 1;
    }
  }

  say(`${NAME} ${VERSION} started.\n${describe(config)}`);
  const app = createApp({ config, woo, log: say });
  await serveStdio({ app, instructions: INSTRUCTIONS, input: stdin, output: stdout, log: say });
  return 0;
}

function isEntry() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntry()) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      const secrets = [process.env.WOO_CONSUMER_KEY, process.env.WOO_CONSUMER_SECRET];
      process.stderr.write(`${NAME}: unexpected error: ${scrub(String(error?.message ?? error), secrets).slice(0, 300)}\n`);
      process.exitCode = 1;
    },
  );
}

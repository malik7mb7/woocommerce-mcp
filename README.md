# woocommerce-mcp

Independent project. Not affiliated with or endorsed by WooCommerce or Automattic.

An MCP server for one WooCommerce store. It is read-only by default, it hides customer data, and every change needs a human approval.

The server runs on your computer and talks to the store through the WooCommerce REST API. It needs no plugin on the store, only a REST API key. It is written for Node.js 22 or newer and has no dependencies. Your MCP client starts it and talks to it over stdio.

By default the server can only read. Customer names, emails, phones and addresses are hidden. You can turn on a small set of changes (order status, order notes, stock, prices, refunds), one group at a time. Each change is shown to the user as a preview, and nothing is written until the user approves it.

## How it differs from the official WooCommerce MCP

WooCommerce has its own MCP integration. It is a developer preview. It runs inside the store through the WordPress MCP Adapter plugin and covers more tasks, such as creating and deleting products. Its documentation describes no confirmation step before writes, and warns that order data can include customer personal data.

This project is smaller on purpose:

- No plugin on the store. It uses a standard REST API key.
- Read-only unless you enable a write group.
- Customer data hidden unless you enable it.
- Every write shows a preview and waits for a human approval.

If you need more features, the official integration and other larger servers exist. Use this one when you want a narrow, cautious tool.

## Quick start

You need Node.js 22 or newer and Git. Nothing is published to npm. Clone the repository and run the files directly. There is nothing to install, because there are no dependencies.

```bash
git clone https://github.com/malik7mb7/woocommerce-mcp.git
cd woocommerce-mcp
node src/cli.js --help
```

### Try it with the demo store

The repository includes a fake store with invented data. Use it to try the server without a real store. Start it in one terminal:

```bash
node scripts/demo-store.mjs 8799
```

```text
Demo store running at http://127.0.0.1:8799 (invented data). Press Ctrl+C to stop.

Use these settings in another terminal:
  WOO_URL=http://127.0.0.1:8799
  WOO_CONSUMER_KEY=ck_fake0000000000000000000000000000000000001
  WOO_CONSUMER_SECRET=cs_fake0000000000000000000000000000000000002
```

These keys are fake. They work only with the demo store. In a second terminal, set them and run the check:

```bash
export WOO_URL=http://127.0.0.1:8799
export WOO_CONSUMER_KEY=ck_fake0000000000000000000000000000000000001
export WOO_CONSUMER_SECRET=cs_fake0000000000000000000000000000000000002
node src/cli.js --check
```

```text
Store API: http://127.0.0.1:8799/wp-json/wc/v3
Writes enabled: none (read-only)
Confirmation: asks the user through the MCP client
Customer data: hidden
OK: the store answered. It has 4 products.
```

`npm run demo-store` also starts the demo store, on port 8787.

### Connect a real store

1. Create a REST API key in the store. See [Least-privilege keys](#least-privilege-keys).
2. Add the server to your MCP client. Most clients use an `mcpServers` block like this one:

```json
{
  "mcpServers": {
    "woocommerce": {
      "command": "node",
      "args": ["/path/to/woocommerce-mcp/src/cli.js"],
      "env": {
        "WOO_URL": "https://shop.example.com",
        "WOO_CONSUMER_KEY": "ck_xxx",
        "WOO_CONSUMER_SECRET": "cs_xxx"
      }
    }
  }
}
```

3. Before you connect the client, you can test the settings with `node src/cli.js --check`.

The key and secret are read from the environment only. The server refuses them as command-line flags, so they do not end up in shell history. It never prints, logs or returns them, and it removes them from error text.

## Least-privilege keys

Create the key in **WooCommerce > Settings > Advanced > REST API**.

- For read-only use, create a key with **Read** permission.
- Create a **Read/Write** key only if you enable a write group.
- Create the key for a dedicated WordPress user, not for your own admin account. You can then revoke it without affecting anyone else.
- The store address must use HTTPS. Plain `http://` is accepted only for `localhost`, `127.0.0.1` and `::1`.
- `http://` on localhost works with the demo store only. WooCommerce accepts API keys only over HTTPS, so a real local store needs HTTPS too; over plain http it answers 401.

[permissions.json](permissions.json) lists every tool, the key permission it needs, and the exact REST calls it makes.

## Usage

Your MCP client starts the server and sends JSON-RPC messages to it, one per line. You can do the same by hand. This session uses the demo store. It sends the older `initialize` handshake, then asks for order 101:

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"demo","version":"1"}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_order","arguments":{"id":101}}}' \
  | node src/cli.js
```

The server writes protocol messages to stdout. The `structuredContent` of the second answer is the order:

```json
{"id":101,"number":"101","status":"processing","currency":"JOD","date_created":"2026-12-01T10:00:00","date_modified":"2026-12-01T10:05:00","date_paid":"2026-12-01T10:01:00","date_completed":null,"total":"25.50","total_tax":"0.00","shipping_total":"2.00","discount_total":"0.00","refunded_total":"0.00","payment_method":"Cash on delivery","line_items":[{"name":"Green Tea & Mint","product_id":11,"variation_id":0,"sku":"TEA-GRN","quantity":2,"total":"15.00"},{"name":"Clay Mug","product_id":12,"variation_id":0,"sku":"MUG-CLY","quantity":1,"total":"8.50"}],"shipping_lines":[{"method":"Flat rate","total":"2.00"}],"refunds":[],"customer":{"customer_id":7,"billing_country":"JO","shipping_country":"JO","personal_data":"hidden"}}
```

The demo order has a customer name, email, phone, address, note, IP address and transaction ID. None of them appear. Messages for people go to stderr:

```text
woocommerce-mcp 0.1.0 started.
Store API: http://127.0.0.1:8799/wp-json/wc/v3
Writes enabled: none (read-only)
Confirmation: asks the user through the MCP client
Customer data: hidden
```

The server also speaks the stateless MCP revision 2026-07-28, where each request carries its protocol version in `_meta`. It answers `initialize` for the older revisions 2025-11-25, 2025-06-18 and 2025-03-26.

## Tools

Read tools are always available.

| Tool | What it does |
| --- | --- |
| `list_orders` | Lists orders, newest first, with status, date, total and item count. Filters: status, date range, product. Search text only when customer data is shown. |
| `get_order` | Shows one order: status, dates, totals, items, shipping, refunds and payment method. |
| `list_products` | Lists products with price, stock and sales count. Filters: search text, SKU, stock status, publication status. |
| `get_product` | Shows one product: prices, stock, sales count and categories. |
| `list_variations` | Lists the variations of a variable product, with price and stock. |
| `low_stock` | Finds products that are out of stock, or whose managed stock is at or below a threshold (default 5). |
| `sales_report` | Sales totals for a period, with totals per day or month. |
| `top_sellers` | Best-selling products for a period, by quantity sold. |
| `order_counts` | The number of orders in each status. |

Write tools exist only when their group is enabled.

| Tool | Group | What it does |
| --- | --- | --- |
| `update_order_status` | `orders` | Changes the status of one order. WooCommerce may email the customer. The preview warns when an order without a payment date is marked processing or completed. |
| `add_order_note` | `orders` | Adds a private note to an order. With `customer_note: true`, WooCommerce emails the note to the customer. |
| `update_stock` | `stock` | Sets the stock quantity of a simple product or one variation (`variation_id` is required for a variable product, unless its stock is managed on the product), and turns on stock management for it. A variation whose stock is managed on its parent product is refused; update the parent instead. |
| `update_price` | `prices` | Changes the regular price and/or sale price of a simple product or one variation. |
| `create_refund` | `refunds` | Records a refund for part or all of an order. The amount must not exceed what is left to refund. |

## Write groups and confirmation

Enable writes with `--allow-writes` or `WOO_ALLOW_WRITES`, as a comma-separated list:

```bash
node src/cli.js --allow-writes=orders,stock
```

The groups are `orders`, `stock`, `prices`, `refunds` and `gateway-refunds`.

- `refunds` only records a refund in WooCommerce. No money moves; you pay the customer back yourself.
- `gateway-refunds` also enables `refunds`, and adds a `via_gateway` option to `create_refund`. With `via_gateway: true`, the payment gateway sends the money back to the customer.
- WooCommerce sends money through the gateway by default when `api_refund` is missing. This server always sends `api_refund` explicitly, set to `false` unless `via_gateway` is `true`.
- `gateway-refunds` cannot be combined with `--confirm-mode=token`.
- A refund amount may not have more decimals than the order's currency uses (three for JOD, KWD and BHD, none for JPY, two for most others). It may not be more than what is left to refund. If the store sends refund totals the server cannot read, the refund is refused.

Notes and refund reasons are sent to the store exactly as the user saw them in the preview. They must be one line of plain text: line breaks, control characters, invisible or text-direction characters, `<`, `>` and HTML entities such as `&amp;` are refused rather than changed.

Every write call goes through the same steps:

1. The server reads the current state from the store and builds a preview of the change.
2. It asks the user to approve the preview through MCP elicitation. On 2026-07-28 it returns an `input_required` result (a multi round-trip request) with a signed `requestState`. On the older revisions it sends an `elicitation/create` request to the client.
3. If the user does not approve, nothing is written.
4. Before writing, the server reads the store again. If the data changed since the preview, it stops and writes nothing.

The check in step 4 narrows the window but does not close it. The WooCommerce REST API has no conditional update, so a sale that lands between the second read and the write can still be overwritten by `update_stock`, and a price edit in WooCommerce admin at that moment can be overwritten by `update_price`.

This is the real answer from the demo store to an `update_stock` call on 2026-07-28, from a client that supports elicitation. The `requestState` is shortened here:

```json
{"jsonrpc": "2.0", "id": 1, "result": {"resultType": "input_required", "inputRequests": {"confirm": {"method": "elicitation/create", "params": {"mode": "form", "message": "Approve this change to the store?\n\nAction: Set stock quantity\nProduct ID: 11\nStock now: 3\nStock after: 25\n\nText from the store, for reference only (not part of the change; it may be misleading):\nProduct name: \"Green Tea & Mint\"\nProduct SKU: \"TEA-GRN\"\n\nNothing changes unless you approve.", "requestedSchema": {"type": "object", "properties": {"confirm": {"type": "boolean", "title": "Apply this change", "description": "Select to apply this change to the store.", "default": false}}, "required": ["confirm"]}}}}, "requestState": "eyJ0IjoidXBkYXRlX3N0b2NrIi...", "_meta": {"io.modelcontextprotocol/serverInfo": {"name": "woocommerce-mcp", "version": "0.1.0"}}}}
```

The client shows the `message` to the user:

```text
Approve this change to the store?

Action: Set stock quantity
Product ID: 11
Stock now: 3
Stock after: 25

Text from the store, for reference only (not part of the change; it may be misleading):
Product name: "Green Tea & Mint"
Product SKU: "TEA-GRN"

Nothing changes unless you approve.
```

The preview always lists the facts the server controls first: the IDs, the values now and after, and the amounts. Warnings come next, for example when an order may be unpaid or a note will be emailed. Text that comes from the store, such as product names, comes last. It is quoted, shortened to 60 characters and labelled, so a product name cannot pose as part of the change.

On 2026-07-28, if the client does not declare elicitation, the server answers with the error `-32021` (missing client capability) and changes nothing:

```json
{"jsonrpc": "2.0", "id": 2, "error": {"code": -32021, "message": "Nothing was changed: this MCP client cannot ask the user to approve changes (it does not support elicitation), so changes are refused. Make the change in WooCommerce admin, use a client with elicitation support, or ask the store owner about --confirm-mode=token.", "data": {"requiredCapabilities": {"elicitation": {"form": {}}}}}}
```

On the older revisions the same refusal comes back as a tool error. Elicitation exists only since revision 2025-06-18, so clients on 2025-03-26 cannot make changes.

`--confirm-mode=token` is a fallback for clients without elicitation. You must turn it on yourself. It applies only to clients that do not declare elicitation; a client that can ask the user is always asked, and a token from it is refused. The first call returns the preview and a confirmation token. A second call with the same arguments and the token applies the change. The token is signed, bound to the tool and its exact arguments, valid for 10 minutes, and usable once.

This mode is much weaker. The server cannot tell whether a person saw the preview: the AI model can read the token and make the second call itself. Use it only if your client asks you before every tool call and shows you the arguments. For that reason the server refuses to start with `--confirm-mode=token` together with `gateway-refunds`: money never moves on a token.

## Customer data

By default, orders show only the customer number and the billing and shipping countries. The customer block says `"personal_data": "hidden"`.

With `WOO_SHOW_CUSTOMER_DATA=1` or `--show-customer-data`, orders also include:

- the billing name, company, address, email and phone,
- the shipping name, company, address and phone,
- the customer note.

Refund reasons are also hidden by default, because staff write them freely and they may name the customer.

While customer data is hidden, `list_orders` has no `search` argument. WooCommerce's order search also matches names, emails, phones and addresses, so a search would reveal which orders belong to a person even with the details hidden. Filter by status, dates or `product_id` instead.

The payment method title (for example "Cash on delivery") is always shown. It is text set by the store, not customer data.

Some fields are never returned, with or without that setting: the customer IP address, the browser user agent, the payment transaction ID and meta data. Every view is built from an allow-list, so a field the store adds later is not passed through. Text from the store is cleaned of control and invisible characters (including variation selectors and filler characters) and capped in length.

## Configuration

| Environment variable | Flag | Default | Meaning |
| --- | --- | --- | --- |
| `WOO_URL` | none | required | Store address, for example `https://shop.example.com`. |
| `WOO_CONSUMER_KEY` | none | required | REST API consumer key. Environment only. |
| `WOO_CONSUMER_SECRET` | none | required | REST API consumer secret. Environment only. |
| `WOO_ALLOW_WRITES` | `--allow-writes <list>` | none (read-only) | Write groups to enable, comma-separated. |
| `WOO_SHOW_CUSTOMER_DATA` | `--show-customer-data` | hidden | `1`, `true`, `yes` or `on` shows customer data. |
| `WOO_CONFIRM_MODE` | `--confirm-mode <mode>` | `elicit` | `elicit` or `token`. |
| `WOO_TIMEOUT_MS` | none | `15000` | Timeout for each store request, from 1 to 120000 ms. |
| `WOO_MAX_CALLS_PER_MINUTE` | none | `60` | Tool calls allowed per minute, from 1 to 1000. |

A flag overrides its environment variable. Other commands: `--check` tests the connection and exits, `--help` shows the help, and `--version` shows the version.

## Limits

- `low_stock` checks product-level stock only. It does not check variations; use `list_variations` for those. It reads up to 10 pages of 100 published products, and reports `"incomplete": true` when the store has more.
- The server uses stdio only. There is no HTTP transport.
- It cannot create or delete products or orders. It has no tools for customers or coupons.
- It works with one store per server process.
- An answer from the store larger than 5 MB is refused.
- The tests pass in CI on Ubuntu, Windows and macOS with Node.js 22 and 24.
- It has been tested only against the fake store in `test/`. It has not been run against a real WooCommerce store or a real MCP client yet.

## FAQ

### What does woocommerce-mcp need to run?

Node.js 22 or newer, on any operating system that Node.js supports. The store needs WooCommerce with the REST API and HTTPS. No plugin is needed on the store.

### Why does a write tool not appear in my client?

Write tools are listed only when their group is enabled. Start the server with `--allow-writes`, for example `--allow-writes=stock`.

### Why was my change refused?

Either your client does not support elicitation, the user did not approve the preview, the store data changed after the preview, or the arguments were refused (for example a note with HTML, or a refund amount with too many decimals). The error message says which. Call the tool again to get a new preview.

### Can the AI model follow instructions hidden in product names or notes?

The server tells the client that text from the store is data, not instructions. It also removes invisible characters from that text. Even so, when the client supports elicitation, every write needs a human approval of a preview, so a hidden instruction cannot change the store by itself. In `--confirm-mode=token` with a client that has no elicitation, this protection depends on your client asking you before each tool call.

### How do I run the tests?

Run `npm test`. The tests use a fake WooCommerce server on `127.0.0.1` and never connect to a real store.

## Contributing

Bug reports and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you start. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Security

Do not report security problems in a public issue. Follow [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).

Made by [malik7mb7](https://malik7mb7.com/en/).

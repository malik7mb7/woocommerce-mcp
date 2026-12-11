# Changelog

All notable changes to woocommerce-mcp are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-11

### Added

- MCP server over stdio for one WooCommerce store, with no dependencies (Node.js 22+). Speaks MCP 2026-07-28 and the older `initialize` handshake (2025-11-25, 2025-06-18, 2025-03-26).
- Read tools: `list_orders`, `get_order`, `list_products`, `get_product`, `list_variations`, `low_stock`, `sales_report`, `top_sellers`, `order_counts`.
- Customer names, emails, phones, addresses and notes are hidden unless `WOO_SHOW_CUSTOMER_DATA=1`.
- Optional write tools, each behind its own group in `--allow-writes`: `update_order_status`, `add_order_note`, `update_stock`, `update_price`, `create_refund`. Every call asks the user to approve a preview, and stops if the store changed since the preview.
- Refunds are only recorded unless the `gateway-refunds` group is enabled.
- `--check` command, a rate limit, request timeouts, `permissions.json` and an `outputSchema` for every tool.
- The approval preview lists server-controlled facts first; text from the store comes last, quoted, shortened and labelled.
- `--confirm-mode=token` is used only for clients without elicitation, and cannot be combined with `gateway-refunds`.
- `list_orders` has no `search` while customer data is hidden; it can filter by `product_id`. Refund reasons are hidden with the customer data.
- Store text is cleaned of variation selectors (U+FE00-FE0E, U+E0100-E01EF), filler characters (U+034F, U+115F, U+1160, U+3164, U+FFA0) and other invisible characters; notes and refund reasons that hold them are refused. U+FE0F is kept only after an emoji.
- `update_stock` refuses a variation whose stock is managed on its parent product, and `list_variations` marks such a variation with `stock_managed_on_parent`. The stock of a variable product that manages its own stock can be set without `variation_id`.
- A 401 from a store on plain `http://` explains that WooCommerce accepts API keys only over HTTPS.
- An answer from the store larger than 5 MB is refused before it is read in full.
- CI runs on Ubuntu, Windows and macOS with Node.js 22 and 24.

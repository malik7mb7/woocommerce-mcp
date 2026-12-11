# Changelog

All notable changes to woocommerce-mcp are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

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

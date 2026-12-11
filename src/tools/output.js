// Output schemas for structuredContent. Top-level fields only; the views in views.js fill them.

const S = { type: "string" };
const I = { type: "integer" };
const B = { type: "boolean" };
const O = { type: "object" };
const A = { type: "array" };
const obj = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required });

const pageOf = (key) => obj({ page: I, per_page: I, total: I, total_pages: I, [key]: A });
const range = { period: S, date_min: S, date_max: S };

export const READ_OUTPUT = {
  list_orders: pageOf("orders"),
  get_order: obj(
    {
      id: I, number: S, status: S, currency: S, date_created: { type: ["string", "null"] }, date_modified: { type: ["string", "null"] },
      date_paid: { type: ["string", "null"] }, date_completed: { type: ["string", "null"] }, total: S, total_tax: S, shipping_total: S,
      discount_total: S, refunded_total: S, payment_method: S, line_items: A, shipping_lines: A, refunds: A, customer: O,
    },
  ),
  list_products: pageOf("products"),
  get_product: obj(
    { id: I, name: S, sku: S, type: S, status: S, price: S, regular_price: S, sale_price: S, on_sale: B, stock_status: S, manage_stock: B, stock_quantity: { type: ["integer", "null"] }, total_sales: I, categories: A, variations: I },
    ["id", "name", "sku", "type", "status", "price", "stock_status", "manage_stock", "stock_quantity"],
  ),
  list_variations: { ...pageOf("variations"), properties: { ...pageOf("variations").properties, product_id: I }, required: [...pageOf("variations").required, "product_id"] },
  low_stock: obj({ threshold: I, checked_pages: I, incomplete: B, products: A, more: I }, ["threshold", "checked_pages", "incomplete", "products"]),
  sales_report: obj(
    { ...range, total_sales: S, net_sales: S, average_sales: S, total_orders: I, total_items: I, total_tax: S, total_shipping: S, total_refunds: I, total_discount: S, grouped_by: S, totals: O },
    ["total_sales", "net_sales", "total_orders", "totals"],
  ),
  top_sellers: obj({ ...range, products: A }, ["products"]),
  order_counts: obj({ statuses: A, total: I }),
};

// A write tool returns either the result of the change or, in token mode, a preview with a token.
const preview = { confirmation_required: B, preview: S, confirm_token: S, expires_in_seconds: I };
export const WRITE_OUTPUT = {
  update_order_status: obj({ changed: B, previous_status: S, order: O, ...preview }, []),
  add_order_note: obj({ added: B, note_id: I, order_id: I, customer_note: B, ...preview }, []),
  update_stock: obj({ changed: B, previous_stock: { type: ["integer", "null"] }, item: O, ...preview }, []),
  update_price: obj({ changed: B, previous: O, item: O, ...preview }, []),
  create_refund: obj({ refunded: B, refund_id: I, order_id: I, amount: S, currency: S, via_gateway: B, ...preview }, []),
};

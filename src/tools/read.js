// Read-only tools. None of them changes anything in the store.

import { orderDetail, orderSummary, productView, variationView } from "../views.js";
import { storeText } from "../text.js";

export const ORDER_STATUSES = ["pending", "processing", "on-hold", "completed", "cancelled", "refunded", "failed"];
const DAY = "^\\d{4}-\\d{2}-\\d{2}$";
const DATE_OR_TIME = "^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}:\\d{2})?$";

const READ_HINTS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

export const idSchema = (description) => ({ type: "integer", minimum: 1, maximum: 2147483647, description });
const pageSchema = { type: "integer", minimum: 1, maximum: 1000, default: 1, description: "Page number, starting at 1" };
const perPageSchema = { type: "integer", minimum: 1, maximum: 50, default: 20, description: "Results per page (1-50)" };
const periodSchema = { type: "string", enum: ["week", "month", "last_month", "year"], description: "A preset period. Leave out to use date_min and date_max." };
const dayMin = { type: "string", pattern: DAY, description: "First day, YYYY-MM-DD" };
const dayMax = { type: "string", pattern: DAY, description: "Last day, YYYY-MM-DD" };

const objectSchema = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });

/** WooCommerce wants a full ISO 8601 time for after/before. */
const isoTime = (text, endOfDay) => (text && text.length === 10 ? `${text}T${endOfDay ? "23:59:59" : "00:00:00"}` : text);

function page(result, args, key, items) {
  return {
    page: args.page,
    per_page: args.per_page,
    total: result.total ?? items.length,
    total_pages: result.totalPages ?? 1,
    [key]: items,
  };
}

function reportRange(args) {
  if (args.period && (args.date_min || args.date_max)) throw new Error("Use either period or date_min/date_max, not both.");
  if (!args.period && !(args.date_min && args.date_max) && (args.date_min || args.date_max)) throw new Error("Give both date_min and date_max.");
  if (args.date_min && args.date_max && args.date_min > args.date_max) throw new Error("date_min must not be after date_max.");
  return args.period ? { period: args.period } : args.date_min ? { date_min: args.date_min, date_max: args.date_max } : { period: "week" };
}

export function readTools({ showCustomerData = false } = {}) {
  // WooCommerce's order search also matches names, emails, phones and addresses. While customer data is
  // hidden, a search would still reveal who bought what (search an email, see which orders match),
  // so the search argument exists only when customer data is shown.
  const orderFilters = {
    status: { type: "string", enum: ["any", ...ORDER_STATUSES], default: "any", description: "Order status" },
    after: { type: "string", pattern: DATE_OR_TIME, description: "Only orders created after this day or time (YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS)" },
    before: { type: "string", pattern: DATE_OR_TIME, description: "Only orders created before this day or time" },
    product_id: idSchema("Only orders that contain this product"),
    ...(showCustomerData ? { search: { type: "string", minLength: 1, maxLength: 100, description: "Text to search for, including customer names and emails" } } : {}),
    page: pageSchema,
    per_page: perPageSchema,
  };
  return [
    {
      name: "list_orders",
      title: "List orders",
      description: showCustomerData
        ? "List orders, newest first, with status, date, total, item count and customer name and email. Filter by status, dates, product or search text."
        : "List orders, newest first, with status, date, total and item count. Filter by status, dates or product. Customer details are hidden, so searching by customer is not available.",
      inputSchema: objectSchema(orderFilters),
      annotations: READ_HINTS,
      permission: { key: "read", calls: ["GET /wc/v3/orders"] },
      async run(args, { woo, config }) {
        const result = await woo.get("/orders", {
          status: args.status,
          after: isoTime(args.after, false),
          before: isoTime(args.before, true),
          product: args.product_id,
          search: args.search,
          page: args.page,
          per_page: args.per_page,
        });
        const orders = (Array.isArray(result.data) ? result.data : []).map((o) => orderSummary(o, config));
        return page(result, args, "orders", orders);
      },
    },
    {
      name: "get_order",
      title: "Get one order",
      description: "Show one order: status, dates, totals, items, shipping, refunds and payment method. Customer details are hidden unless enabled.",
      inputSchema: objectSchema({ id: idSchema("Order ID") }, ["id"]),
      annotations: READ_HINTS,
      permission: { key: "read", calls: ["GET /wc/v3/orders/{id}"] },
      async run(args, { woo, config }) {
        const { data } = await woo.get(`/orders/${args.id}`);
        return orderDetail(data, config);
      },
    },
    {
      name: "list_products",
      title: "List products",
      description: "List products with price, stock and sales count. Search by text or SKU, or filter by stock status.",
      inputSchema: objectSchema({
        search: { type: "string", minLength: 1, maxLength: 100, description: "Text to search for in product names" },
        sku: { type: "string", minLength: 1, maxLength: 100, description: "Exact SKU" },
        stock_status: { type: "string", enum: ["instock", "outofstock", "onbackorder"], description: "Stock status" },
        status: { type: "string", enum: ["any", "publish", "draft", "pending", "private"], default: "any", description: "Publication status" },
        page: pageSchema,
        per_page: perPageSchema,
      }),
      annotations: READ_HINTS,
      permission: { key: "read", calls: ["GET /wc/v3/products"] },
      async run(args, { woo }) {
        const result = await woo.get("/products", {
          search: args.search,
          sku: args.sku,
          stock_status: args.stock_status,
          status: args.status,
          page: args.page,
          per_page: args.per_page,
        });
        const products = (Array.isArray(result.data) ? result.data : []).map(productView);
        return page(result, args, "products", products);
      },
    },
    {
      name: "get_product",
      title: "Get one product",
      description: "Show one product: prices, stock, sales count and categories. For a variable product, use list_variations to see each variation.",
      inputSchema: objectSchema({ id: idSchema("Product ID") }, ["id"]),
      annotations: READ_HINTS,
      permission: { key: "read", calls: ["GET /wc/v3/products/{id}"] },
      async run(args, { woo }) {
        const { data } = await woo.get(`/products/${args.id}`);
        return productView(data);
      },
    },
    {
      name: "list_variations",
      title: "List product variations",
      description: "List the variations of a variable product (for example sizes or colors) with price and stock.",
      inputSchema: objectSchema({ product_id: idSchema("Product ID of the variable product"), page: pageSchema, per_page: perPageSchema }, ["product_id"]),
      annotations: READ_HINTS,
      permission: { key: "read", calls: ["GET /wc/v3/products/{id}/variations"] },
      async run(args, { woo }) {
        const result = await woo.get(`/products/${args.product_id}/variations`, { page: args.page, per_page: args.per_page });
        const variations = (Array.isArray(result.data) ? result.data : []).map(variationView);
        return { product_id: args.product_id, ...page(result, args, "variations", variations) };
      },
    },
    {
      name: "low_stock",
      title: "Low stock",
      description: "Find products that are out of stock, or whose managed stock is at or below a threshold. Checks product-level stock only; variations are not included (use list_variations).",
      inputSchema: objectSchema({ threshold: { type: "integer", minimum: 0, maximum: 100000, default: 5, description: "Report stock at or below this number" } }),
      annotations: READ_HINTS,
      permission: { key: "read", calls: ["GET /wc/v3/products"] },
      async run(args, { woo }) {
        const MAX_PAGES = 10;
        const found = [];
        let pageNo = 1;
        let totalPages = 1;
        do {
          const result = await woo.get("/products", { per_page: 100, page: pageNo, status: "publish", orderby: "id", order: "asc" });
          totalPages = result.totalPages ?? 1;
          for (const product of Array.isArray(result.data) ? result.data : []) {
            const low = product.stock_status === "outofstock" || (product.manage_stock === true && Number.isInteger(product.stock_quantity) && product.stock_quantity <= args.threshold);
            if (low) found.push(productView(product));
          }
          pageNo++;
        } while (pageNo <= totalPages && pageNo <= MAX_PAGES);
        found.sort((a, b) => (a.stock_quantity ?? -1) - (b.stock_quantity ?? -1));
        return {
          threshold: args.threshold,
          checked_pages: pageNo - 1,
          incomplete: totalPages > MAX_PAGES,
          products: found.slice(0, 200),
          ...(found.length > 200 ? { more: found.length - 200 } : {}),
        };
      },
    },
    {
      name: "sales_report",
      title: "Sales report",
      description: "Sales totals for a period: gross and net sales, orders, items, tax, shipping, refunds and discounts, with totals per day or month.",
      inputSchema: objectSchema({ period: periodSchema, date_min: dayMin, date_max: dayMax }),
      annotations: READ_HINTS,
      permission: { key: "read", calls: ["GET /wc/v3/reports/sales"] },
      async run(args, { woo }) {
        const range = reportRange(args);
        const { data } = await woo.get("/reports/sales", range);
        const r = Array.isArray(data) ? data[0] ?? {} : data ?? {};
        const totals = {};
        for (const [day, t] of Object.entries(r.totals ?? {}).slice(0, 400)) {
          totals[storeText(day, 20)] = { sales: storeText(t?.sales, 32), orders: Number(t?.orders) || 0, items: Number(t?.items) || 0 };
        }
        return {
          ...range,
          total_sales: storeText(r.total_sales, 32),
          net_sales: storeText(r.net_sales, 32),
          average_sales: storeText(r.average_sales, 32),
          total_orders: Number(r.total_orders) || 0,
          total_items: Number(r.total_items) || 0,
          total_tax: storeText(r.total_tax, 32),
          total_shipping: storeText(r.total_shipping, 32),
          total_refunds: Number(r.total_refunds) || 0,
          total_discount: storeText(r.total_discount, 32),
          grouped_by: storeText(r.totals_grouped_by, 10),
          totals,
        };
      },
    },
    {
      name: "top_sellers",
      title: "Top sellers",
      description: "Best-selling products for a period, by quantity sold.",
      inputSchema: objectSchema({ period: periodSchema, date_min: dayMin, date_max: dayMax }),
      annotations: READ_HINTS,
      permission: { key: "read", calls: ["GET /wc/v3/reports/top_sellers"] },
      async run(args, { woo }) {
        const range = reportRange(args);
        const { data } = await woo.get("/reports/top_sellers", range);
        const products = (Array.isArray(data) ? data : []).slice(0, 100).map((p) => ({
          product_id: Number(p.product_id) || 0,
          name: storeText(p.title ?? p.name, 200),
          quantity: Number(p.quantity) || 0,
        }));
        return { ...range, products };
      },
    },
    {
      name: "order_counts",
      title: "Order counts by status",
      description: "How many orders the store has in each status (pending, processing, completed and so on).",
      inputSchema: objectSchema({}),
      annotations: READ_HINTS,
      permission: { key: "read", calls: ["GET /wc/v3/reports/orders/totals"] },
      async run(_args, { woo }) {
        const { data } = await woo.get("/reports/orders/totals");
        const statuses = (Array.isArray(data) ? data : []).slice(0, 50).map((s) => ({ status: storeText(s.slug, 40), name: storeText(s.name, 80), count: Number(s.total) || 0 }));
        return { statuses, total: statuses.reduce((acc, s) => acc + s.count, 0) };
      },
    },
  ];
}

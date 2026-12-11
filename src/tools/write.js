// Write tools. Each one is listed only when its group is enabled, and each call needs a human
// confirmation (see app.js). A tool here never writes by itself: plan() reads the current state
// and describes the change; the app calls apply() only after the user agreed and the state is unchanged.
//
// A plan describes the change in three parts, so text from the store can never pose as a fact:
//   facts:    values the server controls (IDs from the arguments, validated amounts, statuses from a fixed list)
//   warnings: server-written cautions
//   store:    text that comes from the store (names, SKUs), shown last, quoted and labelled

import { digest } from "../confirm.js";
import { currencyDecimals, decimalsOf, DECIMAL, fromUnits, toUnits } from "../money.js";
import { plainTextProblem } from "../text.js";
import { orderSummary, productView, refundedUnits, variationView } from "../views.js";
import { idSchema, ORDER_STATUSES } from "./read.js";

export const SETTABLE_STATUSES = ["pending", "processing", "on-hold", "completed", "cancelled", "failed"];
const REFUNDABLE_STATUSES = new Set(["processing", "completed", "on-hold"]);
const PAID_STATUSES = new Set(["processing", "completed"]);

const objectSchema = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const hints = (destructive, idempotent) => ({ readOnlyHint: false, destructiveHint: destructive, idempotentHint: idempotent, openWorldHint: true });

/** A status from the store, only if it is one of the known statuses. */
const knownStatus = (value) => (ORDER_STATUSES.includes(value) || value === "checkout-draft" ? value : "unknown");
/** A currency code from the store, only if it looks like one. */
const currencyCode = (value) => (/^[A-Z]{3}$/.test(String(value ?? "")) ? value : "unknown currency");
/** A price from the store, only if it is a plain amount. */
const amountOrNone = (value) => (value === "" || value === null || value === undefined ? "(none)" : DECIMAL.test(String(value)) ? String(value) : "(unreadable)");

function checkPlainText(value, field) {
  const problem = plainTextProblem(value);
  if (problem) throw new Error(`${field} ${problem}. It is sent to the store exactly as previewed, so it is not changed for you.`);
}

/** Read a product, or one variation of it. */
async function loadItem(woo, productId, variationId) {
  const { data: product } = await woo.get(`/products/${productId}`);
  const store = [["Product name", product.name], ["Product SKU", product.sku]];
  if (!variationId) return { path: `/products/${productId}`, item: product, view: productView, product, store };
  const { data: variation } = await woo.get(`/products/${productId}/variations/${variationId}`);
  const options = (variation.attributes ?? []).map((a) => a?.option).filter(Boolean).join(", ");
  store.push(["Variation", options], ["Variation SKU", variation.sku]);
  return { path: `/products/${productId}/variations/${variationId}`, item: variation, view: variationView, product, store };
}

const productFacts = (args) => [["Product ID", args.product_id], ...(args.variation_id ? [["Variation ID", args.variation_id]] : [])];

export function writeTools({ writes, confirmMode }) {
  const tools = [];

  if (writes.has("orders")) {
    tools.push({
      name: "update_order_status",
      title: "Change order status",
      group: "orders",
      description: "Change the status of one order (for example processing to completed). Needs the user's confirmation. WooCommerce may email the customer about the new status, and cancelling can return stock.",
      inputSchema: objectSchema({ id: idSchema("Order ID"), status: { type: "string", enum: SETTABLE_STATUSES, description: "New status" } }, ["id", "status"]),
      annotations: hints(true, true),
      permission: { key: "read_write", calls: ["GET /wc/v3/orders/{id}", "PUT /wc/v3/orders/{id}"] },
      async plan(args, { woo, config }) {
        const { data: order } = await woo.get(`/orders/${args.id}`);
        const current = knownStatus(order.status);
        if (current === args.status) throw new Error(`Order ${args.id} already has the status "${current}". Nothing to change.`);
        if (current === "refunded") throw new Error(`Order ${args.id} is refunded. Change it in WooCommerce admin if you really need to.`);
        const warnings = ["WooCommerce may email the customer about the new status."];
        if (PAID_STATUSES.has(args.status) && !PAID_STATUSES.has(current) && !order.date_paid) {
          warnings.push(`The store has no payment date for this order: it may be UNPAID. Marking it "${args.status}" can ship goods that were not paid for.`);
        }
        if (args.status === "cancelled") warnings.push("Cancelling can return the items to stock.");
        return {
          action: "Change order status",
          facts: [["Order ID", args.id], ["Status now", current], ["Status after", args.status], ["Order total", `${amountOrNone(order.total)} ${currencyCode(order.currency)}`]],
          warnings,
          store: [["Order number", order.number]],
          fingerprint: digest({ status: order.status, modified: order.date_modified_gmt ?? order.date_modified ?? null, paid: order.date_paid ?? null }),
          apply: async () => {
            const { data } = await woo.put(`/orders/${args.id}`, { status: args.status });
            return { changed: true, previous_status: current, order: orderSummary(data, config) };
          },
        };
      },
    });

    tools.push({
      name: "add_order_note",
      title: "Add an order note",
      group: "orders",
      description: "Add a note to an order. A private note is seen only by shop staff. With customer_note set to true, WooCommerce emails the note to the customer. The note must be one line of plain text (no HTML). Needs the user's confirmation.",
      inputSchema: objectSchema({
        id: idSchema("Order ID"),
        note: { type: "string", minLength: 1, maxLength: 1000, description: "Note text: one line of plain text, no HTML" },
        customer_note: { type: "boolean", default: false, description: "true emails the note to the customer" },
      }, ["id", "note"]),
      annotations: hints(false, false),
      permission: { key: "read_write", calls: ["GET /wc/v3/orders/{id}", "POST /wc/v3/orders/{id}/notes"] },
      async plan(args, { woo }) {
        checkPlainText(args.note, "note");
        const { data: order } = await woo.get(`/orders/${args.id}`);
        return {
          action: args.customer_note ? "Email a note to the customer" : "Add a private note (staff only, no email)",
          facts: [["Order ID", args.id], ["Note (sent exactly as shown)", JSON.stringify(args.note)]],
          warnings: args.customer_note ? ["The customer will receive this note by email. This cannot be undone."] : [],
          store: [["Order number", order.number]],
          fingerprint: digest({ id: order.id }),
          apply: async () => {
            const { data } = await woo.post(`/orders/${args.id}/notes`, { note: args.note, customer_note: args.customer_note });
            return { added: true, note_id: Number(data?.id) || 0, order_id: args.id, customer_note: args.customer_note };
          },
        };
      },
    });
  }

  if (writes.has("stock")) {
    tools.push({
      name: "update_stock",
      title: "Set stock quantity",
      group: "stock",
      description: "Set the stock quantity of a simple product, or of one variation of a variable product (variation_id is then required, unless the stock is managed on the product itself). Turns on stock management for it. Needs the user's confirmation.",
      inputSchema: objectSchema({
        product_id: idSchema("Product ID"),
        variation_id: idSchema("Variation ID, required for a variable product"),
        stock_quantity: { type: "integer", minimum: 0, maximum: 10000000, description: "New stock quantity" },
      }, ["product_id", "stock_quantity"]),
      annotations: hints(true, true),
      permission: { key: "read_write", calls: ["GET /wc/v3/products/{id}", "GET /wc/v3/products/{id}/variations/{vid}", "PUT /wc/v3/products/{id}", "PUT /wc/v3/products/{id}/variations/{vid}"] },
      async plan(args, { woo }) {
        const target = await loadItem(woo, args.product_id, args.variation_id);
        if (!args.variation_id && target.product.type === "variable" && target.product.manage_stock !== true) throw new Error(`Product ${args.product_id} is a variable product. Its stock is set per variation: give variation_id (see list_variations).`);
        // WooCommerce sends "parent" for a variation that uses the stock of its product.
        // Writing to the variation would give it a stock count of its own, so refuse.
        if (args.variation_id && target.item.manage_stock === "parent") throw new Error(`Stock for variation ${args.variation_id} is managed on the parent product (ID ${args.product_id}). Update the parent product's stock instead: call update_stock without variation_id.`);
        const managed = target.item.manage_stock === true;
        const quantity = Number.isInteger(target.item.stock_quantity) ? target.item.stock_quantity : null;
        if (managed && quantity === args.stock_quantity) throw new Error(`The stock is already ${args.stock_quantity}. Nothing to change.`);
        return {
          action: "Set stock quantity",
          facts: [...productFacts(args), ["Stock now", managed && quantity !== null ? quantity : "not tracked"], ["Stock after", args.stock_quantity]],
          warnings: managed ? [] : ["Stock tracking will be turned on for this item."],
          store: target.store,
          fingerprint: digest({ manage: target.item.manage_stock ?? null, qty: target.item.stock_quantity ?? null }),
          apply: async () => {
            const { data } = await woo.put(target.path, { manage_stock: true, stock_quantity: args.stock_quantity });
            return { changed: true, previous_stock: managed ? quantity : null, item: target.view(data) };
          },
        };
      },
    });
  }

  if (writes.has("prices")) {
    tools.push({
      name: "update_price",
      title: "Change price",
      group: "prices",
      description: "Change the regular price and/or sale price of a simple product or of one variation. An empty sale_price ends the sale. Needs the user's confirmation.",
      inputSchema: objectSchema({
        product_id: idSchema("Product ID"),
        variation_id: idSchema("Variation ID, for one variation of a variable product"),
        regular_price: { type: "string", pattern: DECIMAL.source, description: "New regular price, for example 12.50" },
        sale_price: { type: "string", pattern: `(${DECIMAL.source})|^$`, description: "New sale price, or an empty string to end the sale" },
      }, ["product_id"]),
      annotations: hints(true, true),
      permission: { key: "read_write", calls: ["GET /wc/v3/products/{id}", "GET /wc/v3/products/{id}/variations/{vid}", "PUT /wc/v3/products/{id}", "PUT /wc/v3/products/{id}/variations/{vid}"] },
      async plan(args, { woo }) {
        if (args.regular_price === undefined && args.sale_price === undefined) throw new Error("Give regular_price, sale_price, or both.");
        const target = await loadItem(woo, args.product_id, args.variation_id);
        if (!args.variation_id && target.product.type === "variable") throw new Error(`Product ${args.product_id} is a variable product. Its prices are set per variation: give variation_id (see list_variations).`);
        if (!args.variation_id && target.product.type !== "simple" && target.product.type !== "external") throw new Error(`Prices of this product type are not supported.`);
        const oldRegular = target.item.regular_price ?? "";
        const oldSale = target.item.sale_price ?? "";
        for (const value of [oldRegular, oldSale]) {
          if (value !== "" && !DECIMAL.test(String(value))) throw new Error("The store sent a price in an unexpected format. Change it in WooCommerce admin.");
        }
        const newRegular = args.regular_price ?? oldRegular;
        const newSale = args.sale_price ?? oldSale;
        if (newSale !== "" && newRegular !== "" && toUnits(newSale) >= toUnits(newRegular)) throw new Error(`The sale price (${newSale}) must be lower than the regular price (${newRegular}).`);
        if (newSale !== "" && newRegular === "") throw new Error("A sale price needs a regular price.");
        if (newRegular === oldRegular && newSale === oldSale) throw new Error("The prices are already set to these values. Nothing to change.");
        const facts = productFacts(args);
        if (newRegular !== oldRegular) facts.push(["Regular price now", amountOrNone(oldRegular)], ["Regular price after", amountOrNone(newRegular)]);
        if (newSale !== oldSale) facts.push(["Sale price now", amountOrNone(oldSale)], ["Sale price after", amountOrNone(newSale)]);
        const body = {};
        if (args.regular_price !== undefined) body.regular_price = args.regular_price;
        if (args.sale_price !== undefined) body.sale_price = args.sale_price;
        return {
          action: "Change price",
          facts,
          warnings: [],
          store: target.store,
          fingerprint: digest({ regular: oldRegular, sale: oldSale }),
          apply: async () => {
            const { data } = await woo.put(target.path, body);
            return { changed: true, previous: { regular_price: oldRegular, sale_price: oldSale }, item: target.view(data) };
          },
        };
      },
    });
  }

  if (writes.has("refunds")) {
    // Never in token mode: config.js refuses that combination, and this is a second lock.
    const gateway = writes.has("gateway-refunds") && confirmMode !== "token";
    const properties = {
      order_id: idSchema("Order ID"),
      amount: { type: "string", pattern: DECIMAL.source, description: "Amount to refund, for example 5.00, with no more decimals than the currency uses" },
      reason: { type: "string", maxLength: 500, default: "", description: "Reason, shown in the order: one line of plain text, no HTML" },
    };
    if (gateway) properties.via_gateway = { type: "boolean", default: false, description: "true asks the payment gateway to send the money back to the customer. false only records the refund in WooCommerce." };
    tools.push({
      name: "create_refund",
      title: "Create a refund",
      group: "refunds",
      description: gateway
        ? "Refund part or all of an order. By default the refund is only recorded in WooCommerce and no money moves; via_gateway: true sends money back through the payment gateway. Needs the user's confirmation."
        : "Record a refund for part or all of an order in WooCommerce. No money is sent: pay the customer back yourself. Needs the user's confirmation.",
      inputSchema: objectSchema(properties, ["order_id", "amount"]),
      annotations: hints(true, false),
      permission: { key: "read_write", calls: ["GET /wc/v3/orders/{id}", "POST /wc/v3/orders/{id}/refunds"] },
      async plan(args, { woo }) {
        const viaGateway = args.via_gateway === true;
        if (viaGateway && !gateway) throw new Error("Refunds through the payment gateway are not enabled on this server.");
        if (args.reason) checkPlainText(args.reason, "reason");
        const { data: order } = await woo.get(`/orders/${args.order_id}`);
        if (!REFUNDABLE_STATUSES.has(order.status)) throw new Error(`Order ${args.order_id} has the status "${knownStatus(order.status)}" and cannot be refunded here.`);
        const currency = currencyCode(order.currency);
        const decimals = currencyDecimals(order.currency);
        if (decimalsOf(args.amount) > decimals) throw new Error(`${currency} amounts have at most ${decimals} decimals.`);
        if (typeof order.total !== "string" && typeof order.total !== "number") throw new Error("The store sent the order total in an unexpected format.");
        const amount = toUnits(args.amount);
        const total = toUnits(order.total);
        const refunded = refundedUnits(order, { strict: true });
        const left = total - refunded;
        if (amount <= 0) throw new Error("The amount must be more than 0.");
        if (amount > left) throw new Error(`The amount ${fromUnits(amount)} is more than what is left to refund (${fromUnits(left)} of ${fromUnits(total)}).`);
        const facts = [
          ["Order ID", args.order_id],
          ["Refund amount", `${fromUnits(amount)} ${currency}`],
          ["Order total", fromUnits(total)],
          ["Already refunded", fromUnits(refunded)],
          ["Left after this refund", fromUnits(left - amount)],
          ["Money", viaGateway ? "SENT BACK to the customer through the payment gateway" : "not sent; the refund is only recorded in WooCommerce"],
        ];
        if (args.reason) facts.push(["Reason (sent exactly as shown)", JSON.stringify(args.reason)]);
        return {
          action: viaGateway ? "Refund money through the payment gateway" : "Record a refund (no money is sent)",
          facts,
          warnings: viaGateway ? ["Money will be sent back to the customer. This cannot be undone."] : [],
          store: [["Order number", order.number], ["Payment method", order.payment_method_title || order.payment_method]],
          fingerprint: digest({ total: order.total, refunded, status: order.status }),
          apply: async () => {
            // api_refund defaults to true in WooCommerce, so it is always sent explicitly.
            const { data } = await woo.post(`/orders/${args.order_id}/refunds`, { amount: fromUnits(amount), reason: args.reason ?? "", api_refund: viaGateway });
            return { refunded: true, refund_id: Number(data?.id) || 0, order_id: args.order_id, amount: fromUnits(amount), currency, via_gateway: viaGateway };
          },
        };
      },
    });
  }

  return tools;
}

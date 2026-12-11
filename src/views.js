// Turn WooCommerce objects into small, safe views.
// Every view is an allow-list: a field the store adds later is never passed through by accident.

import { storeText } from "./text.js";
import { fromUnits, toUnits } from "./money.js";

const ADDRESS_FIELDS = ["first_name", "last_name", "company", "address_1", "address_2", "city", "state", "postcode", "country"];

const str = (value, max) => storeText(value, max);
const id = (value) => (Number.isInteger(value) ? value : Number.parseInt(value, 10) || 0);
const money = (value) => (value === null || value === undefined || value === "" ? "" : str(value, 32));
const date = (value) => (value ? str(value, 32) : null);

function address(source, withContact) {
  const out = {};
  for (const field of ADDRESS_FIELDS) out[field] = str(source?.[field] ?? "", 120);
  if (withContact) {
    out.email = str(source?.email ?? "", 120);
    out.phone = str(source?.phone ?? "", 40);
  }
  return out;
}

/** Customer fields. Hidden by default: only the customer number and countries remain. */
function customer(order, showCustomerData) {
  if (!showCustomerData) {
    return {
      customer_id: id(order.customer_id),
      billing_country: str(order.billing?.country ?? "", 2),
      shipping_country: str(order.shipping?.country ?? "", 2),
      personal_data: "hidden",
    };
  }
  return {
    customer_id: id(order.customer_id),
    billing: address(order.billing, true),
    shipping: { ...address(order.shipping, false), phone: str(order.shipping?.phone ?? "", 40) },
    customer_note: str(order.customer_note ?? "", 500),
  };
}

const units = (value) => {
  try {
    return toUnits(value);
  } catch {
    return 0;
  }
};

/** Total already refunded on an order, in minor units. Strict mode throws on a value it cannot read. */
export function refundedUnits(order, { strict = false } = {}) {
  if (strict && order.refunds !== undefined && !Array.isArray(order.refunds)) throw new Error("The store sent refunds in an unexpected format.");
  return (Array.isArray(order.refunds) ? order.refunds : []).reduce((acc, r) => {
    if (!strict) return acc + units(r?.total);
    if (typeof r?.total !== "string" && typeof r?.total !== "number") throw new Error("The store sent a refund without a readable amount.");
    return acc + toUnits(r.total);
  }, 0);
}

export function orderSummary(order, { showCustomerData = false } = {}) {
  const view = {
    id: id(order.id),
    number: str(order.number ?? order.id, 40),
    status: str(order.status, 40),
    date_created: date(order.date_created),
    currency: str(order.currency, 8),
    total: money(order.total),
    items: (order.line_items ?? []).reduce((acc, item) => acc + (Number(item.quantity) || 0), 0),
  };
  if (showCustomerData) {
    const name = [order.billing?.first_name, order.billing?.last_name].filter(Boolean).join(" ");
    view.customer = { customer_id: id(order.customer_id), name: str(name, 120), email: str(order.billing?.email ?? "", 120) };
  } else {
    view.customer = { customer_id: id(order.customer_id), country: str(order.billing?.country ?? "", 2), personal_data: "hidden" };
  }
  return view;
}

export function orderDetail(order, { showCustomerData = false } = {}) {
  return {
    id: id(order.id),
    number: str(order.number ?? order.id, 40),
    status: str(order.status, 40),
    currency: str(order.currency, 8),
    date_created: date(order.date_created),
    date_modified: date(order.date_modified),
    date_paid: date(order.date_paid),
    date_completed: date(order.date_completed),
    total: money(order.total),
    total_tax: money(order.total_tax),
    shipping_total: money(order.shipping_total),
    discount_total: money(order.discount_total),
    refunded_total: fromUnits(refundedUnits(order)),
    payment_method: str(order.payment_method_title ?? order.payment_method ?? "", 80),
    line_items: (order.line_items ?? []).slice(0, 200).map((item) => ({
      name: str(item.name, 200),
      product_id: id(item.product_id),
      variation_id: id(item.variation_id),
      sku: str(item.sku ?? "", 80),
      quantity: Number(item.quantity) || 0,
      total: money(item.total),
    })),
    shipping_lines: (order.shipping_lines ?? []).slice(0, 20).map((line) => ({ method: str(line.method_title, 120), total: money(line.total) })),
    refunds: (Array.isArray(order.refunds) ? order.refunds : []).slice(0, 50).map((r) => ({
      id: id(r.id),
      amount: fromUnits(units(r.total)),
      // Staff write refund reasons freely, so they may name the customer: hidden with the other personal data.
      ...(showCustomerData ? { reason: str(r.reason ?? "", 200) } : {}),
    })),
    customer: customer(order, showCustomerData),
  };
}

export function productView(product) {
  const view = {
    id: id(product.id),
    name: str(product.name, 200),
    sku: str(product.sku ?? "", 80),
    type: str(product.type, 20),
    status: str(product.status, 20),
    price: money(product.price),
    regular_price: money(product.regular_price),
    sale_price: money(product.sale_price),
    on_sale: Boolean(product.on_sale),
    stock_status: str(product.stock_status ?? "", 20),
    manage_stock: product.manage_stock === true,
    stock_quantity: Number.isInteger(product.stock_quantity) ? product.stock_quantity : null,
    total_sales: Number(product.total_sales) || 0,
    categories: (product.categories ?? []).slice(0, 20).map((c) => str(c.name, 80)),
  };
  if (product.type === "variable") view.variations = Array.isArray(product.variations) ? product.variations.length : 0;
  return view;
}

export function variationView(variation) {
  const view = {
    id: id(variation.id),
    sku: str(variation.sku ?? "", 80),
    attributes: (variation.attributes ?? []).slice(0, 20).map((a) => ({ name: str(a.name, 80), option: str(a.option, 80) })),
    price: money(variation.price),
    regular_price: money(variation.regular_price),
    sale_price: money(variation.sale_price),
    on_sale: Boolean(variation.on_sale),
    stock_status: str(variation.stock_status ?? "", 20),
    manage_stock: variation.manage_stock === true,
    stock_quantity: Number.isInteger(variation.stock_quantity) ? variation.stock_quantity : null,
  };
  // WooCommerce sends manage_stock: "parent" when the variation uses the stock of its product.
  if (variation.manage_stock === "parent") view.stock_managed_on_parent = true;
  return view;
}

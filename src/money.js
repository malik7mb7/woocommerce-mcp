// Money as whole minor units (1/10000), so 0.1 + 0.2 problems never decide a refund.

export const DECIMAL = /^\d{1,9}(\.\d{1,4})?$/;
const SCALE = 10000;

/** "12.5" -> 125000. Negative store values (refund totals) count as their absolute value. */
export function toUnits(text) {
  const raw = String(text ?? "").trim().replace(/^-/, "");
  if (raw === "") return 0;
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new Error(`Not an amount: ${raw.slice(0, 20)}`);
  const [whole, fraction = ""] = raw.split(".");
  return Number(whole) * SCALE + Number((fraction + "0000").slice(0, 4));
}

/** 125000 -> "12.50" (at least two decimals, up to four). */
export function fromUnits(units) {
  const whole = Math.trunc(units / SCALE);
  let fraction = String(units % SCALE).padStart(4, "0").replace(/0{1,2}$/, "");
  if (fraction.length < 2) fraction = fraction.padEnd(2, "0");
  return `${whole}.${fraction}`;
}

// ISO 4217 minor units for currencies that do not use two decimals. Everything else uses two.
const MINOR_UNITS = {
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
};

/** How many decimals an amount in this currency may have. */
export const currencyDecimals = (code) => MINOR_UNITS[String(code ?? "").toUpperCase()] ?? 2;

/** Number of decimals written in an amount such as "12.345". */
export const decimalsOf = (text) => (String(text).split(".")[1] ?? "").length;

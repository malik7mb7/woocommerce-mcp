// Text from the store is data, not instructions. These helpers make it safe to show.

// Control characters, zero-width and direction marks, word joiners, BOM, variation selectors,
// Hangul and other fillers, and Unicode tag characters. Written as escapes, so that no editor or
// tool can change the rule without a visible diff. U+FE0F after an emoji only selects its colour
// form, so it is kept there and removed everywhere else.
// Letters and normal punctuation in any script (Arabic included) pass through unchanged.
const INVISIBLE =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0E\uFEFF\uFFA0\uFFF0-\uFFFB\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]|(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}#*0-9])\uFE0F/gu;

export const MAX_TEXT = 300;

/**
 * Check text that will be sent to the store exactly as the user approved it (notes, refund reasons).
 * Returns a problem description, or "" when the text is fine. Text is never changed silently:
 * what the user sees in the preview is what the store receives.
 */
export function plainTextProblem(value) {
  const text = String(value);
  if (/[\u0000-\u001F\u007F-\u009F]/.test(text)) return "must be one line without control characters";
  if (new RegExp(INVISIBLE.source, "u").test(text)) return "must not contain invisible or text-direction characters";
  if (/[<>]/.test(text)) return "must not contain < or > (the store may treat them as HTML)";
  if (/&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.test(text)) return "must not contain HTML entities such as &amp;";
  if (text.trim() !== text || !text.trim()) return "must not be empty or start or end with spaces";
  return "";
}

/** Remove hidden characters, fold whitespace and cap the length of a store string. */
export function clean(value, max = MAX_TEXT) {
  if (value === null || value === undefined) return "";
  const text = String(value)
    .replace(/[\r\n\t]+/g, " ")
    .replace(INVISIBLE, "")
    .replace(/ {2,}/g, " ")
    .trim();
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max - 1).join("") + "\u2026" : text;
}

/** WooCommerce sends some names with HTML entities (for example "Tea &amp; Mugs"). */
export function decodeEntities(value) {
  return String(value ?? "").replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|amp|lt|gt|quot|apos|#039);/gi, (m, code) => {
    const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[code.toLowerCase()];
    if (named) return named;
    const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

/** A store string ready to show: entities decoded, hidden characters removed, length capped. */
export const storeText = (value, max = MAX_TEXT) => clean(decodeEntities(value), max);

/** Replace every occurrence of the given secrets, so an error message can never echo a key. */
export function scrub(text, secrets) {
  let out = String(text);
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 4) out = out.split(secret).join("<redacted>");
  }
  return out.replace(/\b(c[ks]_[A-Za-z0-9]{8,})/g, "<redacted>").replace(/\b(Basic|Bearer)\s+[A-Za-z0-9+/=._-]{8,}/gi, "$1 <redacted>");
}

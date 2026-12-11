// Signed, short-lived, single-use confirmation state for write tools.
// The state travels through the client (MCP requestState, or a confirmation token), so it is
// treated as attacker-controlled: it is HMAC-signed, bound to the tool and its exact arguments,
// expires, and can be used once.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const CONFIRM_TTL_MS = 10 * 60 * 1000;

/** JSON with sorted keys, so the same arguments always give the same digest. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export const digest = (value) => createHash("sha256").update(canonical(value)).digest("base64url");

export function createConfirmer({ now = () => Date.now(), ttlMs = CONFIRM_TTL_MS } = {}) {
  const key = randomBytes(32);
  const used = new Map(); // nonce -> expiry

  const sign = (body) => createHmac("sha256", key).update(body).digest("base64url");

  function forget() {
    const t = now();
    for (const [nonce, expiry] of used) if (expiry < t) used.delete(nonce);
  }

  return {
    /** Create state for one pending write. */
    issue({ tool, args, fingerprint }) {
      const payload = { t: tool, a: digest(args), f: fingerprint, e: now() + ttlMs, n: randomBytes(12).toString("base64url") };
      const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
      return `${body}.${sign(body)}`;
    },

    /**
     * Check state for a tool call and use it up at once, so two parallel calls cannot both pass.
     * Returns { ok: true, fingerprint } or { ok: false, reason }.
     */
    redeem(state, { tool, args }) {
      if (typeof state !== "string" || state.length > 2000 || !state.includes(".")) return { ok: false, reason: "The confirmation is not valid." };
      const [body, mac] = state.split(".", 2);
      const expected = Buffer.from(sign(body));
      const given = Buffer.from(String(mac));
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: "The confirmation is not valid." };
      let payload;
      try {
        payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
      } catch {
        return { ok: false, reason: "The confirmation is not valid." };
      }
      if (payload.t !== tool || payload.a !== digest(args)) return { ok: false, reason: "The confirmation belongs to a different change. Ask again." };
      if (payload.e < now()) return { ok: false, reason: "The confirmation has expired. Ask again." };
      forget();
      if (used.has(payload.n)) return { ok: false, reason: "The confirmation was already used. Ask again." };
      used.set(payload.n, payload.e);
      return { ok: true, fingerprint: payload.f };
    },
  };
}

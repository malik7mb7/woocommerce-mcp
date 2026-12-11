// A small WooCommerce REST API v3 client. HTTP Basic auth over HTTPS; keys never go into a URL.

import { NAME, VERSION } from "./version.js";
import { clean, scrub } from "./text.js";

const MAX_BODY_BYTES = 5 * 1024 * 1024;

/** An error from the store or the network. The message is safe to show: it never contains a key. */
export class WooError extends Error {
  constructor(message, { status = 0, code = "" } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function hint(status, plainHttp) {
  // WooCommerce accepts Basic auth (a key and secret) only over HTTPS. Over http it expects OAuth 1.0a.
  if (status === 401) {
    const keys = " Check WOO_CONSUMER_KEY and WOO_CONSUMER_SECRET, and that the key's permission allows this action (Read for reading, Read/Write for writes).";
    return plainHttp ? `${keys} Note: WooCommerce accepts API keys only over HTTPS, so a real store needs an https:// address, also on localhost. Plain http:// works with the demo store only.` : keys;
  }
  if (status === 403) return " The key's user is not allowed to do this, or a security plugin blocked the request.";
  if (status === 404) return "";
  if (status >= 500) return " The store had an internal error.";
  return "";
}

/** Read the body as text, but stop as soon as it is larger than MAX_BODY_BYTES. */
async function readLimited(response) {
  const tooLarge = () => new WooError("The store's answer was too large.", { status: response.status });
  const announced = Number(response.headers.get("content-length"));
  if (Number.isFinite(announced) && announced > MAX_BODY_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) return "";
  const chunks = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createClient({ apiBase, key, secret, timeoutMs = 15000, fetchImpl = globalThis.fetch }) {
  const auth = "Basic " + Buffer.from(`${key}:${secret}`).toString("base64");
  const secrets = [key, secret, auth, auth.slice(6)];
  const safe = (text) => scrub(text, secrets);

  async function request(method, path, { query, body } = {}) {
    const url = new URL(apiBase + path);
    for (const [name, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(name, String(value));
    }
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          Authorization: auth,
          Accept: "application/json",
          "User-Agent": `${NAME}/${VERSION}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        // A redirect could carry the Authorization header to another host. Never follow one.
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason = error?.name === "TimeoutError" ? `no answer within ${timeoutMs} ms` : clean(error?.cause?.code || error?.message || "network error", 120);
      throw new WooError(safe(`Could not reach the store (${reason}).`));
    }

    if (response.status >= 300 && response.status < 400) {
      const location = clean(response.headers.get("location") ?? "", 200);
      throw new WooError(safe(`The store answered with a redirect${location ? ` to ${location}` : ""}. Set WOO_URL to the final address of the store.`), { status: response.status });
    }

    const text = await readLimited(response);
    let data;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new WooError(`The store did not answer with JSON (HTTP ${response.status}). Check that WOO_URL is the WordPress site address and that permalinks are not set to "Plain".`, { status: response.status });
    }

    if (!response.ok) {
      const code = clean(data?.code ?? "", 80);
      const message = clean(data?.message ?? `HTTP ${response.status}`, 300);
      throw new WooError(safe(`WooCommerce error ${response.status}${code ? ` (${code})` : ""}: ${message}.${hint(response.status, url.protocol === "http:")}`), { status: response.status, code });
    }

    const total = Number(response.headers.get("x-wp-total"));
    const totalPages = Number(response.headers.get("x-wp-totalpages"));
    return {
      data,
      total: Number.isFinite(total) && response.headers.has("x-wp-total") ? total : undefined,
      totalPages: Number.isFinite(totalPages) && response.headers.has("x-wp-totalpages") ? totalPages : undefined,
    };
  }

  return {
    get: (path, query) => request("GET", path, { query }),
    put: (path, body) => request("PUT", path, { body }),
    post: (path, body) => request("POST", path, { body }),
    scrub: safe,
  };
}

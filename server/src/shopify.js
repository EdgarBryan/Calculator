// Shopify Admin API access: token handling and GraphQL requests.
//
// This is the only module that talks to Shopify. Config comes from env vars:
//   SHOPIFY_SHOP            store handle ("litemetal-staging") or full *.myshopify.com domain
//   SHOPIFY_CLIENT_ID       Dev Dashboard app -> Overview -> Credentials
//   SHOPIFY_CLIENT_SECRET   same place; never log or commit it
//   SHOPIFY_API_VERSION     optional, defaults to DEFAULT_API_VERSION
//
// The app and the store must be in the same Shopify organization, or Shopify
// answers `shop_not_permitted`. Tokens last ~24h; we cache one in memory and
// fetch a new one shortly before it expires. There is no database.

export const DEFAULT_API_VERSION = "2026-10";
const REFRESH_MARGIN_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;

export class ShopifyError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "ShopifyError";
    this.code = code;
    this.details = details;
  }
}

function config() {
  const missing = ["SHOPIFY_SHOP", "SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET"]
    .filter((k) => !process.env[k]);
  if (missing.length) {
    throw new ShopifyError("CONFIG", `Missing env var(s): ${missing.join(", ")}`);
  }
  const handle = process.env.SHOPIFY_SHOP.trim().replace(/^https?:\/\//, "").replace(/\.myshopify\.com\/?$/, "");
  return {
    domain: `${handle}.myshopify.com`,
    clientId: process.env.SHOPIFY_CLIENT_ID.trim(),
    clientSecret: process.env.SHOPIFY_CLIENT_SECRET.trim(),
    apiVersion: process.env.SHOPIFY_API_VERSION || DEFAULT_API_VERSION,
  };
}

// { token, scope, expiresAt (ms) } or null
let cached = null;
// Shared promise so concurrent callers trigger one token request, not many.
let inflight = null;

async function requestToken() {
  const cfg = config();
  let res;
  try {
    res = await fetch(`https://${cfg.domain}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new ShopifyError("NETWORK", `Token request failed: ${err.message}`);
  }

  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }

  if (!res.ok || !body?.access_token) {
    // Shopify's error text names the problem (invalid_client, shop_not_permitted...).
    // Never include the request body: it contains the secret.
    // Some failures come back as an HTML error page; show just its <title>.
    const htmlTitle = text.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim();
    const reason = body?.error_description || body?.error || htmlTitle || text.slice(0, 200);
    throw new ShopifyError("TOKEN", `Token request rejected (HTTP ${res.status}): ${reason}`);
  }

  cached = {
    token: body.access_token,
    scope: body.scope || "",
    expiresAt: Date.now() + (Number(body.expires_in) || 86_399) * 1000,
  };
  return cached;
}

function isFresh(entry) {
  return entry && entry.expiresAt - Date.now() > REFRESH_MARGIN_MS;
}

async function ensureToken({ force = false } = {}) {
  if (!force && isFresh(cached)) return cached;
  if (!inflight) {
    inflight = requestToken().finally(() => { inflight = null; });
  }
  return inflight;
}

export async function getAccessToken() {
  return (await ensureToken()).token;
}

// Metadata only. Never returns the token itself.
export async function getTokenInfo() {
  const t = await ensureToken();
  return { scope: t.scope, expiresInSeconds: Math.round((t.expiresAt - Date.now()) / 1000) };
}

export function clearTokenCache() {
  cached = null;
}

async function post(query, variables, token) {
  const cfg = config();
  return fetch(`https://${cfg.domain}/admin/api/${cfg.apiVersion}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

// Runs one GraphQL operation and returns `data`.
// Throws ShopifyError on HTTP failure or top-level GraphQL `errors`.
// Mutations also return `userErrors` inside `data`; callers must check those
// (see assertNoUserErrors).
export async function adminGraphql(query, variables = {}) {
  let { token } = await ensureToken();
  let res;
  try {
    res = await post(query, variables, token);
    if (res.status === 401) {
      // Token revoked or expired early: get a fresh one and retry once.
      ({ token } = await ensureToken({ force: true }));
      res = await post(query, variables, token);
    }
  } catch (err) {
    if (err instanceof ShopifyError) throw err;
    throw new ShopifyError("NETWORK", `GraphQL request failed: ${err.message}`);
  }

  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }

  if (!res.ok) {
    throw new ShopifyError("HTTP", `GraphQL HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!body) {
    throw new ShopifyError("HTTP", "GraphQL response was not JSON");
  }
  if (body.errors?.length) {
    throw new ShopifyError("GRAPHQL", `GraphQL errors: ${JSON.stringify(body.errors).slice(0, 500)}`, body.errors);
  }
  return body.data;
}

// Mutations report validation failures in `userErrors` with HTTP 200.
export function assertNoUserErrors(userErrors, what = "Shopify mutation") {
  if (userErrors?.length) {
    throw new ShopifyError(
      "USER_ERRORS",
      `${what} failed: ${userErrors.map((e) => `${(e.field || []).join(".")}: ${e.message}`).join("; ")}`,
      userErrors
    );
  }
}

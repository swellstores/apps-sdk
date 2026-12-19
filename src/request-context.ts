import { requireString, validateUrl } from './context.js';
import type { HeaderReader } from './context.js';
import { SwellError } from './error.js';
import { getVerificationKey } from './jwks.js';
import type { StoreUser } from './store-user.js';

/** Where an app component made the request from. */
export type SwellSurface = 'admin' | 'checkout' | 'storefront';
const SURFACES: readonly unknown[] = ['admin', 'checkout', 'storefront'];
/** A storefront request's deployment mode. */
export type SwellStorefrontMode = 'live' | 'preview' | 'editor';
const MODES: readonly unknown[] = ['live', 'preview', 'editor'];
// host[:port], lowercase: what Swell puts in storefront_host, checkout_host and app_host
const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?$/;
// An app's id as Swell writes host_app (an app slug)
const APP_SLUG_RE = /^[a-z0-9_-]{1,64}$/;
const JTI_RE = /^[A-Za-z0-9_-]{16,64}$/;
// An IPv4 or IPv6 address as Swell writes client_ip (shape only: the claim is signed)
const IP_RE = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9A-Fa-f:.]{2,45})$/;

export interface SwellHeadersEnv {
  SWELL_VERIFY_HEADERS?: string;
  SWELL_HEADERS_JWKS_URL?: string;
}

export interface VerifySwellContextOptions {
  /** Explicit Worker bindings or server configuration. Omit to read process.env when available. */
  env?: SwellHeadersEnv;
  /** Expected destination IDs from trusted app configuration, never incoming headers. */
  appId?: string;
  storeId?: string;
  /** Trusted vault override; the unsigned Swell-Vault-Url header is not used. */
  vaultUrl?: string;
}

/** Request-local server data. Only getStorefrontConfig's projection may be sent to the browser. */
export interface SwellRequestContext {
  readonly storeId: string;
  readonly appId: string;
  readonly installationId: string;
  readonly environmentId?: string;
  readonly storefrontId?: string;
  /** Set when an app component made the request, or the storefront app proxy forwarded it ('storefront'). */
  readonly surface?: SwellSurface;
  /** The storefront host the shopper used (custom domains included), on storefront requests. */
  readonly storefrontHost?: string;
  /** The logged-in customer on a storefront or checkout request. Says who is logged in, not what they may see. */
  readonly accountId?: string;
  /** The cart the shopper's checkout addresses, on a checkout request. */
  readonly cartId?: string;
  /** The host of the checkout page the component runs on (custom domains included), on a checkout request; unset when Swell can't confirm the store is served on it. */
  readonly checkoutHost?: string;
  /** The host of the app's own address the component's request came through, on a component's request. */
  readonly appHost?: string;
  /**
   * True on a write (any method but GET and HEAD) the storefront app proxy forwarded after checking it came from the
   * storefront's own pages (its exact origin): another site can't make a shopper's browser send it. See isStorefrontWrite.
   */
  readonly sameOrigin?: true;
  /**
   * The form token the write carried (X-App-Form-Token, from the storefront's GET /.swell/form-token), checked by the
   * gateway: `jti` is unique to that token, so a write that must happen once keeps each jti's answer and returns it
   * again for a repeat. Set only on a same-origin write that sent a valid token.
   */
  readonly form?: Readonly<{ jti: string; iat: number }>;
  /** The storefront's deployment mode on a storefront request. */
  readonly mode?: SwellStorefrontMode;
  /**
   * The shopper's IP address on a storefront request, as Swell's own rate limits take it. Through the storefront app
   * proxy the app's server only sees Swell's, so rate-limit storefront routes on this.
   */
  readonly clientIp?: string;
  /**
   * Set when another installed app, a storefront host such as Wave, made the call on a shopper's behalf (the app's own
   * id). Then storeId and installationId are Swell's, but storefrontId, storefrontHost, accountId and mode are that
   * host's assertion, checked only for consistency: trust accountId as far as you trust the host. clientIp is unset.
   */
  readonly hostApp?: string;
  readonly apiHost: string;
  readonly adminUrl: string;
  readonly accessToken?: string;
  readonly publicKey?: string;
  readonly requestId?: string;
  readonly vaultUrl?: string;
  readonly storeUser: Readonly<StoreUser> | null;
  /** False only when trusted runtime configuration explicitly disables verification. */
  readonly signatureVerified: boolean;
}

export interface StorefrontCartSummary {
  readonly id: string;
  readonly item_quantity: number;
}

export interface StorefrontCartSeed {
  readonly cart: StorefrontCartSummary | null;
  readonly nonce: string;
  readonly binding: string;
  readonly apiUrl: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

const cartSeeds = new WeakMap<SwellRequestContext, StorefrontCartSeed>();

/** One document's initialCart for swell-js. Keep it with the private response that rendered it. */
export function getStorefrontCartSeed(context: SwellRequestContext): StorefrontCartSeed | undefined {
  return cartSeeds.get(context);
}

/** Returns a request-local observation. Serve personalized HTML or JSON with Cache-Control: private, no-store. */
export function getStorefrontCartSummary(context: SwellRequestContext): StorefrontCartSummary | null | undefined {
  return cartSeeds.get(context)?.cart;
}

async function readCartSummary(encoded: string, digest: string): Promise<StorefrontCartSummary | null | undefined> {
  if (encoded.length >= 15_600 || !/^[A-Za-z0-9_-]{43}$/.test(digest)) return;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(encoded));
  const actual = btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (actual !== digest) return;
  try {
    const projection = JSON.parse(decodeURIComponent(encoded));
    if (!projection || typeof projection !== 'object' || Array.isArray(projection) || !Object.hasOwn(projection, 'cart')) return;
    const { cart } = projection;
    if (cart === null) return null;
    if (typeof cart?.id === 'string' && cart.id.trim() && Number.isSafeInteger(cart.item_quantity) && cart.item_quantity >= 0) {
      return Object.freeze({ id: cart.id, item_quantity: cart.item_quantity });
    }
  } catch { /* An omitted or invalid observation leaves the count unknown. */ }
}

// One status and code for every cause. The message names the two causes a developer can act on.
function invalidContext(message = 'Missing or invalid Swell context'): SwellError {
  return new SwellError(message, { status: 401, code: 'invalid_swell_context' });
}

function decode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw invalidContext();
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

function object(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidContext();
}

/**
 * Resolves Swell-Context once per request. Uses ES256 and a pinned JWKS endpoint;
 * never discovers keys from the request. No fallback to plain headers or dashboard cookies.
 */
export async function verifySwellContext(headers: HeaderReader, options: VerifySwellContextOptions = {}): Promise<SwellRequestContext> {
  const runtime = globalThis as typeof globalThis & { process?: { env?: SwellHeadersEnv } };
  const env = options.env ?? runtime.process?.env ?? {};
  const verify = env.SWELL_VERIFY_HEADERS !== 'false';
  const jwksUrl = validateUrl(env.SWELL_HEADERS_JWKS_URL ?? 'https://keys.swell.store/jwks.json', 'SWELL_HEADERS_JWKS_URL');
  for (const field of ['appId', 'storeId'] as const) {
    if (options[field] !== undefined) requireString(options[field], field);
  }
  const vaultUrl = options.vaultUrl === undefined ? undefined : validateUrl(options.vaultUrl, 'vaultUrl');
  const token = headers.get('Swell-Context');
  if (token === null) throw invalidContext('No Swell-Context header: Swell adds one to each request it routes to the app');
  if (!token || token.length > 16_384) throw invalidContext();
  let payload: Record<string, unknown>;
  let header: Record<string, unknown>;
  let signature: Uint8Array;
  const parts = token.split('.');
  try {
    if (parts.length !== 3) throw invalidContext();
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode(parts[0]))) as Record<string, unknown>;
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decode(parts[1]))) as Record<string, unknown>;
    object(header); object(payload);
    signature = decode(parts[2]);
    if (header.alg !== 'ES256' || typeof header.kid !== 'string' || !header.kid || header.crit !== undefined || header.b64 !== undefined || signature.length !== 64) throw invalidContext();
  } catch { throw invalidContext(); }

  if (verify) {
    const key = await getVerificationKey(jwksUrl, header.kid as string);
    if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, new TextEncoder().encode(`${parts[0]}.${parts[1]}`))) throw invalidContext();
  }

  let context: SwellRequestContext;
  let expired: boolean;
  try {
    const now = Date.now() / 1000;
    // The issuer controls token lifetime; allow five seconds for clock skew.
    if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) || payload.iat > now + 5 ||
        typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= payload.iat) throw invalidContext();
    expired = payload.exp <= now - 5;
    if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf) || payload.nbf > now + 5)) throw invalidContext();
    for (const field of ['store_id', 'app_id', 'installation_id']) requireString(payload[field], field);
    if (payload.aud !== payload.app_id || (options.appId !== undefined && payload.aud !== options.appId) ||
        (options.storeId !== undefined && payload.store_id !== options.storeId)) throw invalidContext();
    for (const field of ['environment_id', 'storefront_id', 'cart_id']) {
      if (payload[field] != null) requireString(payload[field], field);
    }
    if (payload.surface != null && !SURFACES.includes(payload.surface)) throw invalidContext();
    for (const host of [payload.storefront_host, payload.checkout_host, payload.app_host]) {
      if (host != null && (typeof host !== 'string' || !HOST_RE.test(host))) throw invalidContext();
    }
    if (payload.account_id != null) requireString(payload.account_id, 'account_id');
    if (payload.mode != null && !MODES.includes(payload.mode)) throw invalidContext();
    if (payload.client_ip != null && (typeof payload.client_ip !== 'string' || !IP_RE.test(payload.client_ip))) throw invalidContext();
    if (payload.host_app != null && (typeof payload.host_app !== 'string' || !APP_SLUG_RE.test(payload.host_app))) throw invalidContext();
    if (payload.same_origin != null && typeof payload.same_origin !== 'boolean') throw invalidContext();
    let form: Readonly<{ jti: string; iat: number }> | undefined;
    if (payload.form != null) {
      const f = payload.form as { jti?: unknown; iat?: unknown };
      if (typeof f !== 'object' || typeof f.jti !== 'string' || !JTI_RE.test(f.jti) || typeof f.iat !== 'number' || !Number.isFinite(f.iat)) throw invalidContext();
      form = Object.freeze({ jti: f.jti, iat: f.iat });
    }
    let storeUser: Readonly<StoreUser> | null = null;
    if (payload.admin !== null) {
      object(payload.admin);
      requireString(payload.admin.user_id, 'admin.user_id');
      storeUser = Object.freeze({ userId: payload.admin.user_id, storeId: payload.store_id as string });
    }
    context = Object.freeze({
      storeId: payload.store_id as string, appId: payload.app_id as string,
      installationId: payload.installation_id as string,
      environmentId: (payload.environment_id as string | null | undefined) ?? undefined,
      storefrontId: (payload.storefront_id as string | null | undefined) ?? undefined,
      surface: (payload.surface as SwellSurface | null | undefined) ?? undefined,
      storefrontHost: (payload.storefront_host as string | null | undefined) ?? undefined,
      accountId: (payload.account_id as string | null | undefined) ?? undefined,
      cartId: (payload.cart_id as string | null | undefined) ?? undefined,
      checkoutHost: (payload.checkout_host as string | null | undefined) ?? undefined,
      appHost: (payload.app_host as string | null | undefined) ?? undefined,
      mode: (payload.mode as SwellStorefrontMode | null | undefined) ?? undefined,
      clientIp: (payload.client_ip as string | null | undefined) ?? undefined,
      hostApp: (payload.host_app as string | null | undefined) ?? undefined,
      ...(payload.same_origin === true ? { sameOrigin: true as const } : {}),
      ...(form ? { form } : {}),
      apiHost: validateUrl(payload.api_host, 'api_host'), adminUrl: validateUrl(payload.admin_url, 'admin_url'),
      accessToken: headers.get('Swell-Access-Token') ?? undefined,
      publicKey: headers.get('Swell-Public-Key') ?? undefined,
      requestId: headers.get('Swell-Request-ID') ?? undefined,
      vaultUrl, storeUser, signatureVerified: verify,
    });
  } catch { throw invalidContext(); }
  // Said last, of a context with nothing else wrong. One is valid for about a minute.
  if (expired) throw invalidContext('Swell context expired: verify it once, when the request arrives');
  const proof = payload.cart_observation as { digest?: unknown; nonce?: unknown; binding?: unknown } | undefined;
  if (verify && context.storefrontId && !context.surface && !context.hostApp && typeof proof?.digest === 'string' &&
    typeof proof.nonce === 'string' && /^[A-Za-z0-9_-]{22}$/.test(proof.nonce) &&
    typeof proof.binding === 'string' && /^[A-Za-z0-9_-]{43}$/.test(proof.binding)) {
    const encoded = headers.get('Swell-Storefront-Context');
    const summary = encoded ? await readCartSummary(encoded, proof.digest) : undefined;
    if (summary !== undefined) cartSeeds.set(context, Object.freeze({
      cart: summary, nonce: proof.nonce, binding: proof.binding, apiUrl: context.adminUrl,
      issuedAt: (payload.iat as number) * 1000, expiresAt: (payload.exp as number) * 1000,
    }));
  }
  return context;
}

/**
 * True for a request a shopper's storefront page made through Swell: the storefront app proxy, or a storefront app
 * block's component. It says which store and storefront the request came from (`storeId`, `storefrontId`,
 * `storefrontHost`), so an app needs no list of allowed origins. It does not identify a person: treat the request as
 * public, and check `accountId` before returning a customer's data.
 */
export function isStorefrontRequest(context: SwellRequestContext): boolean {
  return context.surface === 'storefront' && typeof context.storefrontId === 'string' && context.storefrontId.length > 0;
}

/**
 * True for a storefront request that changes something and came from the storefront's own pages: isStorefrontRequest,
 * and the app proxy checked its origin (`sameOrigin`). Refuse a state-changing storefront route unless it is true.
 */
export function isStorefrontWrite(context: SwellRequestContext): boolean {
  return isStorefrontRequest(context) && context.sameOrigin === true;
}

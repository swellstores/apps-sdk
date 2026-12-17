import { createHash } from 'node:crypto';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { isStorefrontRequest, isStorefrontWrite, verifySwellContext, requireStoreUser, getStorefrontConfig, getStorefrontCartSeed, getStorefrontCartSummary, SwellBackendAPI, SwellError } from '../dist/index.js';
import { createSigner } from './helpers/context.mjs';

const nativeFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = nativeFetch; });
const invalid = error => error instanceof SwellError && error.status === 401 && error.code === 'invalid_swell_context';
const unavailable = error => error instanceof SwellError && error.status === 503 && error.code === 'swell_jwks_unavailable';
let sequence = 0;
function fixture() {
  const signer = createSigner();
  const env = { SWELL_HEADERS_JWKS_URL: `https://keys-${++sequence}.test/.well-known/jwks.json` };
  let calls = 0;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, env.SWELL_HEADERS_JWKS_URL);
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal instanceof AbortSignal);
    calls++;
    return Response.json({ keys: [signer.jwk] });
  };
  return { signer, env, calls: () => calls,
    resolve: (claims, options = {}, header) => verifySwellContext(new Headers({ 'Swell-Context': signer.token(claims, header) }), { env, ...options }) };
}

test('default verification pins production JWKS and shares keys, never request identity', async () => {
  const signer = createSigner(); let calls = 0;
  globalThis.fetch = async url => { assert.equal(url, 'https://keys.swell.store/jwks.json'); calls++; return Response.json({ keys: [signer.jwk] }); };
  const contexts = await Promise.all(['one', 'two'].map(store_id => verifySwellContext(new Headers({ 'Swell-Context': signer.token({ store_id, admin: { user_id: store_id } }) }), { env: {} })));
  assert.equal(calls, 1);
  assert.deepEqual(contexts.map(requireStoreUser), [{ storeId: 'one', userId: 'one' }, { storeId: 'two', userId: 'two' }]);
  assert.ok(contexts.every(context => context.signatureVerified && Object.isFrozen(context) && Object.isFrozen(context.storeUser)));
});

test('claims drive client routing and public projection despite conflicting unsigned headers', async () => {
  const { signer, env } = fixture();
  const headers = new Headers({ 'Swell-Context': signer.token({ storefront_id: 'front', environment_id: 'test' }),
    'Swell-Store-Id': 'forged', 'Swell-App-Id': 'forged', 'Swell-API-Host': 'https://forged.test',
    'Swell-Admin-Url': 'https://forged.test', 'Swell-Storefront-Id': 'forged', 'Swell-Vault-Url': 'https://forged.test',
    'Swell-Access-Token': 'token', 'Swell-Public-Key': 'pk', 'Swell-Request-ID': 'trace', 'Swell-Local-Dev': 'true' });
  const context = await verifySwellContext(headers, { env, appId: 'app', storeId: 'store' });
  assert.equal(context.environmentId, 'test'); assert.equal(context.installationId, 'installation');
  assert.equal(context.isLocalDev, undefined); assert.equal(context.vaultUrl, undefined);
  assert.deepEqual(requireStoreUser(context), { userId: 'user', storeId: 'store' });
  assert.throws(() => getStorefrontConfig(headers), /storeId/);
  assert.notEqual(getStorefrontConfig(context), getStorefrontConfig(context));
  assert.throws(() => new SwellBackendAPI({ context, headers }), /raw headers/);
  assert.deepEqual(getStorefrontConfig(context), { storeId: 'store', publicKey: 'pk', url: 'https://store.test',
    vaultUrl: 'https://vault.schema.io', headers: { 'Swell-Storefront-Id': 'front' } });
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'https://backend.test/settings/app');
    assert.equal(options.headers.Authorization, `Basic ${Buffer.from('store:token').toString('base64')}`);
    assert.equal(options.headers['Swell-Request-ID'], 'trace');
    return Response.json({ ok: true });
  };
  assert.deepEqual(await new SwellBackendAPI({ context }).settings(), { ok: true });
  for (const extra of [{ accessToken: 'override' }, { storeId: 'override' }, { secretKey: 'override' }]) {
    assert.throws(() => new SwellBackendAPI({ context, ...extra }), /mutually exclusive/);
  }
});

test('context and store user do not require API credentials; each client validates its own needs', async () => {
  const { resolve, signer, env } = fixture();
  const context = await resolve();
  assert.deepEqual(requireStoreUser(context), { storeId: 'store', userId: 'user' });
  assert.throws(() => new SwellBackendAPI({ context }), /accessToken/);
  assert.throws(() => getStorefrontConfig(context), /publicKey/);
  const configOnly = await verifySwellContext(new Headers({ 'Swell-Context': signer.token({ admin: null }), 'Swell-Public-Key': 'pk' }), { env, vaultUrl: 'http://vault.test' });
  assert.equal(getStorefrontConfig(configOnly).vaultUrl, 'http://vault.test');
  assert.equal(getStorefrontConfig(configOnly).headers, undefined);
  assert.equal(configOnly.storeUser, null);
  assert.throws(() => requireStoreUser(configOnly), error => error.status === 401 && error.code === 'store_user_required');
});

test('verification rejects tampered payloads, signatures and another signing key', async () => {
  const { signer, env } = fixture();
  const parts = signer.token().split('.');
  const changed = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(parts[1], 'base64url')), admin: { user_id: 'forged' } })).toString('base64url');
  const signature = Buffer.from(parts[2], 'base64url'); signature[0] ^= 1;
  const other = createSigner();
  for (const token of [`${parts[0]}.${changed}.${parts[2]}`, `${parts[0]}.${parts[1]}.${signature.toString('base64url')}`, other.token({}, { kid: signer.jwk.kid })]) {
    await assert.rejects(verifySwellContext(new Headers({ 'Swell-Context': token }), { env }), invalid);
  }
});

test('claim validation binds optional trusted destination and enforces token lifetime; issuer is not checked', async () => {
  const { resolve } = fixture(); const now = Math.floor(Date.now() / 1000);
  for (const claims of [
    { aud: 'other' }, { aud: ['app'] }, { app_id: '' }, { store_id: '' },
    { installation_id: null }, { api_host: 'ftp://bad' }, { admin_url: '/relative' }, { environment_id: 7 }, { storefront_id: {} },
    { admin: {} }, { admin: false }, { admin: { user_id: '' } }, { admin: undefined },
    { exp: now - 6, iat: now - 66 }, { exp: null }, { exp: 'tomorrow' }, { iat: null },
    { iat: now + 10, exp: now + 60 }, { exp: now }, { nbf: now + 10 }, { nbf: 'soon' },
  ]) await assert.rejects(resolve(claims), invalid);
  await assert.rejects(resolve({}, { appId: 'other' }), invalid);
  await assert.rejects(resolve({}, { storeId: 'other' }), invalid);
  assert.ok(await resolve({}, { appId: 'app', storeId: 'store' }));
  assert.ok(await resolve({ iat: now - 61, exp: now - 1 })); // small clock skew
  for (const iss of ['https://other.test', undefined]) assert.ok(await resolve({ iss }));
});

test('the issuer controls token lifetime; expiry is still enforced', async t => {
  const { resolve } = fixture();
  let now = Math.floor(Date.now() / 1000) * 1000; t.mock.method(Date, 'now', () => now);
  const claims = { iat: now / 1000, exp: now / 1000 + 120 };
  assert.ok(await resolve(claims));
  now += 90_000;
  assert.ok(await resolve(claims));
  now += 36_000; // expired beyond the five-second clock tolerance
  await assert.rejects(resolve(claims), invalid);
});

test('the message names an absent header and an expired context; bad claims and signatures keep the general one', async t => {
  const { signer, env, resolve } = fixture();
  const now = Math.floor(Date.now() / 1000); t.mock.method(Date, 'now', () => now * 1000);
  const says = text => error => invalid(error) && error.message === text;
  const general = says('Missing or invalid Swell context');
  const isExpired = says('Swell context expired: verify it once, when the request arrives');
  const expired = { iat: now - 66, exp: now - 6 };
  await assert.rejects(verifySwellContext(new Headers(), { env }), says('No Swell-Context header: Swell adds one to each request it routes to the app'));
  await assert.rejects(verifySwellContext(new Headers({ 'Swell-Context': '' }), { env }), general);
  await assert.rejects(resolve(expired), isExpired);
  // The five seconds of clock tolerance end exactly here
  await assert.rejects(resolve({ iat: now - 65, exp: now - 5 }), isExpired);
  assert.ok(await resolve({ iat: now - 64, exp: now - 4 }));
  for (const claims of [{ aud: 'other' }, { exp: null }, { admin_url: '/relative' }, { store_id: '' }, { iat: now - 6, exp: now - 6 }]) {
    await assert.rejects(resolve(claims), general);
  }
  // Expiry is said last: of a context that is for this app and store, with a signature that held
  await assert.rejects(resolve({ ...expired, aud: 'other' }), general);
  await assert.rejects(resolve(expired, { appId: 'other' }), general);
  await assert.rejects(resolve(expired, { storeId: 'other' }), general);
  await assert.rejects(resolve({ ...expired, nbf: 'soon' }), general);
  const [head, body, signature] = signer.token(expired).split('.');
  const forged = `${head}.${body}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
  await assert.rejects(verifySwellContext(new Headers({ 'Swell-Context': forged }), { env }), general);
  // An error of the caller's own header reader is not passed on
  const reader = { get: name => {
    if (name === 'Swell-Context') return signer.token({});
    throw new SwellError('Reader failed', { status: 503, code: 'reader_down' });
  } };
  await assert.rejects(verifySwellContext(reader, { env }), general);
});

test('malformed JWTs and unsupported JOSE headers fail without fetching keys', async () => {
  const { signer, env } = fixture();
  globalThis.fetch = () => assert.fail('unexpected fetch');
  const parts = signer.token().split('.');
  for (const token of ['', 'x', 'a.b.c', `${parts[0]}.${parts[1]}.AA`, `${parts[0]}=.${parts[1]}.${parts[2]}`, 'x'.repeat(16385),
    signer.token({}, { alg: 'none' }), signer.token({}, { alg: 'HS256' }), signer.token({}, { kid: '' }),
    signer.token({}, { crit: ['custom'] }), signer.token({}, { b64: false }),
    `bnVsbA.${parts[1]}.${parts[2]}`, `${parts[0]}.W10.${parts[2]}`,
  ]) await assert.rejects(verifySwellContext(new Headers({ 'Swell-Context': token }), { env }), invalid);
  await assert.rejects(verifySwellContext(new Headers(), { env }), invalid);
});

test('local bypass requires exactly false and skips keys, but retains claim validation', async () => {
  const { signer, env } = fixture();
  const token = signer.token().split('.');
  token[2] = Buffer.alloc(64).toString('base64url');
  const headers = new Headers({ 'Swell-Context': token.join('.'), 'SWELL_VERIFY_HEADERS': 'false' });
  for (const value of [undefined, 'true', '', '0', 'FALSE', ' false ', false]) {
    await assert.rejects(verifySwellContext(headers, { env: { ...env, SWELL_VERIFY_HEADERS: value } }), invalid);
  }
  globalThis.fetch = () => assert.fail('bypass must not fetch');
  const disabled = { ...env, SWELL_VERIFY_HEADERS: 'false' };
  const context = await verifySwellContext(headers, { env: disabled });
  assert.equal(context.signatureVerified, false);
  assert.deepEqual(requireStoreUser(context), { userId: 'user', storeId: 'store' });
  await assert.rejects(verifySwellContext(headers, { env: disabled, appId: 'other' }), invalid);
  for (const claims of [{ exp: 1 }, { admin: true }, { store_id: '' }]) {
    await assert.rejects(verifySwellContext(new Headers({ 'Swell-Context': signer.token(claims) }), { env: disabled }), invalid);
  }
});

test('runtime env is read at call time; explicit env replaces it', async () => {
  const { signer, env } = fixture();
  const previous = process.env.SWELL_VERIFY_HEADERS;
  const previousUrl = process.env.SWELL_HEADERS_JWKS_URL;
  try {
    process.env.SWELL_VERIFY_HEADERS = 'false'; process.env.SWELL_HEADERS_JWKS_URL = env.SWELL_HEADERS_JWKS_URL;
    const headers = new Headers({ 'Swell-Context': signer.token() });
    assert.equal((await verifySwellContext(headers)).signatureVerified, false);
    assert.equal((await verifySwellContext(headers, { env })).signatureVerified, true);
    process.env.SWELL_VERIFY_HEADERS = 'true';
    assert.equal((await verifySwellContext(headers)).signatureVerified, true);
  } finally {
    if (previous === undefined) delete process.env.SWELL_VERIFY_HEADERS; else process.env.SWELL_VERIFY_HEADERS = previous;
    if (previousUrl === undefined) delete process.env.SWELL_HEADERS_JWKS_URL; else process.env.SWELL_HEADERS_JWKS_URL = previousUrl;
  }
});

test('JWKS override is trusted configuration, not a token or plain-header URL', async () => {
  const { signer, env } = fixture();
  const headers = new Headers({ 'Swell-Context': signer.token({}, { jku: 'https://evil.test/keys' }), 'Swell-Headers-Jwks-Url': 'https://evil.test/keys' });
  assert.ok(await verifySwellContext(headers, { env }));
  for (const url of ['', '/relative', 'ftp://host/keys', 'https://user:pass@host/keys', 'https://host/keys?query=1']) {
    await assert.rejects(verifySwellContext(headers, { env: { SWELL_HEADERS_JWKS_URL: url } }), /SWELL_HEADERS_JWKS_URL/);
  }
});

test('JWKS cache deduplicates concurrent fetches, refreshes rotation and limits unknown-kid fetches', async t => {
  const { resolve, env, signer, calls } = fixture();
  let now = Date.now(); t.mock.method(Date, 'now', () => now);
  await Promise.all(Array.from({ length: 8 }, () => resolve())); assert.equal(calls(), 1);
  await resolve(); assert.equal(calls(), 1);
  const replacement = createSigner();
  let refreshes = 0;
  globalThis.fetch = async () => { refreshes++; return Response.json({ keys: [signer.jwk, replacement.jwk] }); };
  const rotated = () => verifySwellContext(new Headers({ 'Swell-Context': replacement.token() }), { env });
  await assert.rejects(rotated(), invalid); assert.equal(refreshes, 0);
  now += 30_001;
  await Promise.all([rotated(), rotated()]); assert.equal(refreshes, 1);
  for (let i = 0; i < 10; i++) await assert.rejects(resolve({}, {}, { kid: `unknown-${i}` }), invalid);
  assert.equal(refreshes, 1);
  now += 300_001;
  await resolve(); assert.equal(refreshes, 2);
});

test('expired keys fail closed during outages and failed fetches have a cooldown', async t => {
  const { resolve } = fixture(); let now = Date.now(); t.mock.method(Date, 'now', () => now);
  await resolve();
  let calls = 0; globalThis.fetch = async () => { calls++; throw new Error('offline'); };
  await resolve(); assert.equal(calls, 0); // usable public keys survive a brief outage
  now += 300_001;
  await assert.rejects(resolve(), unavailable);
  await assert.rejects(resolve(), unavailable); assert.equal(calls, 1);
  now += 1_001;
  await assert.rejects(resolve(), unavailable); assert.equal(calls, 2);
});

test('a cold key fetch recovers one second after failure and deduplicates retries', async t => {
  const { resolve, signer } = fixture();
  let now = Date.now(); t.mock.method(Date, 'now', () => now);
  let calls = 0;
  globalThis.fetch = async () => { calls++; now += 5000; throw new Error('timeout'); };
  await Promise.all(Array.from({ length: 8 }, () => assert.rejects(resolve(), unavailable)));
  assert.equal(calls, 1);
  globalThis.fetch = async () => { calls++; return Response.json({ keys: [signer.jwk] }); };
  now += 999;
  await assert.rejects(resolve(), unavailable); assert.equal(calls, 1);
  now += 1;
  const contexts = await Promise.all(Array.from({ length: 8 }, () => resolve()));
  assert.ok(contexts.every(context => context.signatureVerified));
  assert.equal(calls, 2);
});

test('JWKS failures, empty keys and invalid key material are service errors, never bypass', async () => {
  for (const response of [() => new Response('', { status: 302 }), () => new Response('', { status: 500 }),
    () => new Response('not json'), () => Response.json({ keys: [] }), () => Response.json({}),
    () => Response.json({ keys: [{ kid: 'bad', kty: 'EC', crv: 'P-256', x: 'invalid', y: 'invalid' }] })]) {
    const { resolve } = fixture(); globalThis.fetch = async () => response(); await assert.rejects(resolve(), unavailable);
  }
});

test('a pending rotation refresh cannot block requests using fresh cached keys', { timeout: 1000 }, async t => {
  const { resolve } = fixture(); let now = Date.now(); t.mock.method(Date, 'now', () => now);
  await resolve(); now += 30_001;
  let rejectRefresh;
  globalThis.fetch = () => new Promise((_resolve, reject) => { rejectRefresh = reject; });
  t.after(() => rejectRefresh?.(new Error('offline')));
  const refreshing = assert.rejects(resolve({}, {}, { kid: 'unknown' }), unavailable);
  assert.equal((await resolve()).signatureVerified, true);
  rejectRefresh(new Error('offline'));
  await refreshing;
  assert.equal((await resolve()).signatureVerified, true);
});

test('surface claim is exposed when present and rejected when unknown', async () => {
  const { resolve } = fixture();
  assert.equal((await resolve({ surface: 'admin' })).surface, 'admin');
  assert.equal((await resolve({ surface: 'checkout' })).surface, 'checkout');
  assert.equal((await resolve({ surface: 'storefront' })).surface, 'storefront');
  assert.equal((await resolve()).surface, undefined);
  assert.equal((await resolve({ surface: null })).surface, undefined);
  await assert.rejects(resolve({ surface: 'other' }), invalid);
  await assert.rejects(resolve({ surface: 1 }), invalid);
});

test('storefront claims (host, account, mode) are exposed when present and validated; isStorefrontRequest needs the storefront surface and a storefront', async () => {
  const { resolve } = fixture();
  const ctx = await resolve({ surface: 'storefront', storefront_id: 'sf1', storefront_host: 'shop.example.com', account_id: 'acc1', mode: 'live' });
  assert.deepEqual([ctx.storefrontId, ctx.storefrontHost, ctx.accountId, ctx.mode], ['sf1', 'shop.example.com', 'acc1', 'live']);
  assert.equal(isStorefrontRequest(ctx), true);
  const anonymous = await resolve({ surface: 'storefront', storefront_id: 'sf1', storefront_host: 'store--sf1--preview.swell.store', account_id: null, mode: 'preview' });
  assert.equal(anonymous.accountId, undefined);
  assert.equal(isStorefrontRequest(anonymous), true);
  assert.equal(isStorefrontRequest(await resolve({ surface: 'storefront' })), false, 'no storefront');
  assert.equal(isStorefrontRequest(await resolve({ surface: 'admin', storefront_id: 'sf1' })), false);
  assert.equal(isStorefrontRequest(await resolve()), false);
  const plain = await resolve();
  assert.deepEqual([plain.storefrontHost, plain.accountId, plain.mode], [undefined, undefined, undefined]);
  for (const bad of [{ storefront_host: 'Shop.Example.com' }, { storefront_host: 'https://shop.example' }, { storefront_host: 1 }, { account_id: 2 }, { account_id: '' }, { mode: 'draft' }]) {
    await assert.rejects(resolve({ surface: 'storefront', storefront_id: 'sf1', ...bad }), invalid, JSON.stringify(bad));
  }
});

test('a proxied write: same_origin and form are exposed as sameOrigin and form and validated; isStorefrontWrite needs a storefront request and sameOrigin', async () => {
  const { resolve } = fixture();
  const base = { surface: 'storefront', storefront_id: 'sf1', storefront_host: 'shop.example.com' };
  const write = await resolve({ ...base, same_origin: true, form: { jti: 'AAAAAAAAAAAAAAAAAAAAAA', iat: 1700000000 } });
  assert.equal(write.sameOrigin, true);
  assert.deepEqual(write.form, { jti: 'AAAAAAAAAAAAAAAAAAAAAA', iat: 1700000000 });
  assert.ok(Object.isFrozen(write.form));
  assert.equal(isStorefrontWrite(write), true);
  const read = await resolve(base);
  assert.deepEqual([read.sameOrigin, read.form, isStorefrontWrite(read)], [undefined, undefined, false]);
  assert.equal((await resolve({ ...base, same_origin: false })).sameOrigin, undefined);
  assert.equal(isStorefrontWrite(await resolve({ surface: 'admin', storefront_id: 'sf1', same_origin: true })), false);
  for (const bad of [{ same_origin: 'yes' }, { form: 'x' }, { form: { jti: 'short', iat: 1 } }, { form: { jti: 'AAAAAAAAAAAAAAAAAAAAAA' } }, { form: { jti: 'A'.repeat(22) + '/', iat: 1 } }]) {
    await assert.rejects(resolve({ ...base, ...bad }), invalid, JSON.stringify(bad));
  }
});

test('checkout claims (cart, account) are exposed when present and validated', async () => {
  const { resolve } = fixture();
  const ctx = await resolve({ surface: 'checkout', cart_id: 'cart1', account_id: 'acc1' });
  assert.deepEqual([ctx.cartId, ctx.accountId], ['cart1', 'acc1']);
  const guest = await resolve({ surface: 'checkout', cart_id: 'cart1', account_id: null });
  assert.deepEqual([guest.cartId, guest.accountId], ['cart1', undefined]);
  assert.equal((await resolve()).cartId, undefined);
  for (const bad of [{ cart_id: '' }, { cart_id: 3 }, { account_id: '' }]) {
    await assert.rejects(resolve({ surface: 'checkout', cart_id: 'cart1', ...bad }), invalid, JSON.stringify(bad));
  }
});

test('checkout_host and app_host are exposed as checkoutHost and appHost when they are hosts, and refused otherwise', async () => {
  const { resolve } = fixture();
  const ctx = await resolve({ surface: 'checkout', cart_id: 'cart1', checkout_host: 'www.shop.example.com', app_host: 'store--inst1--app.swell.store' });
  assert.deepEqual([ctx.checkoutHost, ctx.appHost], ['www.shop.example.com', 'store--inst1--app.swell.store']);
  const local = await resolve({ surface: 'checkout', cart_id: 'cart1', checkout_host: 'test.swell.test:3000', app_host: 'test--inst1--app.swell.test:3000' });
  assert.deepEqual([local.checkoutHost, local.appHost], ['test.swell.test:3000', 'test--inst1--app.swell.test:3000']);
  assert.equal((await resolve({ surface: 'admin', app_host: 'store--inst1--app.swell.store' })).appHost, 'store--inst1--app.swell.store');
  const plain = await resolve({ checkout_host: null, app_host: null });
  assert.deepEqual([plain.checkoutHost, plain.appHost], [undefined, undefined]);
  for (const field of ['checkout_host', 'app_host']) {
    for (const bad of ['', 'Shop.Example.com', 'https://shop.example.com', 'shop.example.com/checkout', 7]) {
      await assert.rejects(resolve({ surface: 'checkout', cart_id: 'cart1', [field]: bad }), invalid, `${field} ${JSON.stringify(bad)}`);
    }
  }
});

test('storefront client_ip is exposed as clientIp when it is an address, and refused otherwise', async () => {
  const { resolve } = fixture();
  const base = { surface: 'storefront', storefront_id: 'sf1' };
  assert.equal((await resolve({ ...base, client_ip: '203.0.113.7' })).clientIp, '203.0.113.7');
  assert.equal((await resolve({ ...base, client_ip: '2001:db8::1' })).clientIp, '2001:db8::1');
  assert.equal((await resolve({ ...base, client_ip: null })).clientIp, undefined);
  assert.equal((await resolve(base)).clientIp, undefined);
  for (const bad of ['', 'not an ip', 7, 'a'.repeat(60)]) await assert.rejects(resolve({ ...base, client_ip: bad }), invalid, JSON.stringify(bad));
});

test('host_app (a storefront host calling on a shopper\'s behalf) is exposed as hostApp when it is an app id, and refused otherwise', async () => {
  const { resolve } = fixture();
  const base = { surface: 'storefront', storefront_id: 'sf1', storefront_host: 'shop.example.com', account_id: 'acc1', mode: 'live' };
  const ctx = await resolve({ ...base, host_app: 'wave' });
  assert.deepEqual([ctx.hostApp, ctx.accountId, ctx.clientIp], ['wave', 'acc1', undefined]);
  assert.equal(isStorefrontRequest(ctx), true, 'still a storefront request; hostApp says who asserted it');
  assert.equal((await resolve({ ...base, host_app: 'gift_cards-2' })).hostApp, 'gift_cards-2');
  assert.equal((await resolve(base)).hostApp, undefined);
  assert.equal((await resolve({ ...base, host_app: null })).hostApp, undefined);
  for (const bad of ['', 'Wave', 'a b', 7, 'x'.repeat(65)]) await assert.rejects(resolve({ ...base, host_app: bad }), invalid, JSON.stringify(bad));
});

test('the verified page or config request exposes only its bound cart projection', async () => {
  const { signer, env } = fixture();
  async function read(value, { claims = {}, encoded = value, verify = true } = {}) {
    const token = signer.token({ storefront_id: 'front', cart_observation: {
      digest: createHash('sha256').update(value).digest('base64url'), nonce: 'n'.repeat(22), binding: 'b'.repeat(43) }, ...claims });
    const headers = new Headers({ 'Swell-Context': token, 'Swell-Public-Key': 'pk' });
    if (encoded !== null) headers.set('Swell-Storefront-Context', encoded);
    const context = await verifySwellContext(headers, { env: { ...env, SWELL_VERIFY_HEADERS: String(verify) } });
    const config = getStorefrontConfig(context);
    assert.equal('cart' in config || 'initialCart' in config, false);
    const seed = getStorefrontCartSeed(context);
    if (seed) {
      assert.deepEqual(Object.keys(seed).sort(), ['apiUrl', 'binding', 'cart', 'expiresAt', 'issuedAt', 'nonce']);
      assert.equal(seed.cart, getStorefrontCartSummary(context));
      assert.ok(Object.isFrozen(seed));
    }
    return getStorefrontCartSummary(context);
  }
  const header = cart => encodeURIComponent(JSON.stringify({ cart, account: { id: 'private' } }));
  for (const n of [0, 7]) assert.deepEqual(await read(header({ id: 'current', item_quantity: n, extra: true })),
    { id: 'current', item_quantity: n });
  assert.equal(await read(header(null)), null);
  for (const cart of [undefined, {}, { id: '', item_quantity: 0 }, { id: 'c', item_quantity: -1 }, { id: 'c', item_quantity: 1.5 }]) {
    assert.equal(await read(header(cart)), undefined);
  }
  for (const options of [{ encoded: null }, { encoded: header(null) }, { verify: false },
    { claims: { cart_observation: undefined } }, { claims: { surface: 'storefront' } },
    { claims: { surface: 'checkout' } }, { claims: { storefront_id: null } }]) {
    assert.equal(await read(header({ id: 'c', item_quantity: 1 }), options), undefined);
  }
  assert.equal(await read('%'), undefined);
  assert.equal(await read('x'.repeat(15600)), undefined);
});

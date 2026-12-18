import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createAI, SwellAI, SKILL_TOOL } from '../dist/ai.js';
import { SwellError } from '../dist/index.js';
const nativeFetch = globalThis.fetch;
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
afterEach(() => { globalThis.fetch = nativeFetch; });
const options = { storeUrl: 'https://store.swell.test/', secretKey: 'app_sk_test' };
const sse = events => events.map(([event, data]) => `event: ${event}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`).join('');
const streamOf = (text, size = 7) => new ReadableStream({
  start(controller) {
    const bytes = new TextEncoder().encode(text);
    for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
    controller.close();
  },
});

test('ai validates its options before any request', () => {
  globalThis.fetch = () => assert.fail('unexpected fetch');
  const context = { storeId: 's', adminUrl: 'https://store.swell.test', accessToken: 'app_sk_test' };
  for (const bad of [{}, { ...options, secretKey: '' }, { ...options, storeUrl: 'ftp://store' }, { ...options, storeUrl: 'https://store.test/?x=1' },
    { context: { ...context, accessToken: undefined } }, { context, secretKey: 'k' }, { context, storeUrl: options.storeUrl }]) {
    assert.throws(() => createAI(bad));
  }
  assert.ok(createAI({ context }) instanceof SwellAI);
  assert.equal(SKILL_TOOL, 'swell_skill');
});

test('messages.create posts the task to the store gateway with the app key', async () => {
  const body = { model: 'swell-data', max_tokens: 100, messages: [{ role: 'user', content: 'Hi' }], swell: { effort: 'low', skills: ['swell-backend-api'] } };
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://store.swell.test/ai/v1/messages');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.headers.Authorization, 'Bearer app_sk_test');
    assert.equal(init.headers['User-Agent'], `swell-apps-sdk/${version}`);
    assert.equal(init.headers['Content-Type'], 'application/json');
    assert.equal(init.headers['Swell-Request-ID'], 'request');
    assert.deepEqual(JSON.parse(init.body), { ...body, stream: false });
    return Response.json({ content: [{ type: 'text', text: 'Hello' }], stop_reason: 'end_turn', swell: { task: 'data', model: 'm', cost_micros: 12 } });
  };
  const context = { storeId: 's', adminUrl: 'https://store.swell.test', accessToken: 'app_sk_test', requestId: 'request' };
  const message = await createAI({ context }).messages.create(body);
  assert.equal(message.content[0].text, 'Hello');
  assert.equal(message.swell.cost_micros, 12);
});

test('gateway errors reject as SwellError with the status and Swell code', async () => {
  const ai = createAI(options);
  globalThis.fetch = async () => Response.json({ type: 'error', error: { type: 'permission_error', message: 'AI is not enabled for this app.', code: 'ai_not_enabled' } }, { status: 403 });
  await assert.rejects(ai.messages.create({ model: 'swell-design', max_tokens: 1, messages: [] }),
    error => error instanceof SwellError && error.status === 403 && error.code === 'ai_not_enabled' && error.message === 'AI is not enabled for this app.');
  globalThis.fetch = async () => new Response('', { status: 302, headers: { Location: 'https://other.test' } });
  await assert.rejects(ai.status(), error => error.status === 302 && /302/.test(error.message));
});

test('a kept-alive answer: asked for on messages and images, and an error that ends it rejects with its status', async () => {
  const seen = [];
  let calls = 0;
  const late = (status, type) => `   ${JSON.stringify({ type: 'error', error: { type, message: 'Late', code: type, status } })}`;
  globalThis.fetch = async (url, init) => {
    calls += 1;
    seen.push([new URL(url).pathname, new Headers(init.headers).get('Swell-AI-Keep-Alive')]);
    return new Response(late(529, 'overloaded_error'), { headers: { 'Content-Type': 'application/json' } });
  };
  // A late 529 is repeated like a 529 status would be
  await assert.rejects(createAI({ ...options, retries: 2 }).messages.create({ model: 'swell-data', max_tokens: 1, messages: [] }),
    error => error instanceof SwellError && error.status === 529 && error.code === 'overloaded_error' && error.message === 'Late');
  assert.equal(calls, 3);
  assert.ok(seen.every(([path, keep]) => path.endsWith('/messages') && keep === '1'));

  // A late refusal is not
  calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response(late(400, 'invalid_request_error')); };
  await assert.rejects(createAI({ ...options, retries: 2 }).images.create({ model: 'swell-image', prompt: 'x' }), error => error.status === 400);
  assert.equal(calls, 1);

  // Other calls don't ask for it
  seen.length = 0;
  globalThis.fetch = async (url, init) => { seen.push(new Headers(init.headers).get('Swell-AI-Keep-Alive')); return new Response('{}'); };
  await createAI(options).status();
  assert.deepEqual(seen, [null]);

  globalThis.fetch = async () => new Response(`  ${JSON.stringify({ content: [{ type: 'text', text: 'Late' }], stop_reason: 'end_turn', swell: { task: 'data', model: 'm' } })}`);
  const message = await createAI(options).messages.create({ model: 'swell-data', max_tokens: 1, messages: [] });
  assert.equal(message.content[0].text, 'Late');
});

test('messages.stream yields each event across chunk boundaries, ending with swell', async () => {
  const events = [
    ['message_start', { type: 'message_start', message: { content: [] } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hé' } }],
    ['message_stop', { type: 'message_stop' }],
    ['swell', { type: 'swell', task: 'design', model: 'm', cost_micros: 3 }],
  ];
  globalThis.fetch = async (url, init) => {
    assert.equal(JSON.parse(init.body).stream, true);
    return new Response(streamOf(`: ping\n\n${sse(events)}`), { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const seen = [];
  for await (const event of createAI(options).messages.stream({ model: 'swell-design', max_tokens: 1, messages: [] })) seen.push(event);
  assert.deepEqual(seen, events.map(([, data]) => data));
});

test('messages.stream throws an error event as SwellError', async () => {
  globalThis.fetch = async () => new Response(streamOf(sse([
    ['message_start', { type: 'message_start' }],
    ['error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded', code: 'overloaded' } }],
  ])));
  const seen = [];
  await assert.rejects(async () => {
    for await (const event of createAI(options).messages.stream({ model: 'swell-design', max_tokens: 1, messages: [] })) seen.push(event.type);
  }, error => error instanceof SwellError && error.code === 'overloaded' && error.message === 'Overloaded');
  assert.deepEqual(seen, ['message_start']);
});

test('images, status, runs and skills call their routes', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push([init.method, url.replace('https://store.swell.test/ai/v1', ''), init.body && JSON.parse(init.body), init.headers['Swell-Context']]);
    if (url.endsWith('/runs')) return Response.json({ run: 'r', token: 'app_rt_x', expires_at: '2026-12-01T00:00:00.000Z', scopes: ['read_products'] });
    return Response.json({ ok: true });
  };
  const ai = createAI(options);
  await ai.status();
  await ai.images.create({ model: 'swell-image', prompt: 'A cat', size: '1024x1024' });
  assert.deepEqual((await ai.runs.start('context.token')).scopes, ['read_products']);
  await assert.rejects(ai.runs.start(''), /Swell-Context/);
  const sent = calls.length; await assert.rejects(ai.runs.start(null), /Swell-Context/); assert.equal(calls.length, sent);
  await ai.skills.list();
  await ai.skills.read(null);
  await ai.skills.read('swell-app/SKILL.md#Models', ['swell-app', 'swell-backend-api']);
  assert.deepEqual(calls, [
    ['GET', '/status', undefined, undefined],
    ['POST', '/images', { model: 'swell-image', prompt: 'A cat', size: '1024x1024' }, undefined],
    ['POST', '/runs', undefined, 'context.token'],
    ['GET', '/skills', undefined, undefined],
    ['GET', '/skills/read', undefined, undefined],
    ['GET', '/skills/read?topic=swell-app%2FSKILL.md%23Models&skills=swell-app%2Cswell-backend-api', undefined, undefined],
  ]);
});

test('skills.answer answers a swell_skill tool use, and a missing topic as an error result', async () => {
  const ai = createAI(options);
  globalThis.fetch = async url => (new URL(url).searchParams.get('topic') === 'nope'
    ? Response.json({ type: 'error', error: { type: 'not_found_error', message: 'No skill file named nope.', code: 'skill_not_found' } }, { status: 404 })
    : Response.json({ topic: null, text: 'swell-app/SKILL.md' }));
  assert.deepEqual(await ai.skills.answer({ id: 't1', input: { topic: null } }, ['swell-app']),
    { type: 'tool_result', tool_use_id: 't1', content: 'swell-app/SKILL.md' });
  assert.deepEqual(await ai.skills.answer({ id: 't2', input: { topic: 'nope' } }, ['swell-app']),
    { type: 'tool_result', tool_use_id: 't2', content: 'No skill file named nope.', is_error: true });
  globalThis.fetch = async () => Response.json({ type: 'error', error: { type: 'api_error', message: 'failed', code: 'server_error' } }, { status: 500 });
  await assert.rejects(ai.skills.answer({ id: 't3', input: { topic: 'x' } }, ['swell-app']), error => error.status === 500);
});

test('a call takes a signal, and an aborted call rejects without a retry', async () => {
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    assert.ok(init.signal instanceof AbortSignal);
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  };
  const controller = new AbortController();
  const pending = createAI({ ...options, retries: 2 }).messages.create({ model: 'swell-data', max_tokens: 1, messages: [] }, { signal: controller.signal });
  controller.abort(new Error('deadline'));
  await assert.rejects(pending, /deadline/);
  assert.equal(calls, 1);
});

test('retries repeats a busy, failed or unreachable call, and never a refusal', async () => {
  const answers = [];
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  const busy = () => Response.json({ type: 'error', error: { type: 'rate_limit_error', message: 'Busy', code: 'rate_limited' } }, { status: 429, headers: { 'Retry-After': '0' } });
  const ok = () => Response.json({ content: [], stop_reason: 'end_turn', swell: { task: 'data', model: 'm' } });
  const body = { model: 'swell-data', max_tokens: 1, messages: [] };

  answers.push(busy(), new Response('down', { status: 503, headers: { 'Retry-After': '0' } }), ok());
  assert.equal((await createAI({ ...options, retries: 2 }).messages.create(body)).stop_reason, 'end_turn');
  assert.equal(calls, 3);

  calls = 0; answers.push(busy(), busy());
  await assert.rejects(createAI({ ...options, retries: 1 }).messages.create(body), error => error.status === 429 && error.code === 'rate_limited');
  assert.equal(calls, 2);

  calls = 0; answers.push(Response.json({ type: 'error', error: { type: 'billing_error', message: 'Out', code: 'ai_credits_exhausted' } }, { status: 402 }));
  await assert.rejects(createAI({ ...options, retries: 3 }).messages.create(body), error => error.status === 402);
  assert.equal(calls, 1);

  calls = 0; answers.push(new TypeError('fetch failed'), ok());
  assert.equal((await createAI({ ...options, retries: 1 }).images.create({ model: 'swell-image', prompt: 'x' })).stop_reason, 'end_turn');
  assert.equal(calls, 2);

  calls = 0; answers.push(busy());
  await assert.rejects(createAI(options).status(), error => error.status === 429);
  assert.equal(calls, 1);
});

test('an abort during a retry wait rejects at once', async () => {
  globalThis.fetch = async () => new Response('busy', { status: 429, headers: { 'Retry-After': '30' } });
  const started = Date.now();
  await assert.rejects(createAI({ ...options, retries: 1 }).messages.create({ model: 'swell-data', max_tokens: 1, messages: [] }, { signal: AbortSignal.timeout(50) }),
    error => error.name === 'TimeoutError');
  assert.ok(Date.now() - started < 5000);
});

test('retries is a whole number from 0 to 5', () => {
  for (const retries of [-1, 6, 1.5, '2']) assert.throws(() => createAI({ ...options, retries }), /retries/);
});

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

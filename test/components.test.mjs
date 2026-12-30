import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { PROTOCOL, PROTOCOL_VERSION, TOKEN_HEADER, wrap, unwrap } from '../dist/components-protocol.js';
import { placeFrame } from '../dist/components-placement.js';
import { embedComponent } from '../dist/components-host.js';
import { createComponents } from '../dist/components-client.js';
import { startComponentFrame } from '../dist/components-frame.js';
import { paymentActions } from '../dist/components-payment.js';

const HOST = 'https://store.swell.test';
const FRAME = 'https://store--inst--app.swell.test';
const SRC = `${FRAME}/.swell/components/Picker?v=abc`;
const nativeFetch = globalThis.fetch;
// Describes DOM objects briefly, so a failing assertion never makes assert inspect (and serialize) a happy-dom window
function describeNode(value) {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== 'object') return JSON.stringify(value);
  if (typeof value.localName !== 'string') return `[${value.constructor?.name ?? 'object'}]`;
  const marks = Array.from(value.attributes ?? []).filter(({ name }) => name === 'id' || name.startsWith('data-')).map(({ name, value: text }) => `${name}=${text}`);
  return `<${value.localName}${marks.length ? ` ${marks.join(' ')}` : ''}>`;
}

function assertSame(actual, expected, label = '') {
  if (actual !== expected) throw new Error(`${label || 'expected the same node'}: got ${describeNode(actual)}, expected ${describeNode(expected)}`);
}

function assertNotSame(actual, other, label = '') {
  if (actual === other) throw new Error(`${label || 'expected different nodes'}: both are ${describeNode(actual)}`);
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const animationFrame = win => new Promise(resolve => win.requestAnimationFrame(resolve));
const flush = () => new Promise(resolve => setImmediate(resolve));
// Settles a promise that should already have settled, without hanging when it has not.
const settled = promise => Promise.race([promise.then(value => ({ value }), error => ({ error })), flush().then(() => 'pending')]);

function hostWindow(t) {
  const win = new Window({ url: `${HOST}/admin`, settings: { disableIframePageLoading: true } });
  t.after(() => win.happyDOM.close());
  return win;
}

test('protocol wraps messages and only unwraps its own channel and version', () => {
  assert.equal(TOKEN_HEADER, 'Swell-Component-Token');
  const message = wrap('c1', { type: 'change', value: 'red' });
  assert.deepEqual(message, { type: 'change', value: 'red', $swell: PROTOCOL, v: PROTOCOL_VERSION, channel: 'c1' });
  assert.equal(unwrap(message, 'c1'), message);
  assert.equal(unwrap(message, 'c2'), null);
  assert.equal(unwrap({ ...message, v: PROTOCOL_VERSION + 1 }, 'c1'), null);
  assert.equal(unwrap({ ...message, $swell: 'other' }, 'c1'), null);
  assert.equal(unwrap({ ...message, type: 1 }, 'c1'), null);
  for (const data of [null, 'text', 1, undefined]) assert.equal(unwrap(data, 'c1'), null);
});

function placementSetup(t) {
  const win = hostWindow(t);
  win.document.body.innerHTML = '<aside id="nav"><a href="#">Home</a></aside><main id="main"><div id="sibling"><input id="field"></div><div id="wrapper"><div id="placeholder"></div></div></main><div id="dim" inert></div>';
  const placeholder = win.document.getElementById('placeholder');
  let rect = { top: 100, left: 20, width: 300, height: 0 };
  placeholder.getBoundingClientRect = () => rect;
  const moves = [];
  const placed = placeFrame(placeholder, SRC, 'Picker', next => moves.push(next));
  t.after(() => placed.destroy());
  const popovers = [];
  placed.iframe.showPopover = () => popovers.push('show');
  placed.iframe.hidePopover = () => popovers.push('hide');
  const inert = () => ['nav', 'main', 'sibling', 'wrapper', 'dim'].filter(id => win.document.getElementById(id).hasAttribute('inert'));
  return { win, placeholder, placed, iframe: placed.iframe, moves, popovers, inert, move: next => { rect = { ...rect, ...next }; } };
}

test('the iframe sits in the placeholder and fills it', (t) => {
  const { placeholder, placed, iframe } = placementSetup(t);
  assertSame(iframe.parentElement, placeholder);
  assert.equal(iframe.src, SRC);
  assert.equal(iframe.title, 'Picker');
  assert.equal(iframe.getAttribute('allow'), 'payment *; publickey-credentials-get *');
  assert.equal(iframe.hasAttribute('sandbox'), false);
  assert.equal(iframe.hasAttribute('popover'), false, 'host styles for popovers do not reach the iframe in the page');
  assert.deepEqual([iframe.style.display, iframe.style.position, iframe.style.width, iframe.style.height, iframe.style.borderWidth],
    ['block', 'static', '100%', '100%', '0px']);
  assert.equal(placeholder.style.height, '0px', 'no height before the component reports one');
  placed.setHeight(120);
  assert.equal(placeholder.style.height, '120px');
});

test('overlay lifts the iframe into the top layer, makes the rest of the page inert and locks its scroll', async (t) => {
  const { win, placed, iframe, moves, popovers, inert, move } = placementSetup(t);
  win.document.documentElement.style.overflow = 'scroll';
  assert.deepEqual(placed.setOverlay(true), { top: 100, left: 20, width: 300 });
  assert.deepEqual(popovers, ['show']);
  assert.equal(iframe.getAttribute('popover'), 'manual');
  assert.deepEqual([iframe.style.position, iframe.style.width, iframe.style.height], ['fixed', '100vw', '100vh']);
  assert.equal(win.document.documentElement.style.overflow, 'hidden');
  assert.deepEqual(inert(), ['nav', 'sibling', 'dim'], 'everything beside the path to the iframe');
  placed.setOverlay(true);
  assert.deepEqual(popovers, ['show'], 'a repeated overlay changes nothing');
  move({ top: 60 });
  await animationFrame(win);
  assert.deepEqual(moves, [{ top: 60, left: 20, width: 300 }]);
  placed.setOverlay(false);
  assert.deepEqual(popovers, ['show', 'hide']);
  assert.equal(iframe.hasAttribute('popover'), false);
  assert.deepEqual([iframe.style.position, iframe.style.width, iframe.style.height], ['static', '100%', '100%']);
  assert.equal(win.document.documentElement.style.overflow, 'scroll');
  assert.deepEqual(inert(), ['dim'], 'an element that was inert before stays inert');
  move({ top: 10 });
  await animationFrame(win);
  assert.equal(moves.length, 1, 'no moves are reported after overlay');
});

// The page as elementFromPoint sees it: the iframe shows inside `shown`, except under the boxes in `over`
function pageOver(win, iframe, box, { shown = box, over = [] } = {}) {
  const inside = (area, x, y) => x >= area.left && x < area.right && y >= area.top && y < area.bottom;
  iframe.getBoundingClientRect = () => ({ ...box, width: box.right - box.left, height: box.bottom - box.top });
  win.document.elementFromPoint = (x, y) => (inside(shown, x, y) && !over.some(area => inside(area, x, y)) ? iframe : win.document.body);
}
const near = (actual, expected) => Math.abs(actual - expected) <= 0.25;

test('the place names the edges past which the page hides the component, and overlay keeps them', async (t) => {
  const { win, placed, iframe, moves, move } = placementSetup(t);
  const box = { top: 100, left: 20, right: 320, bottom: 400 };
  // A sticky bar over the top 50px, and a scroller that ends 20px above the component's bottom
  pageOver(win, iframe, box, { shown: { ...box, bottom: 380 }, over: [{ top: 0, left: 0, right: 1024, bottom: 150 }] });
  const { clip, ...rect } = placed.place();
  assert.deepEqual(rect, { top: 100, left: 20, width: 300 });
  assert.deepEqual(Object.keys(clip), ['top', 'bottom']);
  assert.ok(near(clip.top, 150) && near(clip.bottom, 380), `the edges are off: ${JSON.stringify(clip)}`);
  // The covering iframe hides the page from elementFromPoint: the edges stay, at their place in the viewport
  placed.setOverlay(true);
  win.document.elementFromPoint = () => iframe;
  move({ top: 60 });
  await animationFrame(win);
  assert.deepEqual(moves, [{ top: 60, left: 20, width: 300, clip }]);
  placed.setOverlay(false);
  assert.equal(placed.place().clip, undefined, 'the edges are found again once the iframe is back in the page');
});

test('the place hides nothing for something over one corner, or when the component shows nowhere', (t) => {
  const { win, placed, iframe } = placementSetup(t);
  const box = { top: 100, left: 20, right: 320, bottom: 400 };
  // A toast over the top right corner: the left of the component shows up to its top edge
  pageOver(win, iframe, box, { over: [{ top: 0, left: 200, right: 1024, bottom: 160 }] });
  assert.equal(placed.place().clip, undefined);
  // A see-through layer over all of the page: hiding the component would lose it
  pageOver(win, iframe, box, { over: [{ top: 0, left: 0, right: 1024, bottom: 768 }] });
  assert.equal(placed.place().clip, undefined);
  // Past the viewport's edge the covering iframe ends too
  pageOver(win, iframe, { ...box, top: -80, bottom: 220 }, { shown: { top: 0, left: 0, right: 1024, bottom: 768 } });
  assert.equal(placed.place().clip, undefined);
});

test('without the Popover API overlay is a fixed box with the top z-index', (t) => {
  const { placed, iframe } = placementSetup(t);
  iframe.showPopover = undefined;
  iframe.hidePopover = undefined;
  placed.setOverlay(true);
  assert.deepEqual([iframe.style.position, iframe.style.zIndex], ['fixed', '2147483647']);
  placed.setOverlay(false);
  assert.equal(iframe.style.position, 'static');
});

test('a Popover API that throws still leaves the overlay styles', (t) => {
  const { placed, iframe } = placementSetup(t);
  iframe.showPopover = () => { throw new Error('InvalidStateError'); };
  placed.setOverlay(true);
  assert.equal(iframe.style.position, 'fixed');
});

test('destroy removes the iframe and restores the page, also during overlay', (t) => {
  const { win, placeholder, placed, iframe, inert } = placementSetup(t);
  placed.setHeight(80);
  placed.setOverlay(true);
  placed.destroy();
  assert.equal(iframe.isConnected, false);
  assert.equal(win.document.documentElement.style.overflow, '');
  assert.equal(placeholder.style.height, '');
  assert.deepEqual(inert(), ['dim']);
});

// happy-dom does not create windows for iframes when page loading is off; stand in for the frame.
function attachFrame(win, iframe = win.document.querySelector('iframe')) {
  const channel = new URL(iframe.src).searchParams.get('channel');
  const sent = [];
  const frameWindow = { postMessage(data, origin) { sent.push({ message: unwrap(structuredClone(data), channel), origin }); } };
  Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
  const receive = (message, { origin = FRAME, source = frameWindow, channel: target = channel } = {}) =>
    win.dispatchEvent(new win.MessageEvent('message', { data: wrap(target, message), origin, source }));
  return { iframe, channel, sent, receive };
}

function embed(t, options = {}) {
  const win = hostWindow(t);
  const placeholder = win.document.createElement('div');
  win.document.body.appendChild(placeholder);
  const handle = embedComponent(placeholder, { src: SRC, value: 'red', context: { id: 'r1' }, settings: { theme: 'dark' }, ...options });
  t.after(() => handle.unmount());
  return { win, placeholder, handle, ...attachFrame(win) };
}

test('host frame URL carries the host origin and a channel', (t) => {
  const { iframe, channel } = embed(t);
  const url = new URL(iframe.src);
  assert.equal(`${url.origin}${url.pathname}`, `${FRAME}/.swell/components/Picker`);
  assert.equal(url.searchParams.get('v'), 'abc');
  assert.equal(url.searchParams.get('parent'), HOST);
  assert.match(channel, /^[0-9a-f-]{36}$/);
});

test('host makes a channel without randomUUID, as on a plain-http host', (t) => {
  // randomUUID exists only in secure contexts; local hosts often run on http
  const own = Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID');
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
  t.after(() => {
    if (own) Object.defineProperty(globalThis.crypto, 'randomUUID', own);
    else delete globalThis.crypto.randomUUID;
  });
  const { channel } = embed(t);
  assert.match(channel, /^[0-9a-f]{32}$/);
});

test('host sends init with the latest props only after the frame says hello', async (t) => {
  const { handle, sent, receive } = embed(t);
  handle.update({ value: 'blue', readonly: true });
  await tick();
  assert.deepEqual(sent, []);
  receive({ type: 'hello' });
  await tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].origin, FRAME);
  assert.equal(sent[0].message.type, 'init');
  assert.equal(sent[0].message.token, null);
  assert.deepEqual(sent[0].message.props, { value: 'blue', context: { id: 'r1' }, params: {}, settings: { theme: 'dark' }, locale: 'en', readonly: true, theme: 'light' });
});

test('host ignores messages from other origins, windows and channels', async (t) => {
  const { win, sent, receive } = embed(t);
  receive({ type: 'hello' }, { origin: 'https://evil.test' });
  receive({ type: 'hello' }, { source: win });
  receive({ type: 'hello' }, { channel: 'other' });
  await tick();
  assert.deepEqual(sent, []);
  receive({ type: 'hello' });
  await tick();
  assert.equal(sent[0].message.type, 'init');
});

test('frame messages resolve ready and drive change, validity, fetched, resize and overlay', async (t) => {
  const { win, placeholder, handle, sent, receive } = embed(t);
  const changes = [];
  const validity = [];
  const fetched = [];
  handle.on('change', value => changes.push(value));
  handle.on('validity', error => validity.push(error));
  handle.on('fetched', (...args) => fetched.push(args));
  receive({ type: 'hello' });
  await tick();
  receive({ type: 'ready' });
  await handle.ready;
  receive({ type: 'change', value: 'green' });
  receive({ type: 'validity', error: 'Required' });
  receive({ type: 'validity', error: 5 });
  receive({ type: 'fetched' });
  receive({ type: 'resize', height: 239.4 });
  receive({ type: 'resize', height: Number.NaN });
  await tick();
  assert.deepEqual(changes, ['green']);
  assert.deepEqual(validity, ['Required', null]);
  assert.deepEqual(fetched, [[undefined]]);
  assert.equal(placeholder.style.height, '240px');
  win.document.documentElement.style.overflow = 'auto';
  receive({ type: 'overlay', on: true });
  await tick();
  assert.equal(win.document.documentElement.style.overflow, 'hidden');
  // The placeholder position, then focus for the modal (focus was on the host page)
  assert.deepEqual(sent.slice(-2).map(({ message }) => message.type), ['rect', 'focus']);
  receive({ type: 'overlay', on: false });
  await tick();
  assert.equal(win.document.documentElement.style.overflow, 'auto');
});

test('the placeholder is marked data-empty while the component renders nothing, and keeps the frame 1px high', async (t) => {
  const { placeholder, handle, receive } = embed(t);
  receive({ type: 'hello' });
  await tick();
  const sizes = [];
  for (const message of [{ height: 1, empty: true }, { height: 48, empty: false }, { height: 1, empty: true }, { height: 0 }, { height: 1 }]) {
    receive({ type: 'resize', ...message });
    await tick();
    sizes.push([placeholder.style.height, placeholder.hasAttribute('data-empty')]);
  }
  // The last two are a frame runtime that sends no `empty`, and a 0 that still leaves the frame its pixel
  assert.deepEqual(sizes, [['1px', true], ['48px', false], ['1px', true], ['1px', false], ['1px', false]]);
  receive({ type: 'resize', height: 1, empty: true });
  await tick();
  handle.unmount();
  assert.equal(placeholder.hasAttribute('data-empty'), false);
});

test('a frame that takes its place first is covered only after it says `placed`', async (t) => {
  const { win, iframe, sent, receive } = embed(t);
  const types = () => sent.map(({ message }) => message.type);
  receive({ type: 'hello', staged: true });
  await tick();
  receive({ type: 'ready' });
  win.document.documentElement.style.overflow = 'auto';
  sent.length = 0;
  receive({ type: 'overlay', on: true });
  assert.deepEqual(types(), ['rect'], 'the frame gets its place');
  assert.deepEqual([iframe.style.position, win.document.documentElement.style.overflow], ['static', 'auto'], 'the page is not covered yet');
  receive({ type: 'placed' });
  assert.deepEqual([iframe.style.position, win.document.documentElement.style.overflow], ['fixed', 'hidden']);
  // The place again, as the page may have moved meanwhile, then focus for the modal
  assert.deepEqual(types(), ['rect', 'rect', 'focus']);
  receive({ type: 'placed' });
  assert.deepEqual(types(), ['rect', 'rect', 'focus'], 'a repeated answer changes nothing');
  receive({ type: 'overlay', on: false });
  assert.deepEqual([iframe.style.position, win.document.documentElement.style.overflow], ['static', 'auto']);
  // An overlay that ends before the frame answers never covers the page
  receive({ type: 'overlay', on: true });
  receive({ type: 'overlay', on: false });
  receive({ type: 'placed' });
  assert.equal(iframe.style.position, 'static');
});

test('emit resolves with the component result and rejects with its error', async (t) => {
  const { handle, sent, receive } = embed(t);
  receive({ type: 'hello' });
  await tick();
  receive({ type: 'ready' });
  const first = handle.emit('submit', { total: 10 });
  await tick();
  const event = sent.at(-1).message;
  assert.deepEqual([event.type, event.name, event.data], ['event', 'submit', { total: 10 }]);
  receive({ type: 'result', call: event.call, result: { ok: true } });
  assert.deepEqual(await first, { ok: true });
  const second = handle.emit('submit');
  await tick();
  receive({ type: 'result', call: sent.at(-1).message.call, error: 'Declined' });
  await assert.rejects(second, /Declined/);
});

test('host announces its actions in init and answers calls', async (t) => {
  const seen = [];
  const { sent, receive } = embed(t, { actions: { createIntent: async (data) => { seen.push(data); return { id: 'order_1' }; } } });
  receive({ type: 'hello' });
  await tick();
  assert.deepEqual(sent[0].message.actions, ['createIntent']);
  receive({ type: 'call', call: 7, name: 'createIntent', data: { amount: 1 } });
  await tick();
  assert.deepEqual(seen, [{ amount: 1 }]);
  const reply = sent.at(-1).message;
  assert.deepEqual([reply.type, reply.call, reply.result, reply.error], ['reply', 7, { id: 'order_1' }, undefined]);
});

test('host replies with the action error and with unknown actions', async (t) => {
  const { sent, receive } = embed(t, { actions: { getIntent: () => { throw new Error('Invalid signature'); } } });
  receive({ type: 'hello' });
  await tick();
  receive({ type: 'call', call: 1, name: 'getIntent', data: null });
  receive({ type: 'call', call: 2, name: 'nope', data: null });
  await tick();
  const replies = sent.filter(({ message }) => message.type === 'reply').map(({ message }) => [message.call, message.error]);
  assert.deepEqual(replies.sort(([a], [b]) => a - b), [[1, 'Invalid signature'], [2, 'Unknown host action "nope"']]);
});

test('host does not resolve inherited properties as actions', async (t) => {
  const { sent, receive } = embed(t, { actions: { ping: () => 'pong' } });
  receive({ type: 'hello' });
  await tick();
  receive({ type: 'call', call: 1, name: 'constructor', data: null });
  await tick();
  assert.equal(sent.at(-1).message.error, 'Unknown host action "constructor"');
});

test('host replies with an error when an action result cannot be cloned', async (t) => {
  const { sent, receive } = embed(t, { actions: { createIntent: () => ({ run() {} }) } });
  receive({ type: 'hello' });
  await tick();
  receive({ type: 'call', call: 3, name: 'createIntent', data: null });
  await tick();
  const reply = sent.at(-1).message;
  assert.equal(reply.type, 'reply');
  assert.equal(reply.call, 3);
  assert.equal(typeof reply.error, 'string');
});

test('token is loaded before init and refreshed a minute before it expires', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  let calls = 0;
  const { sent, receive } = embed(t, { getToken: async () => ({ token: `t${++calls}`, expires: Date.now() / 1000 + 600 }) });
  receive({ type: 'hello' });
  await flush();
  assert.deepEqual(sent.map(({ message }) => [message.type, message.token]), [['init', 't1']]);
  t.mock.timers.tick(539_999);
  await flush();
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(sent.map(({ message }) => [message.type, message.token]), [['init', 't1'], ['token', 't2']]);
});

test('a token inside the refresh window or without a valid expiry is not refreshed in a loop', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const tokens = [{ token: 'short', expires: 1_030 }, { token: 'bad', expires: 'soon' }, { token: 'ok', expires: 1_600 }];
  let calls = 0;
  const errors = [];
  const { handle, sent, receive } = embed(t, { getToken: async () => tokens[calls++] });
  handle.on('error', error => errors.push(error.message));
  receive({ type: 'hello' });
  await flush();
  t.mock.timers.tick(4_999);
  await flush();
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(calls, 2);
  assert.deepEqual(errors, ['getToken must resolve to { token: string, expires: number }']);
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(calls, 3);
  assert.deepEqual(sent.map(({ message }) => [message.type, message.token]), [['init', 'short'], ['token', 'ok']]);
});

test('a failed refresh keeps the current token and retries with backoff', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const results = [{ token: 't1', expires: 1_600 }, new Error('Offline'), new Error('Offline'), { token: 't2', expires: 2_200 }];
  let calls = 0;
  const errors = [];
  const { handle, sent, receive } = embed(t, {
    getToken: async () => {
      const result = results[calls++];
      if (result instanceof Error) throw result;
      return result;
    },
  });
  handle.on('error', error => errors.push(error.message));
  receive({ type: 'hello' });
  await flush();
  t.mock.timers.tick(540_000);
  await flush();
  t.mock.timers.tick(10_000);
  await flush();
  t.mock.timers.tick(19_999);
  await flush();
  assert.equal(calls, 3);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(calls, 4);
  assert.deepEqual(errors, ['Offline', 'Offline']);
  assert.deepEqual(sent.map(({ message }) => [message.type, message.token]), [['init', 't1'], ['token', 't2']]);
});

test('init waits for the token and carries updates made meanwhile', async (t) => {
  let resolveToken;
  const { handle, sent, receive } = embed(t, { getToken: () => new Promise(resolve => { resolveToken = resolve; }) });
  receive({ type: 'hello' });
  await tick();
  handle.update({ value: 'blue' });
  await tick();
  assert.equal(sent.length, 0);
  resolveToken({ token: 't', expires: Date.now() / 1000 + 600 });
  await tick();
  assert.deepEqual(sent.map(({ message }) => message.type), ['init']);
  assert.equal(sent[0].message.props.value, 'blue');
});

test('token failures are reported and the frame gets no token', async (t) => {
  const errors = [];
  const { handle, sent, receive } = embed(t, { getToken: async () => { throw new Error('No session'); } });
  handle.on('error', error => errors.push(error.message));
  receive({ type: 'hello' });
  await tick();
  assert.equal(sent[0].message.token, null);
  assert.deepEqual(errors, ['No session']);
});

test('props that cannot be cloned reject ready and are reported as errors', async (t) => {
  const errors = [];
  const { handle, receive } = embed(t, { context: { format() {} } });
  handle.on('error', error => errors.push(error.name));
  receive({ type: 'hello' });
  await tick();
  assert.deepEqual(errors, ['DataCloneError']);
  assert.equal((await settled(handle.ready)).error?.name, 'DataCloneError');
});

test('an event with data that cannot be cloned rejects that emit', async (t) => {
  const { handle, sent, receive } = embed(t);
  receive({ type: 'hello' });
  await tick();
  receive({ type: 'ready' });
  await handle.ready;
  assert.equal((await settled(handle.emit('submit', { format() {} }))).error?.name, 'DataCloneError');
  const next = handle.emit('submit', { ok: true });
  await tick();
  const event = sent.at(-1).message;
  assert.deepEqual([event.type, event.data], ['event', { ok: true }]);
  receive({ type: 'result', call: event.call, result: 'done' });
  assert.equal(await next, 'done');
});

test('ready fails when the frame does not say hello within 10 seconds of loading', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const errors = [];
  const { win, iframe, handle, sent, receive } = embed(t);
  handle.on('error', error => errors.push(error.message));
  iframe.dispatchEvent(new win.Event('load'));
  t.mock.timers.tick(9_999);
  assert.equal(await settled(handle.ready), 'pending');
  t.mock.timers.tick(1);
  assert.match((await settled(handle.ready)).error?.message ?? '', /Component frame did not start/);
  assert.deepEqual(errors, ['Component frame did not start']);
  // A frame that starts late still works
  receive({ type: 'hello' });
  await flush();
  assert.equal(sent.at(-1).message.type, 'init');
});

test('a frame that says hello in time is not failed by the start timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const errors = [];
  const { win, iframe, handle, receive } = embed(t);
  handle.on('error', error => errors.push(error.message));
  iframe.dispatchEvent(new win.Event('load'));
  receive({ type: 'hello' });
  await flush();
  t.mock.timers.tick(10_000);
  receive({ type: 'ready' });
  assert.deepEqual(await settled(handle.ready), { value: undefined });
  assert.deepEqual(errors, []);
});

test('a frame that says hello again leaves overlay, rejects pending events and gets init again', async (t) => {
  const { win, iframe, handle, sent, receive } = embed(t);
  receive({ type: 'hello' });
  await tick();
  receive({ type: 'ready' });
  await handle.ready;
  win.document.documentElement.style.overflow = 'auto';
  receive({ type: 'overlay', on: true });
  await tick();
  assert.deepEqual([iframe.style.position, win.document.documentElement.style.overflow], ['fixed', 'hidden']);
  const pending = handle.emit('submit');
  await tick();
  handle.update({ value: 'blue' });
  receive({ type: 'hello' });
  assert.equal((await settled(pending)).error?.message, 'Component reloaded');
  await tick();
  assert.deepEqual([iframe.style.position, win.document.documentElement.style.overflow], ['static', 'auto']);
  const inits = sent.filter(({ message }) => message.type === 'init');
  assert.equal(inits.length, 2);
  assert.equal(inits[1].message.props.value, 'blue');
});

test('a frame error rejects ready and notifies listeners', async (t) => {
  const errors = [];
  const { handle, receive } = embed(t);
  handle.on('error', error => errors.push(error.message));
  receive({ type: 'error', message: 'Bundle failed' });
  await assert.rejects(handle.ready, /Bundle failed/);
  assert.deepEqual(errors, ['Bundle failed']);
});

test('unmount rejects pending events, stops listening and removes the frame', async (t) => {
  const changes = [];
  const { win, handle, sent, receive } = embed(t, { getToken: async () => ({ token: 't', expires: Date.now() / 1000 + 60.1 }) });
  handle.on('change', value => changes.push(value));
  receive({ type: 'hello' });
  await tick();
  receive({ type: 'ready' });
  const pending = handle.emit('submit');
  await tick();
  handle.unmount();
  await assert.rejects(pending, /Component unmounted/);
  assertSame(win.document.querySelector('iframe'), null);
  const count = sent.length;
  receive({ type: 'change', value: 'late' });
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.deepEqual(changes, []);
  assert.equal(sent.length, count);
});

test('createComponents loads an app once with the public key and mounts components by name', async (t) => {
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push([url, init.headers.Authorization]);
    return Response.json({ settings: { theme: 'dark' }, components: [{ name: 'Picker', src: SRC }, { name: 'Badge', src: `${FRAME}/.swell/components/Badge?v=def` }] });
  };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slots = [0, 1].map(() => win.document.body.appendChild(win.document.createElement('div')));
  const tokens = [];
  const components = createComponents({ storeId: 'store', publicKey: 'pk_test', getToken: async app => { tokens.push(app); return { token: 't', expires: Date.now() / 1000 + 600 }; } });
  const picker = components.mount(slots[0], { app: 'my_app', component: 'Picker', value: '#fff' });
  const badge = components.mount(slots[1], { app: 'my_app', component: 'Badge' });
  t.after(() => { picker.unmount(); badge.unmount(); });
  await flush();
  assert.deepEqual(requests, [['https://store.swell.store/api/apps/my_app/components', `Basic ${Buffer.from('pk_test').toString('base64')}`]]);
  const frames = [...win.document.querySelectorAll('iframe')];
  assert.deepEqual(frames.map(iframe => new URL(iframe.src).pathname), ['/.swell/components/Picker', '/.swell/components/Badge']);
  assert.deepEqual(frames.map(iframe => iframe.title), ['Picker', 'Badge']);
  await tick();
  assert.deepEqual(tokens, ['my_app', 'my_app']);
});

function paymentMetadata() {
  return { settings: { card: { key_id: 'rzp_test' } }, components: [{ name: 'Razorpay', src: `${FRAME}/.swell/components/Razorpay?v=1`, extension: { id: 'card', type: 'payment' }, gateway: 'app_a1_card' }] };
}

test('a payment component mounted by name gets the intent actions with the cart and its account', async (t) => {
  const vault = [];
  globalThis.fetch = async (url) => {
    if (String(url).includes('/intent')) { vault.push(new URL(url)); return Response.json({ $status: 200, $data: { id: 'order_1' } }); }
    return Response.json(paymentMetadata());
  };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk', vaultUrl: 'https://vault.test' })
    .mount(slot, { app: 'razorpay', component: 'Razorpay', context: { cart: { id: 'cart_1', account_id: 'acc_1' } } });
  t.after(() => handle.unmount());
  await flush();
  const { sent, receive } = attachFrame(win);
  receive({ type: 'hello' });
  await tick();
  assert.deepEqual(sent[0].message.actions.sort(), ['createIntent', 'getIntent']);
  handle.update({ context: { cart: { id: 'cart_2', account_id: 'acc_2' } } });
  receive({ type: 'call', call: 1, name: 'createIntent', data: { amount: 5 } });
  await flush();
  assert.equal(vault[0].searchParams.get('$data[gateway]'), 'app_a1_card');
  assert.equal(vault[0].searchParams.get('$data[account_id]'), 'acc_2');
  assert.equal(vault[0].searchParams.get('$data[cart_id]'), 'cart_2');
  assert.deepEqual(sent.at(-1).message.result, { id: 'order_1' });
});

test('components without a payment extension get only the host actions', async (t) => {
  globalThis.fetch = async () => Response.json({ settings: {}, components: [{ name: 'Picker', src: SRC }] });
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { app: 'a', component: 'Picker', actions: { ping: () => 'pong' } });
  t.after(() => handle.unmount());
  await flush();
  const { sent, receive } = attachFrame(win);
  receive({ type: 'hello' });
  await tick();
  assert.deepEqual(sent[0].message.actions, ['ping']);
});

test('built-in payment actions win over host actions of the same name', async (t) => {
  globalThis.fetch = async (url) => String(url).includes('/intent')
    ? Response.json({ $status: 200, $data: { from: 'vault' } })
    : Response.json(paymentMetadata());
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' })
    .mount(slot, { app: 'razorpay', component: 'Razorpay', context: { cart: {} }, actions: { createIntent: () => ({ from: 'host' }) } });
  t.after(() => handle.unmount());
  await flush();
  const { sent, receive } = attachFrame(win);
  receive({ type: 'hello' });
  await tick();
  receive({ type: 'call', call: 1, name: 'createIntent', data: {} });
  await flush();
  assert.deepEqual(sent.at(-1).message.result, { from: 'vault' });
});

// The checkout's cart actions reach a component as its own item and code controls do
for (const [how, options, metadata] of [
  ['by name', { app: 'a', component: 'Picker' }, () => ({ settings: {}, components: [{ name: 'Picker', src: SRC }] })],
  ['by place', { target: 'checkout.summary.totals.before' }, () => ({ components: [{ name: 'Picker', src: SRC, app: 'a1', targets: [], settings: {} }] })],
]) {
  test(`a component mounted ${how} reaches the host's cart actions, and the host hears of its fetches`, async (t) => {
    globalThis.fetch = async () => Response.json(metadata());
    t.after(() => { globalThis.fetch = nativeFetch; });
    const win = hostWindow(t);
    const slot = win.document.body.appendChild(win.document.createElement('div'));
    const added = [];
    const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, {
      ...options, actions: { 'cart.addItem': ([item]) => { added.push(item); return { grand_total: 5 }; } },
    });
    t.after(() => handle.unmount());
    let fetched = 0;
    handle.on('fetched', () => { fetched += 1; });
    await flush();
    const { sent, receive } = attachFrame(win);
    receive({ type: 'hello' });
    await tick();
    assert.deepEqual(sent[0].message.actions, ['cart.addItem']);
    receive({ type: 'call', call: 1, name: 'cart.addItem', data: [{ product_id: 'p1' }] });
    receive({ type: 'fetched' });
    await flush();
    assert.deepEqual(added, [{ product_id: 'p1' }]);
    assert.deepEqual(sent.at(-1).message.result, { grand_total: 5 });
    assert.equal(fetched, 1);
  });
}

test('mount reports missing containers and components, and retries failed app loads', async (t) => {
  let status = 503;
  const urls = [];
  globalThis.fetch = async url => {
    urls.push(url);
    return status === 200 ? Response.json({ components: [{ name: 'Picker', src: SRC }] }) : new Response('', { status });
  };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const components = createComponents({ storeId: 'store', publicKey: 'pk', url: 'https://shop.test/' });
  assert.throws(() => components.mount('#missing', { app: 'my_app', component: 'Picker' }), /Component container "#missing" not found/);
  await assert.rejects(components.mount(slot, { app: 'my_app', component: 'Picker' }).ready, /Cannot load components of app "my_app" \(503\)/);
  status = 200;
  await assert.rejects(components.mount(slot, { app: 'my_app', component: 'Nope' }).ready, /Component "Nope" not found in app "my_app"/);
  const handle = components.mount(slot, { app: 'my_app', component: 'Picker' });
  t.after(() => handle.unmount());
  await flush();
  assert.equal(urls[0], 'https://shop.test/api/apps/my_app/components');
  assert.equal(urls.length, 2);
  assertNotSame(win.document.querySelector('iframe'), null, 'the component frame is mounted');
});

function gatedApp(t) {
  let release;
  globalThis.fetch = () => new Promise(resolve => {
    release = () => resolve(Response.json({ settings: { theme: 'dark' }, components: [{ name: 'Picker', src: SRC }] }));
  });
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { app: 'my_app', component: 'Picker', value: 'red', context: { id: 'r1' } });
  t.after(() => handle.unmount());
  return { win, handle, release: () => release() };
}

test('mount returns the handle at once and keeps updates and listeners made while the app loads', async (t) => {
  const { win, handle, release } = gatedApp(t);
  assert.equal(typeof handle.then, 'undefined');
  const changes = [];
  handle.on('change', value => changes.push(value));
  handle.update({ value: 'blue', readonly: true });
  await flush();
  assertSame(win.document.querySelector('iframe'), null);
  release();
  await flush();
  const { sent, receive } = attachFrame(win);
  receive({ type: 'hello' });
  await tick();
  assert.deepEqual(sent[0].message.props, { value: 'blue', context: { id: 'r1' }, params: {}, settings: { theme: 'dark' }, locale: 'en', readonly: true, theme: 'light' });
  receive({ type: 'change', value: 'green' });
  receive({ type: 'ready' });
  await handle.ready;
  assert.deepEqual(changes, ['green']);
  const result = handle.emit('ping', 21);
  await tick();
  receive({ type: 'result', call: sent.at(-1).message.call, result: 42 });
  assert.equal(await result, 42);
});

test('unmount before the app loads creates no frame and rejects ready and pending events', async (t) => {
  const { win, handle, release } = gatedApp(t);
  const pending = handle.emit('submit');
  pending.catch(() => {});
  handle.unmount();
  release();
  await flush();
  assertSame(win.document.querySelector('iframe'), null);
  assert.equal((await settled(handle.ready)).error?.message, 'Component unmounted');
  assert.equal((await settled(pending)).error?.message, 'Component unmounted');
});

test('a failed app load or an unknown component fires error and rejects ready', async (t) => {
  let status = 503;
  globalThis.fetch = async () => (status === 200 ? Response.json({ components: [] }) : new Response('', { status }));
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const components = createComponents({ storeId: 'store', publicKey: 'pk' });
  for (const [code, message] of [[503, 'Cannot load components of app "my_app" (503)'], [200, 'Component "Picker" not found in app "my_app"']]) {
    status = code;
    const errors = [];
    const handle = components.mount(slot, { app: 'my_app', component: 'Picker' });
    handle.on('error', error => errors.push(error.message));
    await flush();
    assert.equal((await settled(handle.ready)).error?.message, message);
    assert.deepEqual(errors, [message]);
  }
  assertSame(win.document.querySelector('iframe'), null);
});

test('handles ignore listeners for unknown events', (t) => {
  const { handle } = gatedApp(t);
  const off = handle.on('focus', () => {});
  assert.equal(typeof off, 'function');
  off();
  const { handle: embedded } = embed(t);
  embedded.on('focus', () => {})();
});

test('createComponents requires a store and a public key', () => {
  assert.throws(() => createComponents({ storeId: 'store' }), /requires storeId and publicKey/);
  assert.throws(() => createComponents({ publicKey: 'pk' }), /requires storeId and publicKey/);
});

// The frame has said hello unless `started` is false: the iframe is a Tab stop only while the frame runs
function tabFixture(t, options, { started = true } = {}) {
  const fixture = embed(t, options);
  if (started) fixture.receive({ type: 'hello' });
  return fixture;
}

test('the iframe is a Tab stop from the first hello until the frame reports an error', async (t) => {
  const { iframe, receive } = tabFixture(t, {}, { started: false });
  assert.equal(iframe.getAttribute('tabindex'), '-1', 'before hello');
  receive({ type: 'hello' });
  assert.equal(iframe.hasAttribute('tabindex'), false, 'after hello');
  await tick();
  receive({ type: 'error', message: 'Bundle failed' });
  assert.equal(iframe.getAttribute('tabindex'), '-1', 'after an error');
  receive({ type: 'hello' });
  await tick();
  assert.equal(iframe.getAttribute('tabindex'), '-1', 'an error is final');
});

test('an error after the component rendered keeps the iframe in the Tab order', async (t) => {
  const { iframe, receive } = tabFixture(t);
  await tick();
  receive({ type: 'ready' });
  receive({ type: 'error', message: 'update failed' });
  assert.equal(iframe.hasAttribute('tabindex'), false);
});

test('a frame that does not start in time leaves the Tab order until it says hello', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { win, iframe, handle, receive } = tabFixture(t, {}, { started: false });
  handle.on('error', () => {});
  iframe.dispatchEvent(new win.Event('load'));
  t.mock.timers.tick(10_000);
  assert.equal(iframe.getAttribute('tabindex'), '-1', 'after the start timeout');
  receive({ type: 'hello' });
  assert.equal(iframe.hasAttribute('tabindex'), false, 'a late hello');
});

test('props that cannot be cloned take the iframe out of the Tab order', async (t) => {
  const { iframe, handle } = tabFixture(t, { value: { format() {} } });
  handle.on('error', () => {});
  await flush();
  assert.equal(iframe.getAttribute('tabindex'), '-1');
});

test('focus() focuses the iframe and asks the frame to focus its first control', async (t) => {
  const { iframe, handle, sent } = tabFixture(t);
  await tick();
  let focused = 0;
  iframe.focus = () => { focused++; };
  handle.focus();
  assert.equal(focused, 1);
  assert.deepEqual(sent.filter(({ message }) => message.type === 'focus').map(({ message }) => ({ type: message.type, edge: message.edge })), [{ type: 'focus', edge: undefined }]);
  handle.unmount();
  handle.focus();
  assert.equal(focused, 1, 'an unmounted handle does nothing');
});

test('overlay moves focus into the frame unless focus is already there', async (t) => {
  const { win, iframe, sent, receive } = tabFixture(t);
  await tick();
  let focused = 0;
  iframe.focus = () => { focused++; };
  const input = win.document.createElement('input');
  win.document.body.appendChild(input);
  input.focus();
  receive({ type: 'overlay', on: true });
  assert.equal(focused, 1, 'focus left the host page for the modal');
  assert.equal(sent.filter(({ message }) => message.type === 'focus').length, 1);
  receive({ type: 'overlay', on: false });
  Object.defineProperty(win.document, 'activeElement', { configurable: true, get: () => iframe });
  receive({ type: 'overlay', on: true });
  assert.equal(focused, 1, 'focus already in the frame stays where the component put it');
});

test('a client handle focuses its component once the frame is embedded', async (t) => {
  const { handle, release, win } = gatedApp(t);
  handle.focus();
  release();
  await flush();
  const iframe = win.document.querySelector('iframe');
  let focused = 0;
  iframe.focus = () => { focused++; };
  handle.focus();
  assert.equal(focused, 1);
});

const HOST_PROPS = { value: 'red', context: { id: 'r1' }, params: { max: 3 }, settings: { theme: 'dark' }, locale: 'en', readonly: false };

// bundleUrl: null starts the frame without one, as the platform shell does; fetch stands in for the frame's own.
// modules: other URLs the frame imports, each a function of the frame window that returns the module or throws.
function startFrame(t, { module, search, gate, bundleUrl = 'https://cdn.test/picker.js', fetch, modules = {} } = {}) {
  const win = new Window({ url: `${FRAME}/.swell/components/Picker?${search ?? `v=abc&parent=${encodeURIComponent(HOST)}&channel=c1`}` });
  t.after(() => win.happyDOM.close());
  const posted = [];
  const parent = { postMessage(data, origin) { posted.push({ message: unwrap(data, 'c1'), origin }); } };
  const calls = [];
  const component = module ?? {
    mount(root, props) { calls.push(['mount', props]); root.textContent = String(props.value); },
    update(root, props) { calls.push(['update', props]); root.textContent = String(props.value); },
    unmount() { calls.push(['unmount']); },
  };
  const imported = [];
  if (fetch) win.fetch = fetch;
  // happy-dom's resize observers never run. The frame watches its own size with one: `resize` runs it, as a
  // browser does once the new size is laid out
  const sizeObservers = [];
  win.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(element) { if (element.localName === 'swell-frame-size') sizeObservers.push(this); }
    disconnect() {}
  };
  const resize = (width, height) => {
    win.happyDOM.setViewport({ width, height });
    for (const observer of sizeObservers) observer.callback([]);
  };
  startComponentFrame({
    ...(bundleUrl === null ? {} : { bundleUrl }), window: win, parent,
    importModule: async (url) => {
      imported.push(url);
      if (Object.hasOwn(modules, url)) return modules[url](win);
      await gate;
      if (component instanceof Error) throw component;
      return component;
    },
  });
  const send = (message, { origin = HOST, source = parent, channel = 'c1' } = {}) =>
    win.dispatchEvent(new win.MessageEvent('message', { data: wrap(channel, message), origin, source }));
  const types = () => posted.map(({ message }) => message.type);
  return { win, posted, calls, imported, send, types, resize, root: () => win.document.getElementById('root') };
}

test('a frame without a bundle URL asks the platform for it next to its page', async (t) => {
  const requests = [];
  const { send, imported, types } = startFrame(t, {
    bundleUrl: null,
    fetch: async (url) => { requests.push(String(url)); return Response.json({ bundleUrl: 'https://cdn.test/from-platform.js' }); },
  });
  // Asked at start, while the host handshake runs
  assert.deepEqual(requests, [`${FRAME}/.swell/components/Picker.json`]);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await flush();
  assert.deepEqual(imported, ['https://cdn.test/from-platform.js']);
  assert.ok(types().includes('ready'));
});

test('a frame reports a component the platform does not know, or metadata without a bundle URL', async (t) => {
  for (const [response, error] of [
    [new Response('{"error":"Component not found"}', { status: 404 }), 'Component not found'],
    [new Response('nope', { status: 502 }), 'Component metadata failed (502)'],
    [Response.json({}), 'Component metadata has no bundle URL'],
  ]) {
    const { send, posted, imported } = startFrame(t, { bundleUrl: null, fetch: async () => response });
    send({ type: 'init', props: HOST_PROPS, token: null });
    await flush();
    assert.deepEqual(imported, []);
    assert.deepEqual(posted.filter(({ message }) => message.type === 'error').map(({ message }) => message.message), [error]);
  }
});

test('frame refuses to run outside a Swell host', (t) => {
  const plain = new Window({ url: `${FRAME}/.swell/components/Picker` });
  t.after(() => plain.happyDOM.close());
  assert.throws(() => startComponentFrame({ bundleUrl: 'x', window: plain, parent: { postMessage() {} } }), /must be embedded/);
  const top = new Window({ url: `${FRAME}/.swell/components/Picker?parent=${encodeURIComponent(HOST)}&channel=c1` });
  t.after(() => top.happyDOM.close());
  assert.throws(() => startComponentFrame({ bundleUrl: 'x', window: top }), /must be embedded/);
});

test('frame says hello, mounts the bundle with host props and reports ready', async (t) => {
  const { posted, calls, imported, send, types, root } = startFrame(t);
  assert.deepEqual([posted[0].message.type, posted[0].message.themes, posted[0].message.staged, posted[0].origin], ['hello', true, true, HOST]);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  assert.deepEqual(imported, ['https://cdn.test/picker.js']);
  const [[name, props]] = calls;
  assert.equal(name, 'mount');
  assert.deepEqual([props.value, props.context, props.params, props.settings, props.locale, props.readonly], ['red', { id: 'r1', domain: 'store.swell.test' }, { max: 3 }, { theme: 'dark' }, 'en', false]);
  assert.equal(root().textContent, 'red');
  // happy-dom may or may not fire ResizeObserver on observe(), so check the set, not the order.
  assert.equal(types()[0], 'hello');
  assert.equal(types().filter(type => type === 'ready').length, 1);
  assert.equal(types().filter(type => type === 'resize').length, 1);
});

test('a component that fills in while its frame is out of sight reports its height from its DOM', async (t) => {
  // The harness never runs the frame's ResizeObserver, as a browser does not in a hidden or offscreen frame
  const { send, posted, root } = startFrame(t, { module: { mount() {}, update() {}, unmount() {} } });
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  const heights = () => posted.filter(({ message }) => message.type === 'resize').map(({ message }) => [message.height, message.empty]);
  assert.deepEqual(heights(), [[1, true]]);
  root().getBoundingClientRect = () => ({ height: 48 });
  root().append(root().ownerDocument.createElement('div'));
  await tick();
  assert.deepEqual(heights(), [[1, true], [48, false]]);
});

test('frame shows the host theme on its root, light from a host that sends none, and follows it', async (t) => {
  const { win, calls, send } = startFrame(t);
  const rootStyle = () => [win.document.documentElement.dataset.theme, win.document.documentElement.style.colorScheme];
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  assert.equal(calls[0][1].theme, 'light');
  assert.deepEqual(rootStyle(), ['light', 'light']);

  send({ type: 'update', props: { theme: 'dark' } });
  await tick();
  assert.equal(calls.at(-1)[1].theme, 'dark');
  assert.deepEqual(rootStyle(), ['dark', 'dark']);
});

test("frame puts the host's text on its body in a cascade layer, follows it, and leaves out what isn't a plain value", async (t) => {
  // happy-dom ignores cascade layers: the browser check proves the cascade, this one the rule the frame writes
  const { win, send } = startFrame(t);
  const rule = () => win.document.head.firstElementChild.textContent;
  send({ type: 'init', props: HOST_PROPS, token: null, text: { 'font-family': 'Georgia, serif', color: 'rgb(10, 20, 30)', 'not-a-property': 'x' } });
  await tick();
  assert.equal(rule(), '@layer swell-host{body{font-family:Georgia, serif;color:rgb(10, 20, 30)}}');

  send({ type: 'text', text: { color: 'red}body{display:none', 'font-size': '13px' } });
  await tick();
  assert.equal(rule(), '@layer swell-host{body{font-size:13px}}');
});

test('frame takes the theme from its URL before the host starts it, and keeps it there for a reload', async (t) => {
  const { win, send } = startFrame(t, { search: `v=abc&parent=${encodeURIComponent(HOST)}&channel=c1&theme=dark` });
  const root = win.document.documentElement;
  assert.deepEqual([root.dataset.theme, root.style.colorScheme], ['dark', 'dark']);

  send({ type: 'init', props: { ...HOST_PROPS, theme: 'dark' }, token: null });
  await tick();
  send({ type: 'update', props: { theme: 'light' } });
  await tick();
  assert.deepEqual([root.dataset.theme, root.style.colorScheme], ['light', 'light']);
  const url = new URL(win.location.href);
  assert.equal(url.searchParams.get('theme'), 'light');
  assert.equal(url.searchParams.get('channel'), 'c1');
});

test('host puts its theme in the frame URL, and takes only dark or light', async (t) => {
  const { iframe, handle, sent, receive } = embed(t, { theme: 'midnight' });
  assert.equal(new URL(iframe.src).searchParams.get('theme'), 'light');
  receive({ type: 'hello', themes: true });
  await tick();
  assert.equal(iframe.style.colorScheme, 'light');
  assert.equal(sent[0].message.props.theme, 'light');

  handle.update({ theme: 'DARK' });
  assert.equal(iframe.style.colorScheme, 'light');
  assert.deepEqual(sent.at(-1).message.props, { theme: 'light' });
  handle.update({ theme: 'dark' });
  assert.equal(iframe.style.colorScheme, 'dark');
});

test('host sends its theme and gives the frame element the same color scheme', async (t) => {
  const { iframe, handle, sent, receive } = embed(t, { theme: 'dark' });
  // A frame whose scheme differs from its element's paints an opaque background
  assert.equal(iframe.style.colorScheme, 'normal');
  receive({ type: 'hello', themes: true });
  await tick();
  assert.equal(iframe.style.colorScheme, 'dark');
  assert.equal(sent[0].message.props.theme, 'dark');

  handle.update({ theme: 'light' });
  assert.equal(iframe.style.colorScheme, 'light');
  assert.equal(sent.at(-1).message.type, 'update');
  assert.deepEqual(sent.at(-1).message.props, { theme: 'light' });
});

test('host sends the placement config on init and on update, and none when it has none', async (t) => {
  const { handle, sent, receive } = embed(t, { config: { settings: { text: 'Free shipping' } } });
  receive({ type: 'hello' });
  await tick();
  assert.deepEqual(sent[0].message.props.config, { settings: { text: 'Free shipping' } });

  handle.update({ config: { settings: { text: 'Free returns' } } });
  assert.equal(sent.at(-1).message.type, 'update');
  assert.deepEqual(sent.at(-1).message.props, { config: { settings: { text: 'Free returns' } } });

  const plain = embed(t);
  plain.receive({ type: 'hello' });
  await tick();
  assert.equal('config' in plain.sent[0].message.props, false);
});

test('frame gives the component the placement config, empty settings from a host that sends none, and re-renders on update', async (t) => {
  const { calls, send } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  assert.deepEqual(calls[0][1].config, { settings: {} });

  send({ type: 'update', props: { config: { settings: { text: 'Free shipping' } } } });
  await tick();
  assert.deepEqual(calls.map(([name]) => name), ['mount', 'update']);
  assert.deepEqual(calls.at(-1)[1].config, { settings: { text: 'Free shipping' } });
  assert.equal(calls.at(-1)[1].value, 'red');

  const configured = startFrame(t);
  configured.send({ type: 'init', props: { ...HOST_PROPS, config: { settings: { icon: true } } }, token: null });
  await tick();
  assert.deepEqual(configured.calls[0][1].config, { settings: { icon: true } });
});

test('a component mounted by name gets the config updates made while its app loads', async (t) => {
  const { win, handle, release } = gatedApp(t);
  handle.update({ config: { settings: { text: 'Free returns' } } });
  release();
  await flush();
  const { sent, receive } = attachFrame(win);
  receive({ type: 'hello' });
  await tick();
  assert.deepEqual(sent[0].message.props.config, { settings: { text: 'Free returns' } });
});

test("host keeps the frame element's color scheme for a frame runtime that applies no theme", async (t) => {
  const { iframe, handle, sent, receive } = embed(t, { theme: 'dark' });
  receive({ type: 'hello' });
  await tick();
  assert.equal(iframe.style.colorScheme, 'normal');
  assert.equal(sent[0].message.props.theme, 'dark');

  handle.update({ theme: 'light' });
  assert.equal(iframe.style.colorScheme, 'normal');
});

test('host sends the text around its component in init, and again after an update that changes it', async (t) => {
  const { win, placeholder, handle, sent, receive } = embed(t);
  Object.assign(win.document.body.style, { fontFamily: 'Georgia, serif', fontSize: '13px', lineHeight: '1.5', color: 'rgb(10, 20, 30)' });
  receive({ type: 'hello', themes: true });
  await tick();
  const { text } = sent[0].message;
  assert.equal(text['font-family'], 'Georgia, serif');
  assert.equal(text['line-height'], '1.5');
  assert.equal(text['font-size'], '13px');
  assert.equal(text.color, 'rgb(10, 20, 30)');

  handle.update({ value: 'blue' });
  assert.deepEqual(sent.map(({ message }) => message.type), ['init', 'update']);
  placeholder.style.color = 'rgb(200, 200, 200)';
  handle.update({ theme: 'dark' });
  assert.deepEqual(sent.slice(-2).map(({ message }) => message.type), ['update', 'text']);
  assert.equal(sent.at(-1).message.text.color, 'rgb(200, 200, 200)');
});

test('host sends its UI kit config in init and forwards ui updates', async (t) => {
  const { handle, sent, receive } = embed(t, { ui: { config: { accent: 'red' } } });
  receive({ type: 'hello', themes: true });
  await tick();
  assert.deepEqual(sent[0].message.props.ui, { config: { accent: 'red' } });

  handle.update({ ui: { config: { accent: 'blue' } } });
  assert.equal(sent.at(-1).message.type, 'update');
  assert.deepEqual(sent.at(-1).message.props, { ui: { config: { accent: 'blue' } } });
});

test('a host without a UI kit config sends no ui field', async (t) => {
  const { handle, sent, receive } = embed(t);
  receive({ type: 'hello', themes: true });
  await tick();
  assert.equal('ui' in sent[0].message.props, false);
  handle.update({ value: 'blue' });
  assert.equal('ui' in sent.at(-1).message.props, false);
});

const KIT_URL = 'https://ui.test/v1/index.js';
const platform = answer => async () => Response.json({ bundleUrl: 'https://cdn.test/picker.js', ...answer });
// A stand-in for the kit module: importing it defines SwellUI on the frame window, logging into `log`
const fakeKit = log => (win) => {
  let config = {};
  win.SwellUI = { version: 'test', configure(next) { config = next; log.push(['configure', next]); }, getConfig: () => config };
  return {};
};

test('a frame whose component uses the UI kit imports it at start and configures it before the first render', async (t) => {
  const log = [];
  const module = {
    mount(root, props) { log.push(['mount', props.ui]); },
    update(root, props) { log.push(['update', props.ui]); },
    unmount() {},
  };
  const { send, imported, types } = startFrame(t, { bundleUrl: null, module, fetch: platform({ ui: { url: KIT_URL } }), modules: { [KIT_URL]: fakeKit(log) } });
  await flush();
  // Requested before the host's init
  assert.deepEqual(imported, [KIT_URL]);
  send({ type: 'init', props: { ...HOST_PROPS, ui: { config: { accent: 'red' } } }, token: null });
  await flush();
  assert.deepEqual(log, [['configure', { accent: 'red' }], ['mount', { config: { accent: 'red' } }]]);
  assert.equal(types().filter(type => type === 'ready').length, 1);

  send({ type: 'update', props: { ui: { config: { accent: 'blue' } } } });
  await flush();
  assert.deepEqual(log.slice(2), [['configure', { accent: 'blue' }], ['update', { config: { accent: 'blue' } }]]);
  assert.ok(!types().includes('error'));
});

test('a frame leaves the UI kit on its defaults when the host sends no config', async (t) => {
  const log = [];
  const { send, win, types } = startFrame(t, { bundleUrl: null, fetch: platform({ ui: { url: KIT_URL } }), modules: { [KIT_URL]: fakeKit(log) } });
  send({ type: 'init', props: HOST_PROPS, token: null });
  await flush();
  assert.equal(typeof win.SwellUI.configure, 'function');
  assert.deepEqual(log, []);
  assert.ok(types().includes('ready'));
});

test('a frame whose component does not use the UI kit never imports it', async (t) => {
  const { send, imported, win, types } = startFrame(t, { bundleUrl: null, fetch: platform({}) });
  send({ type: 'init', props: { ...HOST_PROPS, ui: { config: { accent: 'red' } } }, token: null });
  await flush();
  assert.deepEqual(imported, ['https://cdn.test/picker.js']);
  assert.equal(win.SwellUI, undefined);
  assert.ok(types().includes('ready'));
});

test('a UI kit that fails to load still mounts the component, then reports the error', async (t) => {
  for (const [kit, message] of [
    [() => { throw new Error('404 kit'); }, 'Swell UI failed to load: 404 kit'],
    [() => ({}), 'Swell UI failed to load: the module defines no SwellUI'],
  ]) {
    const { send, calls, posted, types } = startFrame(t, { bundleUrl: null, fetch: platform({ ui: { url: KIT_URL } }), modules: { [KIT_URL]: kit } });
    send({ type: 'init', props: { ...HOST_PROPS, ui: { config: { accent: 'red' } } }, token: null });
    await flush();
    assert.equal(calls[0][0], 'mount');
    // After ready, so the host keeps the component usable
    assert.deepEqual(types().filter(type => type === 'ready' || type === 'error'), ['ready', 'error']);
    assert.equal(posted.find(({ message: item }) => item.type === 'error').message.message, message);
  }
});

test('component props send values and validity to the host', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  const props = calls[0][1];
  props.setValue('blue');
  props.setValidity('Required');
  props.setValidity(undefined);
  assert.deepEqual(posted.slice(-3).map(({ message }) => [message.type, message.type === 'change' ? message.value : message.error]),
    [['change', 'blue'], ['validity', 'Required'], ['validity', null]]);
});

test('setValue re-renders the component with its own value before the host answers', async (t) => {
  const { calls, send, posted, root } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  calls[0][1].setValue('blue');
  await tick();
  const [name, props] = calls.at(-1);
  assert.deepEqual([name, props.value, props.context], ['update', 'blue', { id: 'r1', domain: 'store.swell.test' }]);
  assert.equal(root().textContent, 'blue');
  assert.deepEqual(posted.filter(({ message }) => message.type === 'change').map(({ message }) => message.value), ['blue']);
  // A value the host sends later, for example after rejecting this one, wins
  send({ type: 'update', props: { value: 'red' } });
  await tick();
  assert.equal(root().textContent, 'red');
});

test('setValue still sends the value when the re-render throws, and reports the error', async (t) => {
  const module = {
    mount() {},
    update() { throw new Error('render failed'); },
    unmount() {},
  };
  const { calls, send, posted } = startFrame(t, { module: { ...module, mount: (root, props) => { calls.push(['mount', props]); } } });
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  assert.doesNotThrow(() => calls[0][1].setValue('blue'));
  await tick();
  const sent = posted.map(({ message }) => message).filter(({ type }) => type === 'change' || type === 'error');
  assert.deepEqual(sent.map(({ type, value, message }) => [type, value ?? message]), [['change', 'blue'], ['error', 'render failed']]);
});

test('updates re-render with merged props and a repeated init does not mount twice', async (t) => {
  const { calls, send, root } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  send({ type: 'update', props: { value: 'green', readonly: true } });
  await tick();
  assert.deepEqual([calls[1][0], calls[1][1].value, calls[1][1].readonly, calls[1][1].context], ['update', 'green', true, { id: 'r1', domain: 'store.swell.test' }]);
  assert.equal(root().textContent, 'green');
  send({ type: 'init', props: { ...HOST_PROPS, value: 'again' }, token: null });
  await tick();
  assert.deepEqual(calls.map(([name]) => name), ['mount', 'update', 'update']);
});

test("the component's context carries the host page's hostname, without its port, on every render", async (t) => {
  const origin = 'https://shop.example.com:8443';
  const { calls, send } = startFrame(t, { search: `v=abc&parent=${encodeURIComponent(origin)}&channel=c1` });
  send({ type: 'init', props: HOST_PROPS, token: null }, { origin });
  await tick();
  assert.deepEqual(calls[0][1].context, { id: 'r1', domain: 'shop.example.com' });
  send({ type: 'update', props: { context: { id: 'r2', domain: 'other.test' } } }, { origin });
  await tick();
  assert.deepEqual(calls.at(-1)[1].context, { id: 'r2', domain: 'shop.example.com' });
});

test('host events run every handler in order and answer with the last result or the first error', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  const props = calls[0][1];
  const ran = [];
  props.on('submit', async (data) => {
    await tick();
    ran.push('slow');
    return { ok: data.n * 2 };
  });
  props.on('submit', () => { ran.push('after slow'); });
  props.on('fail', () => { ran.push('validate'); throw new Error('Declined'); });
  props.on('fail', () => { ran.push('pay'); return 'paid'; });
  send({ type: 'event', call: 1, name: 'submit', data: { n: 2 } });
  send({ type: 'event', call: 2, name: 'fail', data: null });
  send({ type: 'event', call: 3, name: 'unknown', data: null });
  await tick();
  await tick();
  assert.deepEqual(ran, ['validate', 'slow', 'after slow']);
  const results = posted.filter(({ message }) => message.type === 'result').map(({ message }) => [message.call, message.result, message.error]);
  assert.deepEqual(results.sort(([a], [b]) => a - b), [[1, { ok: 4 }, undefined], [2, undefined, 'Declined'], [3, undefined, undefined]]);
});

test('a handler removed while an event runs does not run for it', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  const props = calls[0][1];
  const ran = [];
  let removeSecond;
  props.on('submit', async () => {
    // A re-render while the event runs replaces the effect's handler
    removeSecond();
    props.on('submit', () => { ran.push('next render'); });
    await tick();
    ran.push('first');
  });
  removeSecond = props.on('submit', () => { ran.push('removed'); return 'removed'; });
  send({ type: 'event', call: 1, name: 'submit', data: null });
  await tick();
  await tick();
  assert.deepEqual(ran, ['first']);
  assert.deepEqual(posted.filter(({ message }) => message.type === 'result').map(({ message }) => message.result), [undefined]);
});

test('a removed handler no longer answers host events', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  const props = calls[0][1];
  const removeFirstRender = props.on('submit', () => 'first render');
  removeFirstRender();
  props.on('submit', () => 'second render');
  send({ type: 'event', call: 1, name: 'submit', data: null });
  await tick();
  assert.deepEqual(posted.filter(({ message }) => message.type === 'result').map(({ message }) => message.result), ['second render']);
});

test('call sends a host action and resolves with the reply', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: ['createIntent'] });
  await tick();
  const props = calls[0][1];
  const pending = props.call('createIntent', { amount: 100 });
  await tick();
  const call = posted.map(({ message }) => message).find(message => message.type === 'call');
  assert.deepEqual([call.name, call.data], ['createIntent', { amount: 100 }]);
  send({ type: 'reply', call: call.call, result: { id: 'order_1' } });
  assert.deepEqual(await pending, { id: 'order_1' });
});

test('call rejects with the host error', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: ['getIntent'] });
  await tick();
  const pending = calls[0][1].call('getIntent');
  await tick();
  const call = posted.map(({ message }) => message).find(message => message.type === 'call');
  send({ type: 'reply', call: call.call, error: 'Invalid signature' });
  await assert.rejects(pending, /Invalid signature/);
});

test('call rejects an action the host does not offer without a round trip', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  await assert.rejects(calls[0][1].call('createIntent'), /Unknown host action "createIntent"/);
  assert.equal(posted.filter(({ message }) => message.type === 'call').length, 0);
});

test('call keeps its identity across renders', async (t) => {
  const { calls, send } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: [] });
  await tick();
  send({ type: 'update', props: { value: 'blue' } });
  await tick();
  assert.equal(calls[0][1].call, calls[1][1].call);
});

test('payment sends the host payment actions and settles with their replies', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: ['createIntent', 'getIntent'] });
  await tick();
  const { payment } = calls[0][1];
  const created = payment.createIntent({ amount: 100 });
  const read = payment.getIntent({ id: 'pi_1' });
  await tick();
  const sentCalls = posted.map(({ message }) => message).filter(message => message.type === 'call');
  assert.deepEqual(sentCalls.map(({ name, data }) => [name, data]), [['createIntent', { amount: 100 }], ['getIntent', { id: 'pi_1' }]]);
  send({ type: 'reply', call: sentCalls[0].call, result: { id: 'pi_1' } });
  send({ type: 'reply', call: sentCalls[1].call, error: 'Invalid signature' });
  assert.deepEqual(await created, { id: 'pi_1' });
  await assert.rejects(read, /Invalid signature/);
});

test('payment carries each payment action the host offers, and is missing when it offers none', async (t) => {
  const { calls, send } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  assert.equal('payment' in calls[0][1], false);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: ['createIntent'] });
  await tick();
  assert.deepEqual(Object.keys(calls.at(-1)[1].payment), ['createIntent']);
});

test('payment keeps its identity across renders', async (t) => {
  const { calls, send } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: ['createIntent', 'getIntent'] });
  await tick();
  send({ type: 'update', props: { value: 'blue' } });
  await tick();
  assert.equal(typeof calls[0][1].payment.createIntent, 'function');
  assert.equal(calls[0][1].payment, calls[1][1].payment);
});

const CART_ACTIONS = ['addItem', 'updateItem', 'removeItem', 'setItems', 'applyCoupon', 'removeCoupon', 'applyGiftcard', 'removeGiftcard'].map(name => `cart.${name}`);

test('cart carries each cart action the host offers, is missing when it offers none, and keeps its identity across renders', async (t) => {
  const { calls, send } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: ['createIntent', 'getIntent'] });
  await tick();
  assert.equal('cart' in calls[0][1], false);
  // one cart action short
  send({ type: 'init', props: HOST_PROPS, token: null, actions: CART_ACTIONS.slice(1) });
  await tick();
  send({ type: 'update', props: { value: 'blue' } });
  await tick();
  const [before, after] = calls.slice(-2).map(([, props]) => props);
  assert.deepEqual(Object.keys(before.cart).map(name => `cart.${name}`), CART_ACTIONS.slice(1));
  assert.equal('payment' in before, false);
  assert.equal(before.cart, after.cart);
});

// Only the chosen payment method's button gets submitOrder; every other component keeps the rest of the cart
test('cart has submitOrder only when the host offers it, and every other cart method without it', async (t) => {
  const { calls, send } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: ['createIntent', 'getIntent', ...CART_ACTIONS] });
  await tick();
  assert.deepEqual(Object.keys(calls[0][1].cart).map(name => `cart.${name}`), CART_ACTIONS);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: ['createIntent', 'getIntent', ...CART_ACTIONS, 'cart.submitOrder'] });
  await tick();
  assert.deepEqual(Object.keys(calls.at(-1)[1].cart).map(name => `cart.${name}`), [...CART_ACTIONS, 'cart.submitOrder']);
});

test('cart.submitOrder sends its data to the host and resolves or rejects with its answer', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: [...CART_ACTIONS, 'cart.submitOrder'] });
  await tick();
  const { cart } = calls[0][1];
  const placed = cart.submitOrder({ billing: { wallet: { token: 't1' } } });
  const refused = cart.submitOrder();
  await tick();
  const sentCalls = posted.map(({ message }) => message).filter(message => message.type === 'call');
  assert.deepEqual(sentCalls.map(({ name, data }) => [name, data]), [
    ['cart.submitOrder', [{ billing: { wallet: { token: 't1' } } }]],
    ['cart.submitOrder', []],
  ]);
  send({ type: 'reply', call: sentCalls[0].call, result: { number: '1001' } });
  send({ type: 'reply', call: sentCalls[1].call, error: 'The total changed. Check it and pay again.' });
  assert.deepEqual(await placed, { number: '1001' });
  await assert.rejects(refused, /The total changed/);
});

// The chosen payment method's button asks the checkout before its provider's window opens
test('checkout.validate is there only when the host offers it, and sends the call and settles with the answer', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: [...CART_ACTIONS, 'cart.submitOrder'] });
  await tick();
  assert.equal('checkout' in calls[0][1], false);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: [...CART_ACTIONS, 'cart.submitOrder', 'checkout.validate'] });
  await tick();
  const { checkout } = calls.at(-1)[1];
  assert.deepEqual(Object.keys(checkout), ['validate']);
  const ready = checkout.validate();
  const refused = checkout.validate();
  await tick();
  const sentCalls = posted.map(({ message }) => message).filter(message => message.type === 'call');
  assert.deepEqual(sentCalls.map(({ name, data }) => [name, data]), [['checkout.validate', []], ['checkout.validate', []]]);
  send({ type: 'reply', call: sentCalls[0].call, result: false });
  send({ type: 'reply', call: sentCalls[1].call, error: 'The payment method is not the chosen one.' });
  assert.equal(await ready, false);
  await assert.rejects(refused, /not the chosen one/);
});

test('a cart method sends its arguments as a list and settles with the reply', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: CART_ACTIONS });
  await tick();
  const { cart } = calls[0][1];
  const updated = cart.updateItem('i1', { quantity: 2 });
  const added = cart.addItem({ product_id: 'p1' });
  const removed = cart.removeCoupon();
  await tick();
  const sentCalls = posted.map(({ message }) => message).filter(message => message.type === 'call');
  assert.deepEqual(sentCalls.map(({ name, data }) => [name, data]), [
    ['cart.updateItem', ['i1', { quantity: 2 }]],
    ['cart.addItem', [{ product_id: 'p1' }]],
    ['cart.removeCoupon', []],
  ]);
  send({ type: 'reply', call: sentCalls[0].call, result: { grand_total: 20 } });
  send({ type: 'reply', call: sentCalls[1].call, error: 'Out of stock' });
  send({ type: 'reply', call: sentCalls[2].call, result: { grand_total: 30 } });
  assert.deepEqual(await updated, { grand_total: 20 });
  await assert.rejects(added, /Out of stock/);
  assert.deepEqual(await removed, { grand_total: 30 });
});

test('call reaches no action of a namespace, without a round trip', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null, actions: CART_ACTIONS });
  await tick();
  await assert.rejects(calls[0][1].call('cart.addItem', [{}]), /Unknown host action "cart.addItem"/);
  assert.equal(posted.filter(({ message }) => message.type === 'call').length, 0);
});

test('fetch adds the component token only to requests to the frame origin', async (t) => {
  const { win, calls, send } = startFrame(t);
  const seen = [];
  win.fetch = async (input, init) => {
    seen.push([String(input), new Headers(init?.headers).get(TOKEN_HEADER)]);
    return new Response('{}');
  };
  send({ type: 'init', props: HOST_PROPS, token: 't1' });
  await tick();
  const { fetch } = calls[0][1];
  await fetch('/functions/my_app/risk');
  await fetch(`${FRAME}/app-api/risk`, { headers: { Accept: 'application/json' } });
  await fetch('https://api.stripe.com/v1/tokens');
  send({ type: 'token', token: 't2' });
  await tick();
  await fetch('/app-api/risk');
  send({ type: 'token', token: null });
  await tick();
  await fetch('/app-api/risk');
  assert.deepEqual(seen, [
    ['/functions/my_app/risk', 't1'],
    [`${FRAME}/app-api/risk`, 't1'],
    ['https://api.stripe.com/v1/tokens', null],
    ['/app-api/risk', 't2'],
    ['/app-api/risk', null],
  ]);
});

const FETCHED_WAIT = 150;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('fetch tells the host once requests to the frame origin other than GET and HEAD have settled, one message for those close together', async (t) => {
  const { win, calls, send, types } = startFrame(t);
  const answers = [];
  win.fetch = () => new Promise((resolve, reject) => answers.push({ resolve, reject }));
  send({ type: 'init', props: HOST_PROPS, token: 't1' });
  await tick();
  const { fetch } = calls[0][1];
  const fetched = () => types().filter(type => type === 'fetched').length;

  // a write to another origin, such as analytics or a payment provider, tells nothing
  const other = fetch('https://api.example.com/v1/charges', { method: 'PUT' });
  answers.at(-1).resolve(new Response('{}'));
  await other;
  await wait(FETCHED_WAIT);
  assert.equal(fetched(), 0);

  const reads = [fetch('/functions/app/points'), fetch('/functions/app/points', { method: 'HEAD' })];
  const writes = [
    fetch('/functions/app/redeem', { method: 'POST' }),
    fetch(new Request(`${FRAME}/app-api/redeem`, { method: 'delete' })),
  ];
  answers.forEach(({ resolve }) => resolve(new Response('{}')));
  await Promise.all([...reads, ...writes]);
  // nothing while a request is in flight or until the close ones have settled
  assert.equal(fetched(), 0);
  await wait(FETCHED_WAIT);
  assert.equal(fetched(), 1);

  // a failed request counts too, and still rejects for the component
  const failed = fetch('/functions/app/redeem', { method: 'POST' });
  answers.at(-1).reject(new TypeError('Failed to fetch'));
  await assert.rejects(failed, /Failed to fetch/);
  await wait(FETCHED_WAIT);
  assert.equal(fetched(), 2);

  // reads alone tell nothing
  const read = fetch('/functions/app/points');
  answers.at(-1).resolve(new Response('{}'));
  await read;
  await wait(FETCHED_WAIT);
  assert.equal(fetched(), 2);
});

test('frame ignores messages from other origins, windows and channels', async (t) => {
  const { win, imported, send } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null }, { origin: 'https://evil.test' });
  send({ type: 'init', props: HOST_PROPS, token: null }, { source: win });
  send({ type: 'init', props: HOST_PROPS, token: null }, { channel: 'other' });
  await tick();
  assert.deepEqual(imported, []);
});

test('bundles without the module shape, and failed imports, are reported to the host', async (t) => {
  const bad = startFrame(t, { module: { mount() {} } });
  bad.send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  assert.deepEqual([bad.posted.at(-1).message.type, bad.posted.at(-1).message.message], ['error', 'Component bundle must export mount, update and unmount']);
  const failing = startFrame(t, { module: new Error('404 bundle') });
  failing.send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  assert.deepEqual([failing.posted.at(-1).message.type, failing.posted.at(-1).message.message], ['error', '404 bundle']);
});

test('a viewport-covering fixed element switches overlay on and off', async (t) => {
  const { win, send, posted, root, resize } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  const modal = win.document.createElement('div');
  modal.style.position = 'fixed';
  modal.getBoundingClientRect = () => ({ top: 0, left: 0, width: win.innerWidth, height: win.innerHeight });
  win.document.body.appendChild(modal);
  await tick();
  await animationFrame(win);
  assert.equal(win.document.documentElement.style.overflow, 'hidden');
  assert.equal(root().hasAttribute('inert'), true);
  // The frame answers its place, and takes it when the host has covered the viewport: its size changes then
  send({ type: 'rect', rect: { top: 50, left: 10, width: 400, clip: { top: 150 } } });
  await tick();
  assert.equal(posted.at(-1).message.type, 'placed');
  assert.equal(root().style.position, '', 'the root moved in a frame that is still in the page');
  resize(1280, 800);
  assert.deepEqual([root().style.position, root().style.top, root().style.left, root().style.width], ['absolute', '50px', '10px', '400px']);
  // Past the page's edge over the component, 100px under the root's top, the root is cut off
  assert.equal(root().style.clipPath, 'polygon(-1000000px 100px, 1000000px 100px, 1000000px 1000000px, -1000000px 1000000px)');
  // A new place during overlay moves the root at once, with no second answer
  send({ type: 'rect', rect: { top: 30, left: 10, width: 400 } });
  await tick();
  assert.deepEqual([root().style.top, root().style.clipPath], ['30px', '']);
  assert.equal(posted.filter(({ message }) => message.type === 'placed').length, 1);
  modal.remove();
  await tick();
  await animationFrame(win);
  assert.deepEqual(posted.filter(({ message }) => message.type === 'overlay').map(({ message }) => message.on), [true, false]);
  assert.equal(win.document.documentElement.style.overflow, '');
  assert.equal(root().hasAttribute('inert'), false);
  // The root keeps its place until the host has put the frame back in the page
  assert.equal(root().style.position, 'absolute', 'the root left its place in a frame that still covers the viewport');
  resize(1024, 768);
  assert.deepEqual([root().style.position, root().style.top, root().style.clipPath], ['', '', '']);
  // A size that changes with no overlay, as the component's height does, moves nothing
  resize(1024, 900);
  assert.equal(root().style.position, '');
});

// A modal that covers the frame at any size
function coverFrame(win) {
  const modal = win.document.createElement('div');
  modal.style.position = 'fixed';
  modal.getBoundingClientRect = () => ({ top: 0, left: 0, width: win.innerWidth, height: win.innerHeight });
  win.document.body.appendChild(modal);
  return modal;
}

test('a modal that opens in a frame scrolled out of view switches overlay on', async (t) => {
  const { win, send, posted } = startFrame(t);
  // A browser runs no animation frames in a cross-origin frame scrolled out of view
  win.requestAnimationFrame = () => 0;
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  coverFrame(win);
  // The page around the modal keeps changing, as a spinner does: the check does not wait for it to stop
  const spinner = win.document.body.appendChild(win.document.createElement('div'));
  const spin = setInterval(() => { spinner.style.top = `${Math.random()}px`; }, 10);
  t.after(() => clearInterval(spin));
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual(posted.filter(({ message }) => message.type === 'overlay').map(({ message }) => message.on), [true]);
});

test('a host that covers the viewport at once: the root moves when its place comes', async (t) => {
  const { win, send, root, resize } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  coverFrame(win);
  await tick();
  await animationFrame(win);
  // An older host does not wait for `placed`: the frame covers the viewport before its place arrives
  resize(1280, 800);
  assert.equal(root().style.position, '');
  send({ type: 'rect', rect: { top: 50, left: 10, width: 400 } });
  await tick();
  assert.deepEqual([root().style.position, root().style.top], ['absolute', '50px']);
});

test('a popover that opens in the page is unseen until the frame covers the viewport', async (t) => {
  const { win, send, posted, resize } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  // The list of a field, in its shadow root; happy-dom opens no popovers, so the list says when it is open
  const shadow = win.document.body.appendChild(win.document.createElement('div')).attachShadow({ mode: 'open' });
  const list = shadow.appendChild(win.document.createElement('div'));
  let open = true;
  list.matches = selector => selector === ':popover-open' && open;
  const veils = () => shadow.adoptedStyleSheets.map(sheet => sheet.cssRules[0].cssText);
  const click = async () => {
    win.dispatchEvent(new win.Event('click'));
    await animationFrame(win);
  };
  await click();
  assert.deepEqual([posted.at(-1).message.type, posted.at(-1).message.on], ['overlay', true]);
  assert.equal(veils().length, 1);
  assert.match(veils()[0], /^:popover-open, :popover-open::backdrop \{ opacity: 0 !important; transition: none !important; \}$/);
  assert.equal(win.document.adoptedStyleSheets.length, 0, 'a root without an open popover is veiled');
  send({ type: 'rect', rect: { top: 50, left: 10, width: 400 } });
  await tick();
  assert.equal(veils().length, 1, 'the popover shows before the frame covers the viewport');
  resize(1280, 800);
  assert.equal(veils().length, 0);
  // One that closes before the host answers leaves no veil for the next
  open = false;
  await click();
  resize(1024, 768);
  open = true;
  await click();
  assert.equal(veils().length, 1);
  open = false;
  await click();
  assert.equal(veils().length, 0);
});

test('a frame whose size never changes moves its root after a wait', async (t) => {
  const { win, send, root } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  const modal = coverFrame(win);
  await tick();
  await animationFrame(win);
  send({ type: 'rect', rect: { top: 50, left: 10, width: 400 } });
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal(root().style.position, 'absolute');
  modal.remove();
  await tick();
  await animationFrame(win);
  assert.equal(root().style.position, 'absolute');
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal(root().style.position, '');
});

test('a slow handler does not hold back other events', async (t) => {
  const { calls, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  const props = calls[0][1];
  props.on('submit', () => new Promise(() => {}));
  props.on('validate', () => 'ok');
  send({ type: 'event', call: 1, name: 'submit', data: null });
  send({ type: 'event', call: 2, name: 'validate', data: null });
  await tick();
  const results = posted.filter(({ message }) => message.type === 'result').map(({ message }) => [message.call, message.result]);
  assert.deepEqual(results, [[2, 'ok']]);
});

test('an update while the bundle loads is applied at mount', async (t) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { calls, send } = startFrame(t, { gate });
  send({ type: 'init', props: HOST_PROPS, token: null });
  send({ type: 'update', props: { value: 'blue' } });
  await tick();
  assert.deepEqual(calls, []);
  release();
  await tick();
  assert.deepEqual(calls.map(([type, props]) => [type, props.value]), [['mount', 'blue']]);
});

test('a second init while the bundle loads imports and mounts once', async (t) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { calls, imported, send, types } = startFrame(t, { gate });
  send({ type: 'init', props: HOST_PROPS, token: null });
  send({ type: 'init', props: { ...HOST_PROPS, value: 'green' }, token: null });
  release();
  await tick();
  assert.equal(imported.length, 1);
  assert.deepEqual(calls.map(([type, props]) => [type, props.value]), [['mount', 'green'], ['update', 'green']]);
  assert.equal(types().filter(type => type === 'ready').length, 1);
});

test('a component whose mount throws is reported and never updated', async (t) => {
  const calls = [];
  const module = {
    mount() { throw new Error('Mount failed'); },
    update() { calls.push('update'); },
    unmount() {},
  };
  const { send, posted, types } = startFrame(t, { module });
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  send({ type: 'update', props: { value: 'blue' } });
  await tick();
  assert.deepEqual(calls, []);
  assert.ok(!types().includes('ready'));
  assert.ok(posted.some(({ message }) => message.type === 'error' && message.message === 'Mount failed'));
});

const overlayMessages = posted => posted.filter(({ message }) => message.type === 'overlay').map(({ message }) => message.on);

test('a fixed element without area does not switch overlay on, even in a frame that is zero high', async (t) => {
  const { win, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  win.happyDOM.setViewport({ width: 1024, height: 0 });
  const toasts = win.document.createElement('div');
  toasts.style.position = 'fixed';
  toasts.getBoundingClientRect = () => ({ top: 0, left: 0, width: win.innerWidth, height: 0 });
  win.document.body.appendChild(toasts);
  await tick();
  await animationFrame(win);
  assert.deepEqual(overlayMessages(posted), []);
  assert.equal(win.document.documentElement.style.overflow, '');
});

test('a component reports its height, and one that renders nothing reports it is empty at 1px', async (t) => {
  const resizes = posted => posted.filter(({ message }) => message.type === 'resize').map(({ message }) => [message.height, message.empty]);
  const full = startFrame(t, { module: { mount(root) { root.getBoundingClientRect = () => ({ height: 47.2 }); }, update() {}, unmount() {} } });
  full.send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  assert.deepEqual(resizes(full.posted), [[48, false]]);
  const empty = startFrame(t, { module: { mount() {}, update() {}, unmount() {} } });
  empty.send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  assert.deepEqual(resizes(empty.posted), [[1, true]]);
});

test('a frame reports its first height before ready, so the host knows at ready whether the component is empty', async (t) => {
  const { send, posted } = startFrame(t, { module: { mount() {}, update() {}, unmount() {} } });
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  const sent = posted.map(({ message }) => message).filter(({ type }) => type === 'resize' || type === 'ready');
  assert.deepEqual(sent.map(({ type, empty }) => [type, empty]), [['resize', true], ['ready', undefined]]);
});

test('an empty component keeps a 1px frame, so a modal it opens has an area', async (t) => {
  const { win, send, posted } = startFrame(t, { module: { mount() {}, update() {}, unmount() {} } });
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  win.happyDOM.setViewport({ width: 1024, height: 1 });
  const modal = win.document.createElement('div');
  modal.style.position = 'fixed';
  modal.getBoundingClientRect = () => ({ top: 0, left: 0, width: win.innerWidth, height: win.innerHeight });
  win.document.body.appendChild(modal);
  await tick();
  await animationFrame(win);
  assert.deepEqual(overlayMessages(posted), [true]);
});

test('a frame resize switches overlay off when the element no longer covers the frame, and never back on', async (t) => {
  const { win, send, posted } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  win.happyDOM.setViewport({ width: 1024, height: 60 });
  const bar = win.document.createElement('div');
  bar.style.position = 'fixed';
  bar.getBoundingClientRect = () => ({ top: 0, left: 0, width: win.innerWidth, height: 60 });
  win.document.body.appendChild(bar);
  await tick();
  await animationFrame(win);
  assert.deepEqual(overlayMessages(posted), [true]);
  // Overlay makes the frame cover the host viewport, where the bar covers little; the host places the root
  send({ type: 'rect', rect: { top: 50, left: 10, width: 400 } });
  win.happyDOM.setViewport({ width: 1024, height: 768 });
  await animationFrame(win);
  await animationFrame(win);
  assert.deepEqual(overlayMessages(posted), [true, false]);
  assert.equal(win.document.documentElement.style.overflow, '');
  // Back at the component size the bar covers the frame again, but neither the resize nor the frame's own
  // root moves flip overlay back on
  win.happyDOM.setViewport({ width: 1024, height: 60 });
  await animationFrame(win);
  await animationFrame(win);
  assert.deepEqual(overlayMessages(posted), [true, false]);
});

test('component callbacks keep their identity across renders', async (t) => {
  const { calls, send } = startFrame(t);
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  send({ type: 'update', props: { value: 'green' } });
  await tick();
  const [[, mounted], [, updated]] = calls;
  for (const name of ['setValue', 'setValidity', 'on', 'fetch']) assert.equal(updated[name], mounted[name], name);
});

test('a relative bundle URL resolves against the frame page', async (t) => {
  const { imported, send } = startFrame(t, { bundleUrl: '/bundles/picker.js' });
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  assert.deepEqual(imported, [`${FRAME}/bundles/picker.js`]);
});

test('the frame reports ready once an async mount resolves and applies updates made meanwhile', async (t) => {
  let finish;
  const calls = [];
  const module = {
    mount(root, props) {
      calls.push(['mount', props.value]);
      return new Promise(resolve => { finish = resolve; });
    },
    update(root, props) { calls.push(['update', props.value]); },
    unmount() {},
  };
  const { send, types } = startFrame(t, { module });
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  send({ type: 'update', props: { value: 'blue' } });
  await tick();
  assert.deepEqual(calls, [['mount', 'red']]);
  assert.ok(!types().includes('ready'));
  finish();
  await tick();
  assert.deepEqual(calls, [['mount', 'red'], ['update', 'blue']]);
  assert.equal(types().filter(type => type === 'ready').length, 1);
});

test('an async mount that rejects is reported and never reports ready', async (t) => {
  const module = { mount: async () => { throw new Error('Async mount failed'); }, update() {}, unmount() {} };
  const { send, posted, types } = startFrame(t, { module });
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  assert.ok(!types().includes('ready'));
  assert.ok(posted.some(({ message }) => message.type === 'error' && message.message === 'Async mount failed'));
});

function focusFrame(t, markup) {
  const fixture = startFrame(t, {
    module: { mount(root) { root.innerHTML = markup; }, update() {}, unmount() {} },
  });
  return fixture;
}

test('frame focuses its first tabbable control on a focus message', async (t) => {
  const { win, send, root } = focusFrame(t, '<span>text</span><button id="x" tabindex="-1"></button><input id="a"><button id="b" disabled></button><a href="#" id="c">link</a>');
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  send({ type: 'focus' });
  assertSame(win.document.activeElement, root().querySelector('#a'));
});

test('a focus message to a component without controls focuses nothing and posts nothing', async (t) => {
  const { win, send, posted } = focusFrame(t, '<span>text</span>');
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  const count = posted.length;
  send({ type: 'focus' });
  assertSame(win.document.activeElement, win.document.body);
  assert.equal(posted.length, count);
  assert.equal(win.document.querySelectorAll('[data-swell-focus-guard]').length, 0, 'no focus guards');
});

test('frame enters an open shadow root at its first control', async (t) => {
  const { win, send, root } = focusFrame(t, '');
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  const host = win.document.createElement('x-field');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<input id="one"><input id="two">';
  root().appendChild(host);
  send({ type: 'focus' });
  assert.equal(win.document.activeElement?.localName, 'x-field');
  assert.equal(host.shadowRoot.activeElement?.id, 'one');
});

test('a modal that opens while the component has focus takes it', async (t) => {
  const { win, send, root } = focusFrame(t, '<button id="pay">Pay</button>');
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  root().querySelector('#pay').focus();
  const modal = win.document.createElement('div');
  modal.style.position = 'fixed';
  modal.innerHTML = '<button id="m1"></button>';
  modal.getBoundingClientRect = () => ({ top: 0, left: 0, width: win.innerWidth, height: win.innerHeight });
  win.document.body.appendChild(modal);
  await tick();
  await animationFrame(win);
  assert.equal(win.document.activeElement?.id, 'm1');
});

test('a modal that is itself a control takes focus on a focus message', async (t) => {
  const { win, send } = focusFrame(t, '<input id="a">');
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  // A vendor's challenge appended as a bare iframe, without a wrapper
  const modal = win.document.createElement('iframe');
  modal.id = 'vendor';
  modal.style.position = 'fixed';
  modal.getBoundingClientRect = () => ({ top: 0, left: 0, width: win.innerWidth, height: win.innerHeight });
  win.document.body.appendChild(modal);
  await tick();
  await animationFrame(win);
  send({ type: 'focus' });
  assert.equal(win.document.activeElement?.id, 'vendor');
});

test('during overlay the root under the modal is inert and a focus message focuses the modal', async (t) => {
  const { win, send, root } = focusFrame(t, '<input id="a"><input id="b">');
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  const modal = win.document.createElement('div');
  modal.style.position = 'fixed';
  modal.innerHTML = '<button id="m1"></button><button id="m2"></button>';
  modal.getBoundingClientRect = () => ({ top: 0, left: 0, width: win.innerWidth, height: win.innerHeight });
  win.document.body.appendChild(modal);
  await tick();
  await animationFrame(win);
  assert.equal(root().hasAttribute('inert'), true, 'the root is inert under the modal');
  send({ type: 'focus' });
  assert.equal(win.document.activeElement?.id, 'm1');
  modal.remove();
  await tick();
  await animationFrame(win);
  assert.equal(root().hasAttribute('inert'), false, 'the root is back after the modal closes');
});

test('a radio group is one stop: the checked radio, else the first', async (t) => {
  const { win, send, root } = focusFrame(t, '<input type="radio" name="g" id="r0"><input type="radio" name="g" id="r1" checked><input type="radio" name="g" id="r2">');
  send({ type: 'init', props: HOST_PROPS, token: null });
  await tick();
  send({ type: 'focus' });
  assert.equal(win.document.activeElement?.id, 'r1');
  root().querySelector('#r1').checked = false;
  send({ type: 'focus' });
  assert.equal(win.document.activeElement?.id, 'r0');
});

// Runs `body` while counting unhandled rejections
async function withoutUnhandledRejections(body) {
  const unhandled = [];
  const spy = reason => unhandled.push(String(reason?.message ?? reason));
  process.on('unhandledRejection', spy);
  try {
    await body();
    await flush();
    await flush();
  } finally {
    process.off('unhandledRejection', spy);
  }
  assert.deepEqual(unhandled, []);
}

test('ready rejects before error listeners run, so a throwing listener cannot leave it pending', async (t) => {
  const quiet = t.mock.method(console, 'error', () => {});
  const states = [];
  // Records whether ready had already settled when the listener ran: an already rejected ready beats the pending marker
  const failing = handle => handle.on('error', () => {
    Promise.race([handle.ready, Promise.resolve('pending')]).then(value => states.push(value === 'pending' ? 'pending' : 'resolved'), () => states.push('rejected'));
    throw new Error('Listener failed');
  });
  try {
    await withoutUnhandledRejections(async () => {
      // Init that cannot be cloned
      const cloned = embed(t, { context: { format() {} } });
      failing(cloned.handle);
      cloned.receive({ type: 'hello' });
      await tick();
      assert.equal((await settled(cloned.handle.ready)).error?.name, 'DataCloneError');
      // Frame start timeout
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const slow = embed(t);
      failing(slow.handle);
      slow.iframe.dispatchEvent(new slow.win.Event('load'));
      t.mock.timers.tick(10_000);
      assert.match((await settled(slow.handle.ready)).error?.message ?? '', /Component frame did not start/);
      t.mock.timers.reset();
      // Metadata failure in the client
      globalThis.fetch = async () => new Response('', { status: 503 });
      t.after(() => { globalThis.fetch = nativeFetch; });
      const win = hostWindow(t);
      const slot = win.document.body.appendChild(win.document.createElement('div'));
      const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { app: 'my_app', component: 'Picker' });
      failing(handle);
      assert.match((await settled(handle.ready)).error?.message ?? '', /\(503\)/);
    });
    assert.deepEqual(states, ['rejected', 'rejected', 'rejected']);
  } finally {
    quiet.mock.restore();
  }
});

test('a getToken that throws synchronously reaches error listeners attached after mount', async (t) => {
  const errors = [];
  const { handle } = embed(t, { getToken: () => { throw new Error('no session'); } });
  handle.on('error', error => errors.push(error.message));
  await flush();
  assert.deepEqual(errors, ['no session']);
});

test('emit works once a frame that missed the start timeout sends ready', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { win, iframe, handle, sent, receive } = embed(t);
  iframe.dispatchEvent(new win.Event('load'));
  t.mock.timers.tick(10_000);
  assert.match((await settled(handle.ready)).error?.message ?? '', /did not start/);
  receive({ type: 'hello' });
  await flush();
  receive({ type: 'ready' });
  const result = handle.emit('submit', { ok: true });
  await flush();
  const event = sent.at(-1).message;
  assert.deepEqual([event.type, event.data], ['event', { ok: true }]);
  receive({ type: 'result', call: event.call, result: 'done' });
  assert.equal(await result, 'done');
});

test('a client emit works once a frame that missed the start timeout sends ready', async (t) => {
  globalThis.fetch = async () => Response.json({ components: [{ name: 'Picker', src: SRC }] });
  t.after(() => { globalThis.fetch = nativeFetch; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { app: 'my_app', component: 'Picker' });
  t.after(() => handle.unmount());
  await flush();
  const { iframe, sent, receive } = attachFrame(win);
  iframe.dispatchEvent(new win.Event('load'));
  t.mock.timers.tick(10_000);
  assert.match((await settled(handle.ready)).error?.message ?? '', /did not start/);
  receive({ type: 'hello' });
  await flush();
  receive({ type: 'ready' });
  const result = handle.emit('submit');
  await flush();
  const event = sent.at(-1).message;
  receive({ type: 'result', call: event.call, result: 'done' });
  assert.equal(await result, 'done');
});

test('emit rejects when the frame never starts, before and after the start timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { win, iframe, handle } = embed(t);
  iframe.dispatchEvent(new win.Event('load'));
  const early = handle.emit('submit');
  assert.equal(await settled(early), 'pending');
  t.mock.timers.tick(10_000);
  assert.match((await settled(early)).error?.message ?? '', /did not start/);
  assert.match((await settled(handle.emit('submit'))).error?.message ?? '', /did not start/);
});

test('a client emit rejects when the frame never starts', async (t) => {
  globalThis.fetch = async () => Response.json({ components: [{ name: 'Picker', src: SRC }] });
  t.after(() => { globalThis.fetch = nativeFetch; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { app: 'my_app', component: 'Picker' });
  t.after(() => handle.unmount());
  const early = handle.emit('submit');
  await flush();
  win.document.querySelector('iframe').dispatchEvent(new win.Event('load'));
  t.mock.timers.tick(10_000);
  assert.match((await settled(early)).error?.message ?? '', /did not start/);
  assert.match((await settled(handle.emit('submit'))).error?.message ?? '', /did not start/);
});

test('a frame error is terminal: a late ready does not revive emit', async (t) => {
  const { handle, receive } = embed(t);
  receive({ type: 'hello' });
  await tick();
  receive({ type: 'error', message: 'Boom' });
  receive({ type: 'ready' });
  assert.equal((await settled(handle.emit('submit'))).error?.message, 'Boom');
});

test('payment actions call the vault intent endpoint like swell-js', async (t) => {
  const requests = [];
  globalThis.fetch = async (url) => { requests.push(new URL(url)); return Response.json({ $status: 200, $data: { order: { id: 'order_1' } } }); };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const actions = paymentActions({ vaultUrl: 'https://vault.test/', publicKey: 'pk_test', gateway: 'app_a1_card', accountId: () => 'acc_1' });
  assert.deepEqual(await actions.createIntent({ amount: 100, token: { max_amount: 5 } }), { order: { id: 'order_1' } });
  await actions.getIntent({ razorpay_payment_id: 'pay_1' });
  assert.deepEqual(requests.map(url => `${url.origin}${url.pathname}`), ['https://vault.test/intent', 'https://vault.test/intent']);
  const query = Object.fromEntries(requests[0].searchParams);
  assert.equal(query['$jsonp[method]'], 'post');
  assert.equal(query['$jsonp[callback]'], 'none');
  assert.equal(query['$key'], 'pk_test');
  assert.equal(query['$data[gateway]'], 'app_a1_card');
  assert.equal(query['$data[account_id]'], 'acc_1');
  assert.equal(query['$data[intent][amount]'], '100');
  assert.equal(query['$data[intent][token][max_amount]'], '5');
  assert.equal(requests[1].searchParams.get('$jsonp[method]'), 'get');
});

test('payment actions without a cart account omit account_id', async (t) => {
  const requests = [];
  globalThis.fetch = async (url) => { requests.push(new URL(url)); return Response.json({ $status: 200, $data: {} }); };
  t.after(() => { globalThis.fetch = nativeFetch; });
  await paymentActions({ vaultUrl: 'https://vault.test', publicKey: 'pk', gateway: 'g', accountId: () => undefined }).createIntent({});
  assert.equal(requests[0].searchParams.has('$data[account_id]'), false);
});

test('payment actions send the current cart, so the vault uses the payment account of its market', async (t) => {
  const requests = [];
  globalThis.fetch = async (url) => { requests.push(new URL(url)); return Response.json({ $status: 200, $data: {} }); };
  t.after(() => { globalThis.fetch = nativeFetch; });
  let cartId = 'cart_1';
  const actions = paymentActions({ vaultUrl: 'https://vault.test', publicKey: 'pk', gateway: 'g', accountId: () => undefined, cartId: () => cartId });
  await actions.createIntent({});
  cartId = undefined;
  await actions.getIntent({});
  assert.equal(requests[0].searchParams.get('$data[cart_id]'), 'cart_1');
  assert.equal(requests[1].searchParams.has('$data[cart_id]'), false);
});

test('payment actions reject with the vault error', async (t) => {
  const answers = [{ $error: 'Gateway not found', $status: 404 }, { $status: 500 }, { $status: 200, $data: { errors: { amount: { message: 'Amount is required' } } } }];
  globalThis.fetch = async () => Response.json(answers.shift());
  t.after(() => { globalThis.fetch = nativeFetch; });
  const actions = paymentActions({ vaultUrl: 'https://vault.test', publicKey: 'pk', gateway: 'g', accountId: () => 'a' });
  await assert.rejects(actions.createIntent({}), /Gateway not found/);
  await assert.rejects(actions.createIntent({}), /connection error/);
  await assert.rejects(actions.createIntent({}), /Amount is required/);
});

const PLACE_SRC = `${FRAME}/.swell/components/Razorpay?v=1`;

test('mount by place asks the platform for the target only and renders what it returns', async (t) => {
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push([String(url), init.headers.Authorization]);
    return Response.json({ components: [{ app: 'a1', name: 'Razorpay', src: PLACE_SRC, settings: {}, extension: { id: 'card', type: 'payment' }, gateway: 'app_a1_card' }] });
  };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' })
    .mount(slot, { target: 'checkout.payment.methods', context: { cart: {} } });
  t.after(() => handle.unmount());
  await flush();
  assert.deepEqual(requests, [['https://store.swell.store/api/apps/components?target=checkout.payment.methods', `Basic ${Buffer.from('pk').toString('base64')}`]]);
  const { sent, receive } = attachFrame(win);
  receive({ type: 'hello' });
  await tick();
  receive({ type: 'ready' });
  await handle.ready;
  assert.deepEqual(handle.components, [{ app: 'a1', name: 'Razorpay' }]);
  const results = handle.emit('submit', { billing: {} });
  await tick();
  const event = sent.at(-1).message;
  receive({ type: 'result', call: event.call, result: { billing: { card: { token: 't' } } } });
  assert.deepEqual(await results, [{ billing: { card: { token: 't' } } }]);
});

test('an empty place is ready at once and emits no events', async (t) => {
  globalThis.fetch = async () => Response.json({ components: [] });
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { target: 'checkout.payment.methods' });
  t.after(() => handle.unmount());
  await handle.ready;
  assert.deepEqual(handle.components, []);
  assert.deepEqual(await handle.emit('submit'), []);
  assert.equal(win.document.querySelectorAll('iframe').length, 0);
});

test('a failed place query rejects ready and fires error', async (t) => {
  globalThis.fetch = async () => new Response('no', { status: 400 });
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { target: 'checkout.payment.methods' });
  const errors = [];
  handle.on('error', error => errors.push(error.message));
  await assert.rejects(handle.ready, /Cannot load components of place "checkout.payment.methods" \(400\)/);
  assert.deepEqual(errors, ['Cannot load components of place "checkout.payment.methods" (400)']);
});

test('updates made while a place loads reach its components', async (t) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  globalThis.fetch = async () => { await gate; return Response.json({ components: [{ app: 'a1', name: 'Razorpay', src: PLACE_SRC, settings: {} }] }); };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { target: 'checkout.payment.methods', context: { cart: { id: 1 } } });
  t.after(() => handle.unmount());
  handle.update({ context: { cart: { id: 2 } }, readonly: true });
  release();
  await flush();
  const { sent, receive } = attachFrame(win);
  receive({ type: 'hello' });
  await tick();
  assert.deepEqual(sent[0].message.props.context, { cart: { id: 2 } });
  assert.equal(sent[0].message.props.readonly, true);
});

test('unmounting a place removes its frames and keeps the host content', async (t) => {
  globalThis.fetch = async () => Response.json({ components: [{ app: 'a1', name: 'Razorpay', src: PLACE_SRC, settings: {} }] });
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  slot.innerHTML = '<p>Pay by card</p>';
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { target: 'checkout.payment.methods' });
  await flush();
  assert.equal(slot.querySelectorAll('iframe').length, 1);
  handle.unmount();
  assert.equal(slot.querySelectorAll('iframe').length, 0);
  assert.equal(slot.childElementCount, 1);
  assert.equal(slot.textContent, 'Pay by card');
});

test('a place whose second component cannot embed leaks no frame', async (t) => {
  globalThis.fetch = async () => Response.json({ components: [{ app: 'a1', name: 'One', src: PLACE_SRC, settings: {} }, { app: 'a1', name: 'Two', settings: {} }] });
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { target: 'checkout.payment.methods' });
  await assert.rejects(handle.ready, /Invalid URL/);
  assert.equal(win.document.querySelectorAll('iframe').length, 0);
  handle.unmount();
  assert.equal(win.document.querySelectorAll('iframe').length, 0);
  assert.equal(slot.childElementCount, 0);
});

test('a place emit pending across unmount rejects like a named mount', async (t) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  globalThis.fetch = async () => { await gate; return Response.json({ components: [{ app: 'a1', name: 'Razorpay', src: PLACE_SRC, settings: {} }] }); };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { target: 'checkout.payment.methods' });
  handle.ready.catch(() => {});
  const pending = handle.emit('submit');
  handle.unmount();
  release();
  await assert.rejects(pending, /Component unmounted/);
  await assert.rejects(handle.emit('submit'), /Component unmounted/);
});

const PLACE_TARGETS = [{ id: 'checkout.payment.methods' }];
const placeComponents = () => [
  { app: 'a1', name: 'Card', src: `${FRAME}/.swell/components/Card?v=1`, settings: { key: 'k1' }, targets: PLACE_TARGETS, extension: { id: 'card', type: 'payment' }, gateway: 'app_a1_card' },
  { app: 'a1', name: 'Upi', src: `${FRAME}/.swell/components/Upi?v=1`, settings: { key: 'k1' }, targets: PLACE_TARGETS, extension: { id: 'upi', type: 'payment' }, gateway: 'app_a1_upi' },
  { app: 'a2', name: 'Card', src: `${FRAME}/.swell/components/Other?v=1`, settings: { key: 'k2' }, targets: PLACE_TARGETS, extension: { id: 'card', type: 'payment' }, gateway: 'app_a2_card' },
];
const framePaths = win => Array.from(win.document.querySelectorAll('iframe'), iframe => new URL(iframe.src).pathname);

test('a place sends only its target, even when a host still passes filters', async (t) => {
  const requests = [];
  globalThis.fetch = async (url) => { requests.push(new URL(url)); return Response.json({ components: [] }); };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { target: 'checkout.payment.methods', filters: { target: 'other', method: 'card' } });
  await handle.ready;
  assert.deepEqual([...requests[0].searchParams], [['target', 'checkout.payment.methods']]);
});

test('select picks the components of a place before any frame is created', async (t) => {
  globalThis.fetch = async () => Response.json({ components: placeComponents() });
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const seen = [];
  const select = (component) => {
    seen.push({ component, frames: win.document.querySelectorAll('iframe').length });
    return component.app === 'a1' && component.extension?.id === 'card';
  };
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { target: 'checkout.payment.methods', select });
  t.after(() => handle.unmount());
  await flush();
  const expected = placeComponents().map(({ settings, ...component }) => component);
  assert.deepEqual(seen.map(({ component }) => component), expected, 'select sees the metadata without settings');
  assert.deepEqual(seen.map(({ frames }) => frames), [0, 0, 0]);
  assert.deepEqual(framePaths(win), ['/.swell/components/Card']);
  const { sent, receive } = attachFrame(win);
  receive({ type: 'hello' });
  await tick();
  assert.deepEqual(sent[0].message.props.settings, { key: 'k1' });
  receive({ type: 'ready' });
  await handle.ready;
  assert.deepEqual(handle.components, [{ app: 'a1', name: 'Card' }]);
});

test('a place without select mounts every component the platform returns', async (t) => {
  globalThis.fetch = async () => Response.json({ components: placeComponents() });
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { target: 'checkout.payment.methods' });
  t.after(() => handle.unmount());
  await flush();
  assert.deepEqual(framePaths(win), ['/.swell/components/Card', '/.swell/components/Upi', '/.swell/components/Other']);
  assert.deepEqual(handle.components, [{ app: 'a1', name: 'Card' }, { app: 'a1', name: 'Upi' }, { app: 'a2', name: 'Card' }]);
});

test('select is fixed at mount', async (t) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  globalThis.fetch = async () => { await gate; return Response.json({ components: placeComponents() }); };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const options = { target: 'checkout.payment.methods', select: component => component.extension?.id === 'upi' };
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, options);
  t.after(() => handle.unmount());
  options.select = () => true;
  release();
  await flush();
  assert.deepEqual(framePaths(win), ['/.swell/components/Upi']);
});

test('a throwing select fails the place like a failed load and creates no frames', async (t) => {
  globalThis.fetch = async () => Response.json({ components: placeComponents() });
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = hostWindow(t);
  const slot = win.document.body.appendChild(win.document.createElement('div'));
  const select = (component) => {
    if (component.extension?.id === 'upi') throw new Error('select failed');
    return true;
  };
  const handle = createComponents({ storeId: 'store', publicKey: 'pk' }).mount(slot, { target: 'checkout.payment.methods', select });
  const errors = [];
  handle.on('error', error => errors.push(error.message));
  await assert.rejects(handle.ready, /select failed/);
  assert.deepEqual(errors, ['select failed']);
  assert.equal(win.document.querySelectorAll('iframe').length, 0);
  assert.equal(slot.childElementCount, 0);
  assert.deepEqual(handle.components, []);
  await assert.rejects(handle.emit('submit'), /select failed/);
});

test('a vault request that outlasts 20 seconds fails with the swell-js wording', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  globalThis.fetch = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  t.after(() => { globalThis.fetch = nativeFetch; });
  const pending = paymentActions({ vaultUrl: 'https://vault.test', publicKey: 'pk', gateway: 'g', accountId: () => 'a' }).createIntent({});
  const outcome = assert.rejects(pending, /Request timed out after 20 seconds/);
  t.mock.timers.tick(20_000);
  await outcome;
});

test('a vault answer without $status resolves and a failed status rejects', async (t) => {
  const answers = [{ $data: { id: 'i1' } }, null, { $status: 300 }];
  globalThis.fetch = async () => Response.json(answers.shift());
  t.after(() => { globalThis.fetch = nativeFetch; });
  const actions = paymentActions({ vaultUrl: 'https://vault.test', publicKey: 'pk', gateway: 'g', accountId: () => 'a' });
  assert.deepEqual(await actions.createIntent({}), { id: 'i1' });
  await assert.rejects(actions.createIntent({}), /connection error/);
  await assert.rejects(actions.createIntent({}), /connection error/);
});

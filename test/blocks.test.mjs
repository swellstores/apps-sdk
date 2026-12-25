import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { BLOCK_LIMITS, appFrontendOrigin, blockAllowedOn, blockPlacedAs, blockCspSources, fillBlockDefaults, hasScriptBlocks, isComponentBlock, readAppBlocks, readInstalledBlocks, startBlockRegistry } from '../dist/blocks.js';
import { startComponentBlocks } from '../dist/components-blocks.js';
import { wrap, unwrap } from '../dist/components-protocol.js';

const STORE = 'swell-apps';
const INSTALL = '6af7ca9ff010af00114f411d';
const APP_ID = '6af7ca9ff010af00114f4119';
const ORIGIN = `https://${STORE}--${INSTALL}--app.swell.store`;
const INTEGRITY = `sha384-${'A'.repeat(64)}`;
const origin = (id) => appFrontendOrigin('https://swell-apps.swell.store/admin', STORE, id);

// An installation as GET /:clients/:self/apps?expand=app answers it
const installation = (embeds, over = {}) => ({
  id: INSTALL, app_id: APP_ID, app_private_id: '_block_demo', active: true,
  app: { name: 'Block Demo', storefront: { embeds }, logo_icon: { url: 'https://cdn.swell.store/swell-apps/icon.png' } },
  ...over,
});
const DEMO = {
  version: 1,
  script: 'frontend://embed.js?v=20273dda67cd',
  integrity: INTEGRITY,
  blocks: [
    { id: 'banner', label: 'Demo banner', props: [{ id: 'message', type: 'text', label: 'Message', default: 'Hello' }] },
    { id: 'card', label: 'Demo card', render: 'component', component: 'Card', pages: ['home', 'content'], placements: ['section', 'inline'] },
  ],
};

test('readInstalledBlocks reads an installed app: its script on its installation origin, its component blocks framed there', () => {
  const problems = [];
  const apps = readInstalledBlocks({ results: [installation(DEMO)] }, { origin, onProblem: (m) => problems.push(m) });
  assert.deepEqual(problems, []);
  assert.deepEqual(apps, [{
    app: 'block_demo', name: 'Block Demo',
    script: `${ORIGIN}/embed.js?v=20273dda67cd`, integrity: INTEGRITY, connect: [], img: [],
    blocks: [
      { id: 'banner', label: 'Demo banner', props: [{ id: 'message', type: 'text', label: 'Message', default: 'Hello' }] },
      { id: 'card', label: 'Demo card', pages: ['home', 'content'], placements: ['section', 'inline'], component: 'Card' },
    ],
    frame: ORIGIN, appId: APP_ID, icon: 'https://cdn.swell.store/swell-apps/icon.png',
  }]);
  assert.equal(hasScriptBlocks(apps[0]), true);
  assert.deepEqual(apps[0].blocks.map(isComponentBlock), [false, true]);
});

test('readInstalledBlocks skips uninstalled, inactive and undeclared installations, and leaves a broken declaration out whole', () => {
  const problems = [];
  const apps = readInstalledBlocks({ results: [
    installation(DEMO, { uninstalled: true }),
    installation(DEMO, { active: false }),
    installation(undefined),
    installation({ ...DEMO, blocks: [...DEMO.blocks, { id: 'x', label: 'X', extra: 1 }] }),
    installation({ ...DEMO, script: 'https://elsewhere.test/embed.js' }),
    installation({ ...DEMO, colour: 'red' }),
  ] }, { origin, onProblem: (m) => problems.push(m) });
  assert.deepEqual(apps, []);
  assert.deepEqual(problems, [
    'the installed app "block_demo"\'s storefront.embeds (block_demo).blocks[2] must be {id: [a-z0-9_]{1,40}, label, description?, icon?, render?, component?, pages?, placements?, position?, props?, sample?}; left out',
    'the installed app "block_demo"\'s storefront.embeds.script must be a frontend:// link on the app\'s frontend; left out',
    'the installed app "block_demo"\'s storefront.embeds must be {version?, script?, integrity?, connect?, img?, blocks}; left out',
  ]);
});

test('readInstalledBlocks keeps script blocks of an installation without an app record id, and leaves its component blocks out', () => {
  const problems = [];
  const [app] = readInstalledBlocks({ results: [installation(DEMO, { app_id: undefined })] }, { origin, onProblem: (m) => problems.push(m) });
  assert.deepEqual(app.blocks.map((b) => b.id), ['banner']);
  assert.equal(app.frame, undefined);
  assert.match(problems[0], /blocks card render as components, which only an installed app's declaration can offer; left out$/);
});

test('readInstalledBlocks reads at most BLOCK_LIMITS.apps apps, each app once', () => {
  const problems = [];
  const many = Array.from({ length: BLOCK_LIMITS.apps + 2 }, (_, i) => installation(DEMO, { id: `${i}`.padStart(24, 'a'), app_private_id: `_app_${i}` }));
  assert.equal(readInstalledBlocks({ results: many }, { origin, onProblem: (m) => problems.push(m) }).length, BLOCK_LIMITS.apps);
  assert.match(problems.at(-1), /more than 10 installed apps declare app embeds/);
  const twice = readInstalledBlocks({ results: [installation(DEMO), installation(DEMO, { id: 'b'.repeat(24) })] }, { origin, onProblem: (m) => problems.push(m) });
  assert.equal(twice.length, 1);
  assert.match(problems.at(-1), /\.app block_demo is listed twice; left out$/);
});

test('readAppBlocks refuses each broken rule, naming where', () => {
  const entry = (over) => ({ app: 'demo', name: 'Demo', script: 'https://demo.test/embed.js', blocks: [{ id: 'b', label: 'B' }], ...over });
  const problem = (over) => {
    const r = readAppBlocks(entry(over), { at: 'x' });
    assert.equal(r.ok, false);
    return r.problem;
  };
  assert.equal(problem({ version: 2 }), 'x.version 2 is not one this storefront reads (1)');
  assert.equal(problem({ app: 'Demo' }), 'x.app must match [a-z0-9_-]{1,40}');
  assert.equal(problem({ script: 'http://demo.test/embed.js' }), 'x (demo).script must be an https URL in normal form');
  assert.equal(problem({ script: 'https://demo.test/a b.js' }), 'x (demo).script must be an https URL in normal form');
  assert.equal(problem({ integrity: 'sha384-short' }), 'x (demo).integrity must be sha256-, sha384- or sha512-<base64>');
  assert.equal(problem({ connect: ['http://api.test'] }), 'x (demo).connect must be a list of at most 10 https origins');
  assert.equal(problem({ blocks: [] }), 'x (demo).blocks must be a non-empty list');
  assert.equal(problem({ script: undefined }), 'x (demo).script is required for its script blocks');
  assert.equal(problem({ blocks: [{ id: 'b', label: 'B', pages: ['checkout'] }] }), 'x (demo).blocks[0] (b).pages must be a non-empty list of home, product, category, category_list, search, cart, content, blog, blog_post, account, not_found, each once');
  assert.equal(problem({ blocks: [{ id: 'b', label: 'B', placements: ['inline', 'inline'] }] }), 'x (demo).blocks[0] (b).placements must be a non-empty list of section, inline, each once');
  assert.equal(problem({ blocks: [{ id: 'b', label: 'B', props: [{ id: 'n', type: 'number', label: 'N', min: 5, max: 1 }] }] }), 'x (demo).blocks[0] (b).props[0] (n).min and max are numbers (min at most max) of a number prop');
  assert.equal(problem({ blocks: [{ id: 'b', label: 'B', props: [{ id: 's', type: 'select', label: 'S', options: [{ value: 'a', label: 'A' }], default: 'z' }] }] }), 'x (demo).blocks[0] (b).props[0] (s).default must be a value of its type');
  assert.equal(problem({ blocks: [{ id: 'b', label: 'B' }, { id: 'b', label: 'Again' }] }), 'x (demo).blocks[1].id b is listed twice');
  const picker = (prop) => problem({ blocks: [{ id: 'b', label: 'B', props: [prop] }] });
  const own = "names one of the app's own collections (^[a-z][a-z0-9_-]{0,63}$, not a standard model's name such as products), on a record or records prop only";
  const most = 'max is the most records a list picker takes, an integer from 1 to 50; a picker has no min';
  assert.equal(picker({ id: 'r', type: 'records', label: 'R' }), `x (demo).blocks[0] (b).props[0] (r).collection ${own}`);
  assert.equal(picker({ id: 'r', type: 'records', label: 'R', collection: 'apps/other/x' }), `x (demo).blocks[0] (b).props[0] (r).collection ${own}`);
  assert.equal(picker({ id: 'r', type: 'record', label: 'R', collection: 'accounts' }), `x (demo).blocks[0] (b).props[0] (r).collection ${own}`);
  // Swell answers apps/<app>/<name> with the store's own records for these too
  for (const name of ['events', 'notifications', 'settings', 'webhooks', 'pages', 'blogs', 'content_pages', 'content_blogs', 'content_blog-categories']) {
    assert.equal(picker({ id: 'r', type: 'records', label: 'R', collection: name }), `x (demo).blocks[0] (b).props[0] (r).collection ${own}`, name);
  }
  assert.equal(picker({ id: 'p', type: 'products', label: 'P', collection: 'x' }), `x (demo).blocks[0] (b).props[0] (p).collection ${own}`);
  assert.equal(picker({ id: 'p', type: 'products', label: 'P', max: 51 }), `x (demo).blocks[0] (b).props[0] (p).${most}`);
  assert.equal(picker({ id: 'p', type: 'product', label: 'P', max: 2 }), `x (demo).blocks[0] (b).props[0] (p).${most}`);
  assert.equal(picker({ id: 'p', type: 'product', label: 'P', default: 'x' }), "x (demo).blocks[0] (b).props[0] (p).default isn't allowed on a record picker");
  assert.equal(picker({ id: 't', type: 'text', label: 'T', collection: 'x' }), "x (demo).blocks[0] (b).props[0] (t).collection is a record or records prop's");
  assert.equal(problem({ blocks: [{ id: 'b', label: 'B', component: 'Card' }] }), 'x (demo).blocks[0] (b).component names a component (^[A-Za-z0-9_-]{1,64}$) of a block whose render is "component", and only of one');
});

test('readAppBlocks keeps a valid entry: labels cleaned, origins once, select options and number bounds', () => {
  const r = readAppBlocks({
    app: 'demo', name: '  Demo\napp ', script: 'https://demo.test/embed.js?v=1', connect: ['https://api.test', 'https://api.test'], img: ['data:'],
    blocks: [{ id: 'b', label: 'B', props: [
      { id: 'layout', type: 'select', label: 'Layout', default: 'grid', options: [{ value: 'grid', label: 'Grid' }, { value: 'list', label: 'List' }] },
      { id: 'limit', type: 'number', label: 'Limit', min: 1, max: 24, default: 6 },
    ] }],
  });
  assert.equal(r.ok, true);
  assert.equal(r.app.name, 'Demo app');
  assert.deepEqual(r.app.connect, ['https://api.test']);
  assert.deepEqual(r.app.img, ['data:']);
  assert.equal(r.app.blocks[0].props.length, 2);
});

test('readAppBlocks keeps record pickers: a list picker\'s max (10 when unset), a records picker\'s collection, no default', () => {
  const r = readAppBlocks({
    app: 'demo', name: 'Demo', script: 'https://demo.test/embed.js',
    blocks: [{ id: 'b', label: 'B', props: [
      { id: 'product', type: 'product', label: 'Product' },
      { id: 'products', type: 'products', label: 'Products' },
      { id: 'categories', type: 'categories', label: 'Categories', max: 3 },
      { id: 'packages', type: 'records', label: 'Packages', collection: 'packages', max: 50 },
      { id: 'pkg', type: 'record', label: 'Package', collection: 'packages' },
    ] }],
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.app.blocks[0].props, [
    { id: 'product', type: 'product', label: 'Product' },
    { id: 'products', type: 'products', label: 'Products', max: 10 },
    { id: 'categories', type: 'categories', label: 'Categories', max: 3 },
    { id: 'packages', type: 'records', label: 'Packages', max: 50, collection: 'packages' },
    { id: 'pkg', type: 'record', label: 'Package', collection: 'packages' },
  ]);
});

test('readAppBlocks keeps localized: false on a text or textarea prop, and refuses it elsewhere', () => {
  const read = (props) => readAppBlocks({ app: 'demo', name: 'Demo', script: 'https://demo.test/embed.js', blocks: [{ id: 'b', label: 'B', props }] }, { at: 'x' });
  const r = read([
    { id: 'code', type: 'text', label: 'Code', localized: false },
    { id: 'terms', type: 'textarea', label: 'Terms', localized: false },
    { id: 'title', type: 'text', label: 'Title', localized: true },
  ]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.app.blocks[0].props, [
    { id: 'code', type: 'text', label: 'Code', localized: false },
    { id: 'terms', type: 'textarea', label: 'Terms', localized: false },
    { id: 'title', type: 'text', label: 'Title' },
  ]);
  const problem = (prop) => {
    const r = read([{ id: 'p', type: 'text', label: 'P', ...prop }]);
    assert.equal(r.ok, false);
    return r.problem.replace('x (demo).blocks[0] (b).props[0] ', '');
  };
  const why = '(p).localized must be false (or true, the default), of a text or textarea prop only';
  assert.equal(problem({ localized: 'no' }), why);
  assert.equal(problem({ type: 'url', localized: false }), why);
  assert.equal(problem({ type: 'page', localized: false }), why);
  assert.equal(problem({ type: 'products', localized: false }), why);
});

test('readAppBlocks keeps page props: from the app or the store (store when unset), no default', () => {
  const read = (props) => readAppBlocks({ app: 'demo', name: 'Demo', script: 'https://demo.test/embed.js', blocks: [{ id: 'b', label: 'B', props }] }, { at: 'x' });
  const r = read([
    { id: 'invoices_page', type: 'page', label: 'Open invoices page', description: 'Leave empty for the app\'s own page.', from: 'app' },
    { id: 'link', type: 'page', label: 'Link', from: 'store' },
    { id: 'more', type: 'page', label: 'More' },
  ]);
  assert.equal(r.ok, true);
  assert.deepEqual(r.app.blocks[0].props, [
    { id: 'invoices_page', type: 'page', label: 'Open invoices page', description: 'Leave empty for the app\'s own page.', from: 'app' },
    { id: 'link', type: 'page', label: 'Link', from: 'store' },
    { id: 'more', type: 'page', label: 'More', from: 'store' },
  ]);
  const problem = (prop) => {
    const r = read([{ id: 'p', type: 'page', label: 'P', ...prop }]);
    assert.equal(r.ok, false);
    return r.problem.replace('x (demo).blocks[0] (b).props[0] ', '');
  };
  assert.equal(problem({ from: 'theme' }), '(p).from must be app or store, of a page prop only');
  assert.equal(problem({ type: 'text', from: 'app' }), '(p).from must be app or store, of a page prop only');
  assert.equal(problem({ type: 'products', from: 'store' }), '(p).from must be app or store, of a page prop only');
  assert.equal(problem({ default: '/wholesale/invoices' }), '(p).default isn\'t allowed on a page prop');
  assert.equal(problem({ collection: 'invoices' }), '(p).collection is a record or records prop\'s');
  assert.equal(problem({ max: 1 }), '(p).min and max are numbers (min at most max) of a number prop');
  assert.equal(problem({ options: [{ value: '/', label: 'Home' }] }), '(p).options are a select prop\'s');
  assert.equal(problem({ type: 'color' }), '(p).type must be text, textarea, url, number, boolean, select, page, product, products, category, categories, record or records');
});

test('readAppBlocks keeps a block\'s position, and leaves out one that breaks its rules but keeps the block', () => {
  const read = (block) => {
    const problems = [];
    const r = readAppBlocks({ app: 'demo', name: 'Demo', script: 'https://demo.test/embed.js', blocks: [{ id: 'b', label: 'B', ...block }] }, { at: 'x', onProblem: (m) => problems.push(m) });
    assert.equal(r.ok, true);
    return [r.app.blocks[0].position, problems];
  };
  assert.deepEqual(read({ pages: ['product'], position: { page: 'product', after: 'product_details' } }), [{ page: 'product', after: 'product_details' }, []]);
  assert.deepEqual(read({ position: { page: 'cart', before: 'cart_items' } }), [{ page: 'cart', before: 'cart_items' }, []]);
  assert.deepEqual(read({ placements: ['inline'], position: { page: 'product', section: 'product_details' } }), [{ page: 'product', section: 'product_details' }, []]);
  const dropped = (position, why, over = {}) => assert.deepEqual(read({ ...over, position }), [undefined, [`x (demo).blocks[0] (b).position ${why}; left out`]], JSON.stringify(position));
  dropped('product', 'must be {page, after?, before?, section?}');
  dropped({ page: 'product', slot: 'main' }, 'must be {page, after?, before?, section?}');
  dropped({ page: 'account' }, 'page must be a page type the block goes on');
  dropped({ page: 'cart' }, 'page must be a page type the block goes on', { pages: ['product'] });
  dropped({ page: 'home', after: 'Hero' }, 'after must be a type name (^[a-z][a-z0-9_]{0,39}$)');
  dropped({ page: 'home', before: 'hero-banner' }, 'before must be a type name (^[a-z][a-z0-9_]{0,39}$)');
  dropped({ page: 'home', after: 'hero', before: 'footer' }, 'sets after or before, not both');
  const inline = 'section names the section type an inline block goes inside, and is required when it is inline only';
  dropped({ page: 'home', section: 'hero' }, inline);
  dropped({ page: 'home' }, inline, { placements: ['inline'] });
});

test('readAppBlocks keeps a block\'s sample, and leaves out one that breaks its rules but keeps the block', () => {
  const read = (sample) => {
    const problems = [];
    const r = readAppBlocks({ app: 'demo', name: 'Demo', script: 'https://demo.test/embed.js', blocks: [{ id: 'b', label: 'B', sample }] }, { at: 'x', onProblem: (m) => problems.push(m) });
    assert.equal(r.ok, true);
    return [r.app.blocks[0].sample, problems];
  };
  const CDN = 'https://cdn.swell.store/swell-apps/terms.png';
  assert.deepEqual(read({ source: 'terms', image: CDN, height: 320 }), [{ source: 'terms', image: CDN, height: 320 }, []]);
  assert.deepEqual(read({ data: { terms: 'Net 30' }, height: 40 }), [{ data: { terms: 'Net 30' }, height: 40 }, []]);
  assert.deepEqual(read({ data: null }), [{ data: null }, []]);
  // a frontend:// image is the declaration's file before push uploads it: accepted, not shown
  assert.deepEqual(read({ source: 'terms', image: 'frontend://previews/terms.webp', height: 1200 }), [{ source: 'terms', height: 1200 }, []]);
  const dropped = (sample, why) => assert.deepEqual(read(sample), [undefined, [`x (demo).blocks[0] (b).sample ${why}; left out`]], JSON.stringify(sample));
  dropped('terms', 'must be {source | data, image?, height?}');
  dropped({ source: 'terms', alt: 'Terms' }, 'must be {source | data, image?, height?}');
  dropped({}, 'must have exactly one of source and data');
  dropped({ source: 'terms', data: {} }, 'must have exactly one of source and data');
  dropped({ source: 'Terms' }, 'source must name one of the app\'s storefront.data sources');
  dropped({ data: { x: 'y'.repeat(BLOCK_LIMITS.sampleData) } }, `data must be JSON of at most ${BLOCK_LIMITS.sampleData} bytes`);
  const image = 'image must be a frontend:// PNG, WebP or JPEG file, or its address on Swell\'s CDN';
  dropped({ data: {}, image: 'https://example.com/terms.png' }, image);
  dropped({ data: {}, image: 'frontend://previews/terms.gif' }, image);
  for (const height of [39, 1201, 320.5, '320']) dropped({ data: {}, height }, 'height must be a whole number of pixels from 40 to 1200');
});

test('readInstalledBlocks keeps a block\'s sample', () => {
  const sample = { source: 'banner', image: 'https://cdn.swell.store/swell-apps/banner.png' };
  const [app] = readInstalledBlocks({ results: [installation({ ...DEMO, blocks: [{ ...DEMO.blocks[0], sample }, DEMO.blocks[1]] })] }, { origin });
  assert.deepEqual(app.blocks[0].sample, sample);
  assert.equal(app.blocks[1].sample, undefined);
});

test('appFrontendOrigin is the installation origin on the store\'s domain, and nothing for another host', () => {
  assert.equal(origin(INSTALL), ORIGIN);
  assert.equal(appFrontendOrigin('http://localhost:3000/admin', 'shop', INSTALL), `https://shop--${INSTALL}--app.swell.test`);
  assert.equal(appFrontendOrigin('https://other.swell.store/admin', 'shop', INSTALL), null);
  assert.equal(appFrontendOrigin('https://shop.swell.store/admin', 'shop', 'not-an-id'), null);
  assert.equal(appFrontendOrigin('not a url', 'shop', INSTALL), null);
});

test('blockAllowedOn and blockCspSources', () => {
  assert.equal(blockAllowedOn({}, 'home'), true);
  assert.equal(blockAllowedOn({}, 'account'), false);
  assert.equal(blockAllowedOn({ pages: ['account'] }, 'account'), true);
  assert.equal(blockAllowedOn({ pages: ['product'] }, 'home'), false);
  assert.equal(blockPlacedAs({}, 'section'), true);
  assert.equal(blockPlacedAs({}, 'inline'), false);
  assert.equal(blockPlacedAs({ placements: ['inline'] }, 'section'), false);
  assert.equal(blockPlacedAs({ placements: ['section', 'inline'] }, 'inline'), true);
  const [app] = readInstalledBlocks({ results: [installation({ ...DEMO, connect: ['https://api.test'], img: ['data:'] })] }, { origin });
  assert.deepEqual(blockCspSources([app, app], [app]), {
    scriptSrc: [`${ORIGIN}/embed.js`], connectSrc: ['https://api.test'], imgSrc: ['data:'], frameSrc: [ORIGIN],
  });
  assert.deepEqual(blockCspSources([], []), { scriptSrc: [], connectSrc: [], imgSrc: [], frameSrc: [] });
});

test('fillBlockDefaults fills each unset prop with its default and keeps set values, empty and false too', () => {
  const block = {
    props: [
      { id: 'message', type: 'text', label: 'Message', default: 'Hello' },
      { id: 'count', type: 'number', label: 'Count', default: 3 },
      { id: 'show_heading', type: 'boolean', label: 'Show heading', default: true },
      { id: 'note', type: 'text', label: 'Note' },
      { id: 'products', type: 'products', label: 'Products' },
      { id: 'page', type: 'page', label: 'Page' },
    ],
  };
  assert.deepEqual(fillBlockDefaults(block), { message: 'Hello', count: 3, show_heading: true });
  const set = { message: '', count: 0, show_heading: false, products: ['p1'], other: 'kept' };
  assert.deepEqual(fillBlockDefaults(block, set), set);
  assert.deepEqual(fillBlockDefaults(block, { count: 5 }), { message: 'Hello', count: 5, show_heading: true });
  assert.deepEqual(fillBlockDefaults({}, { a: 1 }), { a: 1 });
  const props = { count: 5 };
  fillBlockDefaults(block, props);
  assert.deepEqual(props, { count: 5 });
});

// ---- In the page ----

function page(t, html = '') {
  const win = new Window({ url: 'https://shop.test/products/a' });
  t.after(() => win.happyDOM.close());
  win.document.body.innerHTML = html;
  return win;
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const STOREFRONT = { storeId: STORE, storefrontId: 'Wf0afvjR', mode: 'preview' };
const block = (props = '{"message":"Hi"}', id = 'block_demo/banner', attr = 'data-app-block') => `<div class="swell-app-block" ${attr}="${id}" data-app-props='${props}'><p>fallback</p></div>`;

test('the registry takes an app\'s earlier push, mounts its blocks once with their context, and cleans up when they leave', async (t) => {
  const win = page(t, block());
  const calls = [];
  win.SwellAppBlocks = [{ app: 'block_demo', blocks: { banner: { mount(el, context) { calls.push(['mount', el.getAttribute('data-app-block'), context]); return () => calls.push(['cleanup']); } } } }];
  const stop = startBlockRegistry({ apps: ['block_demo'], storefront: STOREFRONT, document: win.document });
  t.after(stop);
  const { onPageChange, ...context } = calls[0][2];
  assert.equal(typeof onPageChange, 'function');
  assert.deepEqual([calls[0].slice(0, 2), context], [['mount', 'block_demo/banner'], { props: { message: 'Hi' }, app: 'block_demo', block: 'banner', storefront: STOREFRONT, proxy: '/.swell/apps/block_demo' }]);
  // a block added later (a cart drawer) mounts; the page scanning again mounts nothing twice
  win.document.body.insertAdjacentHTML('beforeend', block('{"message":"Drawer"}'));
  await flush();
  assert.deepEqual(calls.map((c) => c[0]), ['mount', 'mount']);
  assert.equal(calls[1][2].props.message, 'Drawer');
  win.document.body.firstElementChild.remove();
  await flush();
  assert.deepEqual(calls.map((c) => c[0]), ['mount', 'mount', 'cleanup']);
});

test('the registry mounts a block again when its props change, and ignores apps the page did not load and second registrations', async (t) => {
  const win = page(t, block() + block('{}', 'other/banner'));
  const mounts = [];
  const stop = startBlockRegistry({ apps: ['block_demo'], storefront: STOREFRONT, document: win.document });
  t.after(stop);
  win.SwellAppBlocks.push(
    { app: 'block_demo', blocks: { banner: { mount: (el, c) => { mounts.push(c.props.message); return () => mounts.push('cleanup'); } } } },
    { app: 'block_demo', blocks: { banner: { mount: () => mounts.push('second') } } },
    { app: 'other', blocks: { banner: { mount: () => mounts.push('other') } } },
  );
  assert.deepEqual(mounts, ['Hi']);
  win.document.querySelector('[data-app-block="block_demo/banner"]').setAttribute('data-app-props', '{"message":"Changed"}');
  await flush();
  assert.deepEqual(mounts, ['Hi', 'cleanup', 'Changed']);
  stop();
  assert.deepEqual(mounts, ['Hi', 'cleanup', 'Changed', 'cleanup']);
});

test('the registry reads another id attribute, and skips props that are not a JSON object and mounts that throw', async (t) => {
  const win = page(t, block('{"a":1}', 'block_demo/banner', 'data-app-embed') + block('[1]', 'block_demo/banner', 'data-app-embed') + block('{"b":2}', 'block_demo/boom', 'data-app-embed'));
  const mounts = [];
  const errors = [];
  const original = console.error;
  console.error = (e) => errors.push(String(e));
  t.after(() => { console.error = original; });
  t.after(startBlockRegistry({ apps: ['block_demo'], storefront: STOREFRONT, attribute: 'data-app-embed', document: win.document }));
  win.SwellAppBlocks.push({ app: 'block_demo', blocks: { banner: { mount: (el, c) => mounts.push(c.props) }, boom: { mount: () => { throw new Error('boom'); } } } });
  assert.deepEqual(mounts, [{ a: 1 }]);
  assert.deepEqual(errors, ['Error: boom']);
});

test('the registry tells each mount its page: one for the page, or a cart drawer\'s own from a function of the element', async (t) => {
  const win = page(t, block() + `<aside data-drawer>${block('{"message":"Drawer"}')}</aside>`);
  const pages = [];
  const product = { type: 'product', id: '64f1c0de0000000000000001' };
  const stop = startBlockRegistry({ apps: ['block_demo'], storefront: STOREFRONT, document: win.document, page: product });
  win.SwellAppBlocks.push({ app: 'block_demo', blocks: { banner: { mount: (el, c) => pages.push(c.page) } } });
  assert.deepEqual(pages, [product, product]);
  stop();
  pages.length = 0;
  const win2 = page(t, block() + `<aside data-drawer>${block('{"message":"Drawer"}')}</aside>`);
  t.after(startBlockRegistry({
    apps: ['block_demo'], storefront: STOREFRONT, document: win2.document,
    page: (el) => (el.closest('[data-drawer]') ? { type: 'cart' } : product),
  }));
  win2.SwellAppBlocks.push({ app: 'block_demo', blocks: { banner: { mount: (el, c) => pages.push(c.page) } } });
  assert.deepEqual(pages, [product, { type: 'cart' }]);
});

test('startComponentBlocks frames each component block with its props, the storefront and the theme tokens, and unmounts it when it leaves', async (t) => {
  const nativeFetch = globalThis.fetch;
  const lists = [];
  globalThis.fetch = async (url) => {
    lists.push(String(url));
    return Response.json({ settings: {}, components: [{ name: 'Card', src: `${ORIGIN}/.swell/components/Card?v=1` }] });
  };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = page(t, `<div style="--swell-color-accent: #b4532a; --swell-radius: 12px">${block('{"title":"Hi"}', 'block_demo/card')}${block('{}', 'block_demo/banner')}</div>`);
  const tokens = [];
  const stop = startComponentBlocks({
    storeId: STORE, publicKey: 'host', url: 'https://shop.test/__site/components',
    getToken: async (app) => { tokens.push(app); return { token: 't', expires: Date.now() / 1000 + 600 }; },
    blocks: { 'block_demo/card': { component: 'Card', title: 'Demo card' } }, storefront: STOREFRONT, document: win.document,
  });
  t.after(stop);
  await flush();
  assert.deepEqual(lists, ['https://shop.test/__site/components/api/apps/block_demo/components']);
  const frames = [...win.document.querySelectorAll('iframe')];
  assert.equal(frames.length, 1, 'the script block is left to the registry');
  assert.equal(new URL(frames[0].src).pathname, '/.swell/components/Card');
  assert.equal(frames[0].title, 'Demo card');
  assert.equal(frames[0].closest('.swell-app-frame').parentElement.getAttribute('data-app-block'), 'block_demo/card');
  win.document.querySelector('[data-app-block="block_demo/card"]').remove();
  await flush();
  assert.equal(win.document.querySelectorAll('iframe').length, 0);
});

test('startComponentBlocks passes each block its page as context.page, from the option or a function of the element', async (t) => {
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ settings: {}, components: [{ name: 'Card', src: `${ORIGIN}/.swell/components/Card?v=1` }] });
  t.after(() => { globalThis.fetch = nativeFetch; });
  const product = { type: 'product', id: '6af7ca9ff010af00114f4200' };
  const contextOf = async (win) => {
    const pages = [];
    for (const iframe of win.document.querySelectorAll('iframe')) {
      const channel = new URL(iframe.src).searchParams.get('channel');
      const sent = [];
      const frameWindow = { postMessage(data) { sent.push(unwrap(structuredClone(data), channel)); } };
      Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
      win.dispatchEvent(new win.MessageEvent('message', { data: wrap(channel, { type: 'hello' }), origin: ORIGIN, source: frameWindow }));
      await flush();
      pages.push(sent[0].props.context.page);
    }
    return pages;
  };
  const start = (win, page) => t.after(startComponentBlocks({
    storeId: STORE, publicKey: 'host', url: 'https://shop.test/__site/components', getToken: async () => ({ token: 't', expires: Date.now() / 1000 + 600 }),
    blocks: { 'block_demo/card': { component: 'Card', title: 'Demo card' } }, storefront: STOREFRONT, document: win.document, ...(page ? { page } : {}),
  }));

  const card = block('{}', 'block_demo/card');
  const win = page(t, `${card}<aside data-drawer>${card}</aside>`);
  start(win, (el) => (el.closest('[data-drawer]') ? { type: 'cart' } : product));
  await flush();
  assert.deepEqual(await contextOf(win), [product, { type: 'cart' }]);

  const plain = page(t, card);
  start(plain, product);
  await flush();
  assert.deepEqual(await contextOf(plain), [product]);

  const none = page(t, card);
  start(none);
  await flush();
  assert.deepEqual(await contextOf(none), [undefined], 'no page option: no page in the context');
});

// ---- A component block that can't start ----

// Its frames, with the app's list answered by `list()`; attempts counts the times the block was mounted. A restart without a
// pause never leaves the microtask queue once the list is known, so past 50 attempts the document refuses to make a frame.
async function failing(t, list, { html = block('{}', 'block_demo/card'), options = {} } = {}) {
  const nativeFetch = globalThis.fetch;
  const asked = { lists: 0, attempts: 0 };
  globalThis.fetch = async () => { asked.lists++; return list(); };
  t.after(() => { globalThis.fetch = nativeFetch; });
  const win = page(t, html);
  const create = win.document.createElement.bind(win.document);
  win.document.createElement = (name) => {
    if (name === 'div' && ++asked.attempts > 50) throw new Error('restarted without a pause');
    return create(name);
  };
  const flush = () => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stop = startComponentBlocks({
    storeId: STORE, publicKey: 'host', url: 'https://shop.test/__site/components', getToken: async () => ({ token: 't', expires: Date.now() / 1000 + 600 }),
    blocks: { 'block_demo/card': { component: 'Card', title: 'Demo card' } }, storefront: STOREFRONT, document: win.document, ...options,
  });
  t.after(stop);
  await flush();
  const wait = async (seconds) => { t.mock.timers.tick(seconds * 1000); await flush(); };
  const element = () => win.document.querySelector('[data-app-block="block_demo/card"]');
  const frame = () => win.document.querySelector('iframe');
  // the frame says something to its host, as its component would
  const say = async (...messages) => {
    const iframe = frame();
    const channel = new URL(iframe.src).searchParams.get('channel');
    const frameWindow = iframe.said ??= { sent: [], postMessage(data) { this.sent.push(unwrap(structuredClone(data), channel)); } };
    Object.defineProperty(iframe, 'contentWindow', { value: frameWindow, configurable: true });
    for (const message of messages) {
      win.dispatchEvent(new win.MessageEvent('message', { data: wrap(channel, message), origin: ORIGIN, source: frameWindow }));
      await flush();
    }
    return frameWindow.sent;
  };
  return { win, asked, wait, element, frame, say, flush, stop };
}
const CARDS = () => Response.json({ settings: {}, components: [{ name: 'Card', src: `${ORIGIN}/.swell/components/Card?v=1` }] });

test('a component block that can\'t start is tried again after 5, 20, 80 and 320 seconds, then no more: its component is gone, or the list can\'t be read', async (t) => {
  for (const [name, list] of [
    ['gone', () => Response.json({ settings: {}, components: [] })],
    ['unreadable', () => new Response('', { status: 500 })],
  ]) {
    await t.test(name, async (t) => {
      const { asked, wait, element, win } = await failing(t, list);
      assert.equal(asked.attempts, 1, 'once, not in a loop');
      assert.equal(element().textContent, 'fallback');
      const tries = [];
      for (const seconds of [4, 1, 19, 1, 79, 1, 319, 1, 86400]) {
        await wait(seconds);
        tries.push(asked.attempts);
      }
      assert.deepEqual(tries, [1, 2, 2, 3, 3, 4, 4, 5, 5]);
      assert.equal(asked.lists, 5, 'the list is read again each time');
      // the page still changes, and nothing brings it back
      win.document.body.insertAdjacentHTML('beforeend', '<p>More</p>');
      await wait(1);
      assert.equal(asked.attempts, 5);
    });
  }
});

test('a component missing while its app updates shows on a later try, once the app\'s list has it', async (t) => {
  let updated = false;
  const { wait, element, say } = await failing(t, () => (updated ? CARDS() : Response.json({ settings: {}, components: [] })));
  updated = true;
  await wait(5);
  await say({ type: 'hello', themes: true }, { type: 'ready' });
  assert.ok(element().hasAttribute('data-app-frame-ready'));
});

test('a component block whose frame loads and then fails waits too, and shows when a later try works', async (t) => {
  const { asked, wait, element, frame, say } = await failing(t, CARDS);
  const broken = async () => {
    await say({ type: 'hello', themes: true }, { type: 'error', message: 'Component not found' });
  };
  await broken();
  assert.deepEqual([asked.attempts, frame()], [1, null]);
  await wait(5);
  assert.ok(frame(), 'tried again after 5 seconds');
  await broken();
  await wait(19);
  assert.equal(frame(), null, 'and then after 20');
  await wait(1);
  await say({ type: 'hello', themes: true }, { type: 'ready' });
  assert.ok(element().hasAttribute('data-app-frame-ready'));
  // an error after it rendered leaves it in place
  await say({ type: 'error', message: 'late' });
  await wait(1000);
  assert.deepEqual([asked.attempts, element().hasAttribute('data-app-frame-ready')], [3, true]);
});

test('a waiting component block starts at once with new props, and stays with its host\'s own pause', async (t) => {
  const { asked, wait, element } = await failing(t, () => Response.json({ settings: {}, components: [] }));
  element().setAttribute('data-app-props', '{"a":1}');
  await wait(0);
  assert.equal(asked.attempts, 2);
  // a host that holds a failed block itself takes the props away and puts them back after its own pause
  for (const [seconds, attempts] of [[5.01, 3], [20.01, 4], [80.01, 5], [320.01, 6]]) {
    element().removeAttribute('data-app-props');
    await wait(seconds);
    assert.equal(asked.attempts, attempts - 1, 'nothing while it is held');
    element().setAttribute('data-app-props', '{"a":1}');
    await wait(0);
    assert.equal(asked.attempts, attempts);
  }
});

test('a component block gets the storefront\'s language, and the theme its host names', async (t) => {
  const props = async (t, options) => {
    const { say } = await failing(t, CARDS, { options });
    return (await say({ type: 'hello', themes: true }))[0].props;
  };
  await t.test('named', async (t) => {
    const { locale, theme } = await props(t, { storefront: { ...STOREFRONT, locale: 'es' }, theme: (el) => (el.closest('body') ? 'dark' : 'light') });
    assert.deepEqual([locale, theme], ['es', 'dark']);
  });
  await t.test('not named', async (t) => {
    const { locale, theme } = await props(t, {});
    assert.deepEqual([locale, theme], ['en', 'light']);
  });
});

// ---- What a shopper picked ----

const PICKED = (size, variant) => ({ type: 'product', id: '6af7ca9ff010af00114f4200', selection: { ...(variant ? { variant_id: variant } : {}), options: [{ id: 'size', value_id: size, name: 'Size', value: size.toUpperCase() }] } });

test('setPage tells each mounted script block its new page, once per change; a block in the drawer, one that left and one that stopped listening hear nothing', async (t) => {
  const win = page(t, `${block()}${block('{"message":"Off"}')}<aside data-drawer>${block('{"message":"Drawer"}')}</aside>`);
  const heard = [];
  const contexts = [];
  const errors = [];
  const original = console.error;
  console.error = (e) => errors.push(String(e));
  t.after(() => { console.error = original; });
  const inPage = (p) => (el) => (el.closest('[data-drawer]') ? { type: 'cart' } : p);
  const stop = startBlockRegistry({ apps: ['block_demo'], storefront: STOREFRONT, document: win.document, page: inPage(PICKED('s', 'v1')) });
  t.after(stop);
  win.SwellAppBlocks.push({ app: 'block_demo', blocks: { banner: { mount(el, context) {
    contexts.push(context);
    context.onPageChange(() => { if (context.props.message === 'Hi') throw new Error('one bad handler'); });
    const off = context.onPageChange((p) => heard.push([context.props.message, p.selection?.options[0].value_id, context.page === p]));
    if (context.props.message === 'Off') off();
  } } } });
  assert.deepEqual(contexts.map((c) => c.page.selection?.variant_id), ['v1', 'v1', undefined]);
  stop.setPage(inPage(PICKED('s', 'v1')));
  assert.deepEqual(heard, [], 'the same choice');
  stop.setPage(inPage(PICKED('m', 'v2')));
  assert.deepEqual(heard, [['Hi', 'm', true]]);
  assert.deepEqual(errors, ['Error: one bad handler']);
  // a block added later starts with the choice as it is now
  win.document.body.insertAdjacentHTML('beforeend', block('{"message":"Late"}'));
  await flush();
  assert.equal(contexts[3].page.selection.variant_id, 'v2');
  win.document.body.firstElementChild.remove();
  await flush();
  stop.setPage(inPage(PICKED('l')));
  assert.deepEqual(heard.slice(1), [['Late', 'l', true]]);
  assert.equal('variant_id' in contexts[3].page.selection, false);
});

test('setPage renders a component block again with its new page: before its frame starts, and after', async (t) => {
  const { stop, say, frame } = await failing(t, CARDS, { options: { page: PICKED('s', 'v1') } });
  stop.setPage(PICKED('m', 'v2'));
  const sent = await say({ type: 'hello', themes: true }, { type: 'ready' });
  assert.equal(sent.length > 0 && sent[0].props.context.page.selection.variant_id, 'v2');
  const before = sent.length;
  stop.setPage(PICKED('m', 'v2'));
  assert.equal(sent.length, before, 'the same choice');
  stop.setPage(PICKED('l', 'v3'));
  const update = sent.slice(before).find((m) => m.type === 'update');
  assert.deepEqual(update.props.context, { storefront: STOREFRONT, tokens: {}, page: PICKED('l', 'v3') });
  assert.ok(frame(), 'the same frame');
});

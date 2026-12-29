import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
const root = process.cwd();
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const output = resolve('.verification');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const packed = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', output], { encoding: 'utf8' }))[0];
for (const path of ['dist/index.js', 'dist/storefront.js', 'dist/components.js', 'dist/index.d.ts', 'dist/index.d.cts', 'dist/storefront.d.ts', 'dist/storefront.d.cts', 'dist/components.d.ts', 'dist/components.d.cts', 'dist/blocks.js', 'dist/blocks.d.ts', 'dist/blocks.d.cts', 'dist/component-frame.html', 'dist/ai.js', 'dist/ai.d.ts', 'dist/ai.d.cts', 'dist/feeds.js', 'dist/feeds.d.ts', 'dist/feeds.d.cts']) {
  assert.ok(packed.files.some(file => file.path === path), `Missing packed file: ${path}; run npm run build first`);
}
assert.ok(!packed.files.some(({ path }) => /(?:^|\/)(?:functions|function-types)(?:\.|\/)/.test(path)), 'Function runtime leaked into packed files');
// The platform serves this page for every component frame: it starts the frame and asks for the bundle itself
const shell = await readFile('dist/component-frame.html', 'utf8');
assert.match(shell, /import \{ startComponentFrame \} from "\/\.swell\/sdk\/components\.js";\s*startComponentFrame\(\);/);
assert.ok(!packed.files.some(({ path }) => path.startsWith('test/') || path.startsWith('experiments/')), 'Experimental code leaked into packed files');
const fixture = await mkdtemp(join(output, 'consumer-'));
// A dependency linked with file: until it is published installs from its packed form, as it will from the registry
const overrides = {};
for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
  if (!spec.startsWith('file:')) continue;
  const local = JSON.parse(execFileSync('npm', ['pack', resolve(spec.slice(5)), '--ignore-scripts', '--json', '--pack-destination', output], { encoding: 'utf8' }))[0];
  overrides[name] = `file:${join(output, local.filename)}`;
}
await writeFile(join(fixture, 'package.json'), JSON.stringify({ private: true, type: 'module', dependencies: {
  '@swell/apps-sdk': `file:${join(output, packed.filename)}`,
  'swell-js': pkg.devDependencies['swell-js'],
}, overrides }));
execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: fixture, stdio: 'inherit' });
// The fixture sits inside the repo: its types must come from the SDK's own dependency, not the repo's node_modules
const appTypes = createRequire(join(fixture, 'node_modules/@swell/apps-sdk/dist/components.js')).resolve('@swell/app-types/package.json');
assert.ok(appTypes.startsWith(join(fixture, 'node_modules')), `@swell/app-types resolved outside the consumer: ${appTypes}`);
const source = await readFile('test/fixtures/consumer.ts', 'utf8');
for (const ext of ['mts', 'cts', 'ts']) await writeFile(join(fixture, `consumer.${ext}`), source);
for (const [mode, file] of [['NodeNext', 'consumer.mts'], ['NodeNext', 'consumer.cts'], ['Bundler', 'consumer.ts']]) {
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck', 'false', '--target', 'ES2022', '--module', mode === 'Bundler' ? 'ESNext' : mode, '--moduleResolution', mode, file], { cwd: fixture, stdio: 'inherit' });
}
await writeFile(join(fixture, 'runtime.cjs'), `const assert = require('node:assert/strict');
const root = require('@swell/apps-sdk');
const storefront = require('@swell/apps-sdk/storefront');
const ai = require('@swell/apps-sdk/ai');
assert.deepEqual(Object.keys(ai).sort(), ['SKILL_TOOL', 'SwellAI', 'createAI']);
const feeds = require('@swell/apps-sdk/feeds');
assert.deepEqual(Object.keys(feeds).sort(), ['createFeed', 'feedChannel', 'readFeedItems', 'readFeedStore', 'toGoogle', 'toMeta', 'toOpenAI']);
const components = require('@swell/apps-sdk/components');
assert.deepEqual(Object.keys(components).sort(), ['BLOCK_TOKENS', 'createComponents', 'startComponentBlocks', 'startComponentFrame']);
const blocks = require('@swell/apps-sdk/blocks');
assert.deepEqual(Object.keys(blocks).sort(), ['BLOCK_LIMITS', 'BLOCK_PAGES', 'BLOCK_PLACEMENTS', 'appFrontendOrigin', 'blockAllowedOn', 'blockCspSources', 'blockPlacedAs', 'fillBlockDefaults', 'hasScriptBlocks', 'isComponentBlock', 'readAppBlocks', 'readInstalledBlocks', 'startBlockRegistry']);
assert.equal(typeof components.createComponents, 'function');
assert.deepEqual(Object.keys(root).sort(), ['SwellBackendAPI', 'SwellError', 'getStorefrontCartSeed', 'getStorefrontCartSummary', 'getStorefrontConfig', 'isStorefrontRequest', 'requireStoreUser', 'verifySwellContext', 'verifySwellWebhook'].sort());
assert.deepEqual(Object.keys(storefront), ['createStorefrontClient']);
assert.equal(typeof storefront.createStorefrontClient, 'function');
assert.throws(() => require('@swell/apps-sdk/functions'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
Promise.all(['@swell/apps-sdk', '@swell/apps-sdk/storefront'].map(s => import(s))).then(async ([esm, sf]) => {
 await assert.rejects(import('@swell/apps-sdk/functions'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
 assert.equal(root.SwellError, esm.SwellError);
 assert.equal(sf.createStorefrontClient, storefront.createStorefrontClient);
 const client = storefront.createStorefrontClient({ storeId: 's', publicKey: 'k' }, { cookies: { get() {} } });
 assert.equal(typeof client.products.list, 'function'); console.log(process.version, 'packed ESM/CJS identity and subpaths pass');
});`);
const nodes = process.env.SDK_TEST_NODES ? process.env.SDK_TEST_NODES.split(':') : [process.execPath];
for (const node of nodes) execFileSync(node, ['runtime.cjs'], { cwd: fixture, stdio: 'inherit' });
await writeFile(join(output, 'package.json'), JSON.stringify({ packed, fixture, nodes, types: ['NodeNext ESM', 'NodeNext CJS', 'Bundler'], implementation: 'single ESM' }, null, 2));
console.log('Packed artifact verified:', join(output, packed.filename));

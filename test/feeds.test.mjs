import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFeed, feedChannel, readFeedItems, readFeedStore, toGoogle, toMeta, toOpenAI } from '../dist/feeds.js';

const store = { currency: 'USD', weightUnit: 'lb' };
const image = url => ({ file: { url } });
const simple = (id, more) => ({
  id, name: `Product ${id}`, description: 'Text', url: `https://shop.test/products/${id}`, price: 20, images: [image(`https://cdn.test/${id}.jpg`)],
  listing: { brand: 'Acme', gtin: '0012345678905' }, ...more,
});
const shirt = () => ({
  id: 'shirt', name: 'Shirt', url: 'https://shop.test/products/shirt', price: 20, images: [image('https://cdn.test/shirt.jpg')], category: { name: 'Tops' },
  description: '<style>p{}</style><p>Soft &amp; light&nbsp;&#8211; 5 &lt; 6</p>\n<ul><li>One</li><li>Two</li></ul>',
  listing: { brand: 'Acme', mpn: 'S-1', gtin: '0012345678905', google_category: '212', age_group: 'adult', gender: 'unisex' },
  attributes: { material: ['Cotton', 'Linen'] }, stock_tracking: true, shipment_weight: 1, shipment_dimensions: { length: 10, width: 8, height: 1, unit: 'in' },
  options: [
    { name: 'Colour', values: [{ id: 'red', name: 'Red' }, { id: 'blue', name: 'Blue', shipment_weight: 0.5 }] },
    { name: 'Scent', values: [{ id: 'oak', name: 'Oak, smoked' }] },
  ],
  variants: { count: 4, results: [
    { id: 'v1', active: true, price: 15, orig_price: 20, stock_level: 3, stock_level_in_locations: 0, option_value_ids: ['red', 'oak'], url: 'https://shop.test/products/shirt?variant=v1', listing: { gtin: '036000291452' }, images: [image('https://cdn.test/red.jpg')] },
    // Stock held only in locations: the product page shows it as out of stock
    { id: 'v2', active: true, price: 23, stock_level: 2, stock_level_in_locations: 2, option_value_ids: ['blue', 'oak'], url: 'https://shop.test/products/shirt?variant=v2' },
    { id: 'v3', active: false, price: 23, option_value_ids: [] }, { id: 'v4', active: true, archived: true, price: 23, option_value_ids: [] },
  ] },
});
const codes = ({ issues }) => issues.map(({ code, severity }) => `${code}:${severity}`);

test('a product with variants is one item for each on sale, as each service takes it', () => {
  const [red, blue, ...others] = readFeedItems(shirt(), store);
  assert.equal(others.length, 0);

  const google = toGoogle(red, { contentLanguage: 'en', feedLabel: 'US' });
  assert.deepEqual(google, { issues: [], data: { offerId: 'v1', contentLanguage: 'en', feedLabel: 'US', productAttributes: {
    title: 'Shirt - Red / Oak, smoked', description: 'Soft & light – 5 < 6\n\n- One\n- Two', link: 'https://shop.test/products/shirt?variant=v1',
    imageLink: 'https://cdn.test/red.jpg', availability: 'IN_STOCK', price: { amountMicros: '20000000', currencyCode: 'USD' },
    salePrice: { amountMicros: '15000000', currencyCode: 'USD' }, brand: 'Acme', gtins: ['036000291452'], condition: 'NEW', googleProductCategory: '212',
    productTypes: ['Tops'], ageGroup: 'ADULT', gender: 'UNISEX', color: 'Red', material: 'Cotton/Linen', itemGroupId: 'shirt',
    variantOptions: [{ name: 'Colour', value: 'Red' }, { name: 'Scent', value: 'Oak, smoked' }], shippingWeight: { value: 1, unit: 'lb' },
    shippingLength: { value: 10, unit: 'in' }, shippingWidth: { value: 8, unit: 'in' }, shippingHeight: { value: 1, unit: 'in' },
  } } });

  // The product's GTIN can't stand for each of its variants, and a value's weight adds to the product's
  const second = toGoogle(blue, { contentLanguage: 'en', feedLabel: 'US' });
  assert.deepEqual(codes(second), ['missing_identifiers:warning']);
  assert.equal(second.data.productAttributes.availability, 'OUT_OF_STOCK');
  assert.deepEqual(second.data.productAttributes.shippingWeight, { value: 1.5, unit: 'lb' });
  assert.equal('gtins' in second.data.productAttributes, false);

  assert.deepEqual(toOpenAI(red, { sellerName: 'Shop', targetCountries: ['US'] }), { issues: [], data: {
    item_id: 'v1', title: 'Shirt - Red / Oak, smoked', description: 'Soft & light – 5 < 6\n\n- One\n- Two', url: 'https://shop.test/products/shirt?variant=v1',
    brand: 'Acme', seller_name: 'Shop', image_url: 'https://cdn.test/red.jpg', availability: 'in_stock', price: '20.00 USD', sale_price: '15.00 USD', target_countries: ['US'],
    group_id: 'shirt', listing_has_variations: true, variant_dict: { colour: 'Red', scent: 'Oak, smoked' }, gtin: '036000291452', condition: 'new',
    product_category: 'Tops', color: 'Red', material: 'Cotton/Linen', gender: 'unisex', age_group: 'adult',
  } });

  assert.deepEqual(toMeta(red), { issues: [], data: {
    id: 'v1', title: 'Shirt - Red / Oak, smoked', description: 'Soft & light – 5 < 6\n\n- One\n- Two', link: 'https://shop.test/products/shirt?variant=v1',
    image: [{ url: 'https://cdn.test/red.jpg' }], availability: 'in stock', condition: 'new', price: '20.00 USD', sale_price: '15.00 USD', brand: 'Acme',
    gtin: '036000291452', google_product_category: '212', product_type: 'Tops', item_group_id: 'shirt', color: 'Red', material: 'Cotton/Linen',
    additional_variant_attribute: 'Scent:Oak smoked', gender: 'unisex', age_group: 'adult', shipping_weight: '1 lb',
  } });
});

test('what a service would refuse is an error on the item, and what weakens it a warning', () => {
  const google = { contentLanguage: 'en', feedLabel: 'US' };
  const check = (more, format = item => toGoogle(item, google)) => codes(format(readFeedItems(simple('p', more), store)[0]));
  assert.deepEqual(check({}), []);
  assert.deepEqual(check({ url: null, images: [], price: null, description: '' }), ['missing_price:error', 'missing_link:error', 'missing_image:error', 'missing_description:warning']);
  assert.deepEqual(check({ price: 0 }), ['missing_price:error']);
  assert.deepEqual(check({ purchase_options: { subscription: { plans: [{ price: 9 }] } } }), ['subscription_only:error']);
  assert.deepEqual(check({ purchase_options: { standard: { price: 20 }, subscription: { plans: [{ price: 9 }] } } }), []);
  assert.deepEqual(check({ stock_preorder: true }), ['missing_availability_date:error']);
  assert.deepEqual(check({ stock_preorder: true }, item => toGoogle(item, { ...google, availabilityDate: '2027-02-01T00:00Z' })), []);
  assert.deepEqual(check({ listing: {} }, item => toMeta(item)), ['missing_brand:error']);
  assert.deepEqual(check({ listing: {} }, item => toOpenAI(item, { sellerName: 'Shop', targetCountries: ['US'], brand: 'Shop' })), []);

  // A long name is cut between words and keeps the variant's values; money has its currency's own decimals
  const long = { ...shirt(), name: 'Word '.repeat(60).trim() };
  const { title } = toMeta(readFeedItems(long, store)[0]).data;
  assert.ok(title.length <= 100 && title.endsWith('Word - Red / Oak, smoked'), title);
  assert.equal(toMeta(readFeedItems(simple('p', { price: 1500 }), { ...store, currency: 'JPY' })[0]).data.price, '1500 JPY');
});

// As much of the Backend API as a feed uses: it answers a refused operation of a batch with { errors }, and merges
// a plain array into the stored one, as the platform does
function backend(products) {
  const listings = new Map(); let count = 0;
  const matches = (record, { id, parent_id: parent, channel, 'items.id': item }) => [[record.id, id], [record.parent_id, parent], [record.channel, channel]].every(([value, wanted]) =>
    wanted === undefined || (wanted.$in ? wanted.$in.includes(value) : wanted.$gt ? value > wanted.$gt : value === wanted)) && (!item || record.items.some(({ id }) => item.$in.includes(id)));
  const update = (stored, data) => { for (const [key, value] of Object.entries(data)) stored[key] = value?.$set ?? (Array.isArray(value) ? [...value, ...stored[key].slice(value.length)] : value); };
  const swell = {
    async get(path, query) {
      if (path === '/:currencies') return { base: 'EUR' };
      if (path === '/settings/shipments') return { weight_unit: 'kg' };
      const all = path === '/products' ? products.filter(product => product.sales_channels?.google !== 'out') : [...listings.values()];
      if (path === '/products') assert.deepEqual(query.$sales_channel, { channel: 'google' });
      return structuredClone({ results: all.filter(record => matches(record, query)).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, query.limit) });
    },
    async post(path, operations) {
      assert.equal(path, '/:batch');
      return operations.map(({ method, url, data }) => {
        const id = url.split('/')[2];
        if (method === 'delete') return listings.delete(id) || null;
        if (method === 'put') { update(listings.get(id), data); return {}; }
        if ([...listings.values()].some(row => row.parent_id === data.parent_id)) return { errors: { channel: { code: 'UNIQUE' } } };
        listings.set(`l${count += 1}`, { id: `l${count}`, ...structuredClone(data) });
        return {};
      });
    },
  };
  const listing = id => [...listings.values()].find(row => row.parent_id === id);
  return { swell, listings, listing };
}
function setup(products, answer = () => undefined) {
  const api = backend(products); const sent = [];
  const feed = createFeed({ swell: api.swell, channel: 'google', store, pageSize: 2, format: item => toMeta(item),
    send: async ({ upsert, remove }) => { sent.push([upsert.map(({ id }) => id), remove]); return answer(upsert); } });
  const all = async () => { let cursor; do { cursor = (await feed.syncPage(cursor)).next; } while (cursor); return sent.splice(0); };
  return { ...api, feed, sent, all };
}

test('a full sync lists the channel and takes down what has left it', async () => {
  const products = [simple('a'), simple('b', { images: [] }), simple('c', { sales_channels: { online_store: 'out' } }), shirt()];
  const { all, listing, listings } = setup(products);
  assert.deepEqual(await all(), [[['a'], []], [['v1', 'v2'], []]]);
  assert.deepEqual([listing('a').status, listing('a').issues], ['pending', []]);
  assert.deepEqual(['b', 'c'].map(id => [listing(id).status, listing(id).items, listing(id).issues.map(({ code }) => code)]),
    [['disapproved', [], ['missing_image']], ['disapproved', [], ['not_in_online_store']]]);

  products[0].sales_channels = { google: 'out' };
  products[3].variants.results[1].active = false;
  assert.deepEqual(await all(), [[['v1'], ['v2']], [[], ['a']]]);
  assert.deepEqual([listing('a'), listing('shirt').items.length, listings.size], [undefined, 1, 3]);
});

test('an event syncs its product, whose items keep what the service said of them until it says otherwise', async () => {
  const products = [simple('a'), shirt()];
  const { feed, sent, listing } = setup(products);
  await feed.syncEvent({ id: 'v1', parent_id: 'shirt' });
  await feed.syncEvent({ id: 'a' });
  const policy = { code: 'policy', message: 'Not allowed', severity: 'error' };
  await feed.saveResults([{ id: 'a', status: 'approved' }, { id: 'v1', status: 'disapproved', issues: [policy] }, { id: 'v2', status: 'approved' }]);
  await feed.syncProducts(['a', 'shirt']);
  assert.equal(listing('a').status, 'approved');
  assert.deepEqual([listing('shirt').status, listing('shirt').issues], ['disapproved', [{ ...policy, source: 'service', item_ids: ['v1'] }]]);

  // An issue goes with its variant
  products[1].variants.results.shift();
  await feed.syncEvent({ id: 'v1', parent_id: 'shirt' });
  assert.deepEqual([listing('shirt').status, listing('shirt').issues, sent.at(-1)], ['approved', [], [['v2'], ['v1']]]);

  // A deleted product's listing may be gone with it, and its variants come as ids alone
  products.shift();
  await feed.syncEvent({ id: 'other' });
  assert.equal(sent.length, 4);
  await feed.syncEvent({ id: 'a', $event: { type: 'product.deleted' } });
  assert.deepEqual([sent.at(-1), listing('a')], [[[], ['a']], undefined]);
  await feed.syncEvent({ id: 'v9', $event: { type: 'product.variant.deleted' } });
  assert.deepEqual(sent.at(-1), [[], ['v9']]);
});

test('two runs at once leave one listing, and a refused write rejects', async () => {
  const { feed, swell, listings } = setup([simple('a')], upsert => upsert.map(({ id }) => ({ id, status: 'approved' })));
  await Promise.all([feed.syncProducts(['a']), feed.syncProducts(['a'])]);
  assert.deepEqual([...listings.values()].map(({ status }) => status), ['approved']);
  swell.post = async () => [{ errors: { status: { code: 'INVALID' } } }];
  await assert.rejects(feed.syncProducts(['a']), { status: 400 });
});

test('the store and the channel are read from its settings', async () => {
  assert.deepEqual(await readFeedStore(backend([]).swell), { currency: 'EUR', weightUnit: 'kg' });
  assert.equal(feedChannel({ sales_channels: { google2: { mode: 'all', name: 'Google' } } }), 'google2');
  assert.equal(feedChannel({ sales_channels: {} }), undefined);
  assert.throws(() => createFeed({ channel: undefined }), /channel/);
});

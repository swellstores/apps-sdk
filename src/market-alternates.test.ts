import { Swell } from './api';
import { SwellTheme } from './theme';
import { getPageAlternates } from './market-alternates';

const US = {
  url: 'https://maple.example',
  storefront_id: 'sf',
  primary: true,
  locales: ['en-US', 'fr'],
};
const CA = {
  url: 'https://maple-ca.example',
  storefront_id: 'sfca',
  market_id: 'ca',
  countries: ['CA'],
  locales: ['fr', 'en-US'],
};
const EU = {
  url: 'https://maple-eu.example',
  storefront_id: 'sf',
  market_id: 'eu',
  countries: ['DE', 'FR'],
  locales: ['en-US'],
};
const SITES = [US, CA, EU];

function at(
  site: { url: string; storefront_id: string; market_id?: string },
  pageId = 'products/product',
  market_sites: unknown = SITES,
) {
  const list = getPageAlternates({
    store: { url: site.url, market_sites },
    storefrontId: site.storefront_id,
    marketId: site.market_id,
    pageId,
    pathname: '/products/tent',
  });
  return Object.fromEntries(list.map((row) => [row.hreflang, row.href]));
}

describe('getPageAlternates', () => {
  it('names a page at every address of the store, the same at each', () => {
    const expected = {
      'en-US': 'https://maple.example/products/tent',
      'fr-CA': 'https://maple-ca.example/products/tent',
      'en-DE': 'https://maple-eu.example/products/tent',
      'en-FR': 'https://maple-eu.example/products/tent',
      'x-default': 'https://maple.example/products/tent',
    };
    for (const site of SITES) {
      expect(at(site)).toEqual(expected);
    }
  });

  it('names a content page only where it is, and no page of a shopper', () => {
    expect(Object.keys(at(US, 'pages/page'))).toEqual([
      'en-US',
      'en-DE',
      'en-FR',
      'x-default',
    ]);
    expect(at(CA, 'pages/page')).toEqual({});
    for (const page of ['cart', 'account/index', 'search', '404', undefined]) {
      expect(at(US, page ?? '')).toEqual({});
    }
  });

  it("gives a country's language to its market, each code once", () => {
    const usMarket = { ...EU, countries: ['US'] };
    expect(at(US, 'index', [US, usMarket])).toEqual({
      'en-US': 'https://maple-eu.example/products/tent',
      en: 'https://maple.example/products/tent',
      'x-default': 'https://maple.example/products/tent',
    });
  });

  it('says nothing for a store open at one address, or elsewhere', () => {
    expect(at(US, 'index', null)).toEqual({});
    expect(at(US, 'index', [US])).toEqual({});
    expect(
      at(US, 'index', [US, { ...CA, url: 'https://a.example/x' }]),
    ).toEqual({});
    expect(at({ ...US, storefront_id: 'other' })).toEqual({});
  });
});

describe('SwellTheme#getContentForHeader', () => {
  const render = (market_sites?: unknown) => {
    const theme = new SwellTheme(
      new Swell({
        url: new URL('https://maple-ca.example/products/a&b?page=2'),
        serverHeaders: {
          'swell-store-id': 'test',
          'swell-public-key': 'pk_test_key',
          'swell-storefront-id': 'sfca',
          'swell-market-id': 'ca',
        },
      }),
    );
    theme.pageId = 'products/product';
    theme.globals = {
      store: { url: CA.url, ...(market_sites ? { market_sites } : {}) },
    } as unknown as typeof theme.globals;
    return theme.getContentForHeader();
  };

  it("links the page at the store's other addresses, only when it has them", () => {
    expect(render()).not.toContain('hreflang');
    expect(render(SITES)).toBe(
      `${render()}\n${[
        ['en-US', US.url],
        ['fr-CA', CA.url],
        ['en-DE', EU.url],
        ['en-FR', EU.url],
        ['x-default', US.url],
      ]
        .map(
          ([code, url]) =>
            `<link rel="alternate" hreflang="${code}" href="${url}/products/a&amp;b">`,
        )
        .join('\n')}`,
    );
  });
});

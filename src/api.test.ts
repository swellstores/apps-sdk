import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

import SwellJS from 'swell-js';

import { Swell, SwellBackendAPI } from './api';

describe('Swell', () => {
  describe('concerning headers', () => {
    it('sets headers from serverHeaders (SwellData)', () => {
      const swell = new Swell({
        serverHeaders: {
          'swell-public-key': 'publickey',
          'swell-store-id': 'test',
          foo: 'bar',
        },
        url: new URL('https://storefront.app'),
      });

      expect(swell.headers).toEqual({
        'swell-public-key': 'publickey',
        'swell-store-id': 'test',
        foo: 'bar',
      });

      expect(swell.swellHeaders).toEqual({
        'public-key': 'publickey',
        'store-id': 'test',
      });
    });

    it('sets headers from serverHeaders (Headers)', () => {
      const swell = new Swell({
        serverHeaders: new Headers({
          'swell-public-key': 'publickey',
          'swell-store-id': 'test',
          foo: 'bar',
        }),
        url: new URL('https://storefront.app'),
      });

      expect(swell.headers).toEqual({
        'swell-public-key': 'publickey',
        'swell-store-id': 'test',
        foo: 'bar',
      });

      expect(swell.swellHeaders).toEqual({
        'public-key': 'publickey',
        'store-id': 'test',
      });
    });

    it('sets headers from headers and swellHeaders', () => {
      const swell = new Swell({
        headers: {
          foo: 'bar',
        },
        swellHeaders: {
          'public-key': 'publickey',
          'store-id': 'test',
        },
        url: new URL('https://storefront.app'),
      });

      expect(swell.headers).toEqual({
        foo: 'bar',
      });

      expect(swell.swellHeaders).toEqual({
        'public-key': 'publickey',
        'store-id': 'test',
      });
    });
  }); // concerning headers

  describe('concerning storefrontContext', () => {
    it('sets empty storefront context by default', () => {
      const swell = new Swell({
        serverHeaders: {
          'swell-public-key': 'publickey',
          'swell-store-id': 'test',
        },
        url: new URL('https://storefront.app'),
      });

      expect(swell.storefrontContext).toEqual({});
    });

    it('sets storefront context from swellHeaders', () => {
      const context = {
        cart: {
          id: 'cartid',
          total: 9.99,
        },
        account: null,
      };

      const swell = new Swell({
        serverHeaders: {
          'swell-public-key': 'publickey',
          'swell-store-id': 'test',
          'swell-storefront-context': encodeURIComponent(
            JSON.stringify(context),
          ),
        },
        url: new URL('https://storefront.app'),
      });

      expect(swell.storefrontContext).toEqual(context);
    });
  }); // concerning storefrontContext

  describe("concerning a market's own domain", () => {
    const store = {
      currency: 'USD',
      currencies: [{ code: 'USD' }, { code: 'CAD' }, { code: 'EUR' }],
    };

    function create(
      market?: Record<string, string>,
      cookie?: string,
      locale?: string,
    ) {
      return new Swell({
        serverHeaders: {
          'swell-public-key': 'publickey',
          'swell-store-id': 'test',
          ...market,
        },
        url: new URL('https://storefront.app'),
        getCookie: (name: string) =>
          name === 'swell-currency'
            ? cookie
            : name === 'swell-locale'
              ? locale
              : undefined,
      });
    }

    const CANADA = {
      'swell-market-id': 'ca',
      'swell-market-currencies': 'CAD,USD',
    };
    const options = () => (SwellJS.create as jest.Mock).mock.lastCall[2];

    it('names the market in storefront API requests', () => {
      create(CANADA);
      expect(options().headers).toMatchObject({ 'X-Market': 'ca' });
    });

    it("starts in the market's currency, and keeps a choice it sells in", () => {
      create(CANADA);
      expect(options().getCookie('swell-currency')).toBe('CAD');
      expect(options().getCookie('swell-session')).toBeUndefined();
      create(CANADA, 'USD');
      expect(options().getCookie('swell-currency')).toBe('USD');
      create(CANADA, 'EUR');
      expect(options().getCookie('swell-currency')).toBe('CAD');
    });

    it("shows the store with the market's currencies", () => {
      expect(create(CANADA).getMarketStore(store)).toEqual({
        currency: 'CAD',
        currencies: [{ code: 'USD' }, { code: 'CAD' }],
      });
    });

    it("starts in the market's main language, and keeps a choice it offers", () => {
      const inLanguage = (cookie?: string, locales = 'fr,en-US') => {
        create({ ...CANADA, 'swell-market-locales': locales }, cookie, cookie);
        return options().getCookie('swell-locale');
      };
      expect(inLanguage()).toBe('fr');
      expect(inLanguage('en-US')).toBe('en-US');
      expect(inLanguage('es')).toBe('fr');
      expect(inLanguage('es', '')).toBe('es');
    });

    it("shows the store with the market's languages", () => {
      const locales = [{ code: 'en-US' }, { code: 'es' }, { code: 'fr' }];
      const show = (value: string, extra = {}) =>
        create({
          'swell-market-id': 'ca',
          'swell-market-locales': value,
        }).getMarketStore({ ...store, locale: 'en-US', locales, ...extra });
      expect(show('fr,en-US')).toEqual({
        ...store,
        locale: 'fr',
        locales: [{ code: 'fr' }, { code: 'en-US' }],
      });
      // none the store still has
      expect(show('de')).toMatchObject({ locale: 'en-US', locales });
      expect(show('fr', { locales: undefined })).toMatchObject({
        locale: 'en-US',
      });
    });

    it("shows the store at the market's address", () => {
      const main = { ...store, url: 'https://www.maple.example' };
      const site = { market_id: 'ca', url: 'https://www.maple.example.ca' };
      const show = (extra = {}, headers = {}) =>
        create({
          'swell-market-id': 'ca',
          'swell-storefront-host': 'maple.example.ca',
          ...headers,
        }).getMarketStore({ ...main, ...extra }).url;
      expect(show({ market_sites: [{ url: main.url }, site] })).toBe(site.url);
      // a store that names no other address
      expect(show()).toBe('https://maple.example.ca');
      expect(show({}, { 'swell-storefront-host': '' })).toBe(main.url);
      expect(show({ market_sites: [site] }, { 'swell-market-id': '' })).toBe(
        main.url,
      );
    });

    it('keeps its cached resources apart from other markets', () => {
      const ids = [
        create(),
        create(CANADA),
        create({ ...CANADA, 'swell-market-id': 'eu' }),
        create({ ...CANADA, 'swell-market-locales': 'fr' }),
      ].map((swell) => swell.instanceId);
      expect(new Set(ids).size).toBe(4);
      expect(ids[1]).toBe('test:0:0:0:0:ca:CAD,USD');
    });

    it('changes nothing without a market', () => {
      const swell = create(undefined, 'EUR');
      expect(options().headers).not.toHaveProperty('X-Market');
      expect(options().getCookie('swell-currency')).toBe('EUR');
      expect(swell.getMarketStore(store)).toBe(store);
      expect(swell.instanceId).toBe('test:0:0:0:0');
    });
  });
});

describe('SwellBackendAPI', () => {
  let server: http.Server;
  let apiHost: string;
  let received: { method?: string; contentLength?: string; body: string };

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        received = {
          method: req.method,
          contentLength: req.headers['content-length'],
          body: Buffer.concat(chunks).toString('utf8'),
        };
        res.setHeader('Content-Type', 'application/json');
        res.end(received.body || '{}');
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    apiHost = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const api = () =>
    new SwellBackendAPI({ storeId: 'test', accessToken: 'token', apiHost });

  it('sends a body with non-ASCII characters intact', async () => {
    const data = {
      $set: { values: { heading: 'People’s favorites — printed in Montréal' } },
    };

    const result = await api().put('/:storefronts/sf/configs/settings', data);

    expect(received.method).toBe('PUT');
    expect(JSON.parse(received.body)).toEqual(data);
    expect(Number(received.contentLength)).toBe(
      Buffer.byteLength(received.body, 'utf8'),
    );
    expect(result).toEqual(data);
  });

  it('sends an ASCII body as before', async () => {
    const data = { data: { $base64: 'iVBORw0KGgo=' }, filename: 'logo.png' };

    await api().post('/:files', data);

    expect(received.method).toBe('POST');
    expect(JSON.parse(received.body)).toEqual(data);
  });
});

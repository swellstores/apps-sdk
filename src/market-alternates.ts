import type { SwellData } from 'types/swell';

/**
 * An address the store is open at: its own, or the domain of a market, with
 * the countries it is for and the languages it offers, the main one first.
 */
interface MarketSite {
  url: string;
  storefront_id: string;
  locales: string[];
  primary?: boolean;
  market_id?: string;
  countries?: string[];
}

export interface PageAlternate {
  hreflang: string;
  href: string;
}

const MAX_ALTERNATES = 300;

/** Pages every storefront of the store has. */
const STORE_PAGES = new Set([
  'index',
  'products/index',
  'products/product',
  'categories/index',
  'categories/category',
  'blogs/category',
  'blogs/blog',
]);

/** Pages with content that may be only in this storefront. */
const STOREFRONT_PAGES = new Set([
  'pages/page',
  'content/index',
  'content/entry',
]);

function isMarketSite(site: unknown): site is MarketSite {
  const { url, storefront_id, locales, primary, countries } = (site ||
    {}) as Partial<MarketSite>;
  return (
    typeof url === 'string' &&
    /^https?:\/\/[^/?#\s"'<>]+$/.test(url) &&
    typeof storefront_id === 'string' &&
    Array.isArray(locales) &&
    typeof locales[0] === 'string' &&
    /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(locales[0]) &&
    (primary === true || Array.isArray(countries))
  );
}

/** A language without its region: en-US is en, zh-Hant-TW is zh-Hant. */
function getBaseLanguage(locale: string): string {
  const [language, ...parts] = locale.split(/[-_]/);
  const script = parts.filter((part) => /^[A-Za-z]{4}$/.test(part));
  return [language.toLowerCase(), ...script].join('-');
}

/**
 * The same page at each address of a store whose markets have their own
 * domains, for search engines to show each country its own. A page has one
 * address per domain, whatever language the shopper picks, so each is named in
 * the domain's main language. Empty for a store open at one address.
 */
export function getPageAlternates({
  store,
  storefrontId,
  marketId,
  pageId,
  pathname,
}: {
  store?: SwellData;
  storefrontId?: string;
  marketId?: string;
  pageId?: string;
  pathname: string;
}): PageAlternate[] {
  const sites: MarketSite[] = Array.isArray(store?.market_sites)
    ? store.market_sites.filter(isMarketSite)
    : [];
  const current = sites.find(
    (site) =>
      site.storefront_id === storefrontId &&
      (marketId ? site.market_id === marketId : site.primary),
  );
  const isStorePage = STORE_PAGES.has(pageId || '');
  if (!current || !(isStorePage || STOREFRONT_PAGES.has(pageId || ''))) {
    return [];
  }

  const open = sites.filter(
    (site) => isStorePage || site.storefront_id === storefrontId,
  );
  if (open.length < 2) {
    return [];
  }

  const getHref = (site: MarketSite) =>
    `${site === current && store?.url ? store.url : site.url}${pathname}`;
  const taken = new Set<string>();
  const add = (site: MarketSite, codes: string[]): PageAlternate[] => {
    const hreflang = codes.find((code) => !taken.has(code.toLowerCase()));
    if (!hreflang) {
      return [];
    }
    taken.add(hreflang.toLowerCase());
    return [{ hreflang, href: getHref(site) }];
  };

  // The markets first: a language with a region is its country's market's
  const markets = open.flatMap((site) =>
    (site.countries || [])
      .filter((country) => /^[A-Z]{2}$/.test(country))
      .flatMap((country) =>
        add(site, [`${getBaseLanguage(site.locales[0])}-${country}`]),
      ),
  );
  const primary = open.find((site) => site.primary);
  const own = primary
    ? add(primary, [
        primary.locales[0].replace(/_/g, '-'),
        getBaseLanguage(primary.locales[0]),
      ])
    : [];

  return [
    ...[...own, ...markets].slice(0, MAX_ALTERNATES),
    { hreflang: 'x-default', href: getHref(primary || open[0]) },
  ];
}

export function renderPageAlternates(alternates: PageAlternate[]): string {
  return alternates
    .map(
      ({ hreflang, href }) =>
        `<link rel="alternate" hreflang="${hreflang}" href="${href
          .replace(/&/g, '&amp;')
          .replace(/"/g, '&quot;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')}">`,
    )
    .join('\n');
}

import type { SwellCollection, SwellData } from './backend.js';
import type { FeedFormatted } from './feeds-formats.js';
import { readFeedItems } from './feeds-items.js';
import type { FeedIssue, FeedItem, FeedStore } from './feeds-items.js';
import { SwellError } from './error.js';

/** A Backend client: `req.swell` of a function or a workflow, or a `SwellBackendAPI`. */
export interface FeedClient {
  get(path: string, query?: any): Promise<any>;
  post(path: string, data?: any): Promise<any>;
}
export type FeedStatus = 'approved' | 'pending' | 'disapproved';
/** What the service says of an item. */
export interface FeedResult {
  id: string;
  status: FeedStatus;
  issues?: FeedIssue[];
}
/** An issue as a product's listing keeps it. */
export interface FeedListingIssue extends FeedIssue {
  /** Who found it: the feed, before sending, or the service. */
  source: 'feed' | 'service';
  /** The items it is about, when it isn't all of them. */
  item_ids?: string[];
}
/** A record of `products:listings`: how one product stands on one channel. */
export interface FeedListing {
  id?: string;
  /** The product. */
  parent_id: string;
  channel: string;
  /** That of its worst item. */
  status: FeedStatus;
  /** What the service has of the product. */
  items: Array<{ id: string; status: FeedStatus }>;
  issues: FeedListingIssue[];
  date_checked: string;
}
export interface FeedBatch<T> {
  /** Items to create or replace. */
  upsert: Array<{ id: string; item: FeedItem; data: T }>;
  /** Ids of items to delete. The service may not have them any more. */
  remove: string[];
}
export interface FeedOptions<T> {
  swell: FeedClient;
  /** The slug of the channel the app is bound to: `feedChannel(await req.swell.settings())`. */
  channel: string;
  /** From `readFeedStore`. */
  store: FeedStore;
  /** Such as `item => toGoogle(item, options)`. */
  format(item: FeedItem): FeedFormatted<T>;
  /** Sends a batch to the service, and returns what it says of the items, if it says so at once. Throw to have it sent again. */
  send(batch: FeedBatch<T>): Promise<FeedResult[] | void>;
  /** The storefront the items link to: the store's primary one unless set. */
  storefrontId?: string;
  /** The language of names, descriptions and links: the store's default unless set. */
  locale?: string;
  /** false for a service that sells on its own pages, which can list a product that is out of the Online Store. */
  requireOnlineStore?: boolean;
  /** Products read at a time by `syncPage`: 25 unless set. */
  pageSize?: number;
}
/** Where a full sync continues. JSON-safe, so a workflow step can return it. */
export interface FeedCursor { phase: 'products' | 'listings'; after?: string }
export interface FeedPage {
  /** null when the sync is complete. */
  next: FeedCursor | null;
  sent: number;
  removed: number;
}
export interface Feed {
  /** Syncs the product of a product or variant event, by its state now. */
  syncEvent(data: SwellData): Promise<FeedPage>;
  /** Syncs products by their state now: sends those in the channel and takes the others down. */
  syncProducts(ids: string[]): Promise<FeedPage>;
  /** Syncs the next page of the whole channel, then takes down what has left it. */
  syncPage(cursor?: FeedCursor | null): Promise<FeedPage>;
  /** Saves what the service says of items it was sent before, such as after a review. */
  saveResults(results: FeedResult[]): Promise<void>;
}

const LISTINGS = '/products:listings';
const MAX_VARIANTS = 1000;
const LISTINGS_PAGE = 100;
const WORST_FIRST: FeedStatus[] = ['disapproved', 'pending', 'approved'];
const unique = (values: unknown[]): string[] => [...new Set(values.filter(Boolean).map(String))];

/** The slug of the channel an app is bound to, or undefined until the merchant chooses one. */
export function feedChannel(settings: SwellData | undefined): string | undefined {
  return Object.keys(settings?.sales_channels ?? {})[0];
}

/** Reads what a feed needs of the store. Not in a workflow, which can't read store settings: pass it there in the params. */
export async function readFeedStore(swell: FeedClient): Promise<FeedStore> {
  const [currencies, shipments] = await Promise.all([swell.get('/:currencies'), swell.get('/settings/shipments')]);
  if (!currencies?.base) throw new Error('Unable to read the currency of the store');
  return { currency: currencies.base, weightUnit: shipments?.weight_unit ?? 'lb' };
}

// The issues of a product's items as one list: each once, with the items it is about unless it is all of them
function mergeIssues(found: Array<{ id: string; issue: FeedIssue }>, source: FeedListingIssue['source'], itemIds: string[]): FeedListingIssue[] {
  const merged = new Map<string, { issue: FeedIssue; ids: Set<string> }>();
  for (const { id, issue } of found) {
    const key = JSON.stringify([issue.code, issue.message, issue.severity]);
    const entry = merged.get(key) ?? { issue, ids: new Set<string>() };
    entry.ids.add(id);
    merged.set(key, entry);
  }
  return [...merged.values()].map(({ issue: { code, message, severity }, ids }) => ({
    code, message, severity, source, ...(itemIds.every(id => ids.has(id)) ? {} : { item_ids: [...ids] }),
  }));
}

// A listing with the service's answers for some of its items. The others keep what it said of them before
function applyResults(listing: FeedListing, results: FeedResult[], blocked = false): FeedListing {
  const answers = new Map(results.map(result => [result.id, result]));
  const items = listing.items.map(({ id, status }) => ({ id, status: answers.get(id)?.status ?? status }));
  const ids = items.map(item => item.id);
  const kept = listing.issues.filter(issue => issue.source === 'service').flatMap(issue => (issue.item_ids ?? ids)
    .filter(id => ids.includes(id) && !answers.has(id)).map(id => ({ id, issue })));
  const found = results.filter(result => ids.includes(result.id)).flatMap(result => (result.issues ?? []).map(issue => ({ id: result.id, issue })));
  return {
    ...listing,
    items,
    status: blocked || !items.length ? 'disapproved' : WORST_FIRST.find(status => items.some(item => item.status === status)) ?? 'pending',
    issues: [...listing.issues.filter(issue => issue.source === 'feed'), ...mergeIssues([...kept, ...found], 'service', ids)],
    date_checked: new Date().toISOString(),
  };
}

const hasFeedError = (listing: FeedListing) => listing.issues.some(issue => issue.source === 'feed' && issue.severity === 'error');

/** Keeps the products of a sales channel listed on a service, and their status there in `products:listings`. */
export function createFeed<T>(options: FeedOptions<T>): Feed {
  const { swell, channel, store, format, send, storefrontId, locale, requireOnlineStore = true, pageSize = 25 } = options;
  if (!channel) throw new Error('A feed needs the channel its app is bound to');

  const readList = async <R = SwellData>(path: string, query: SwellData): Promise<R[]> => {
    const page = await swell.get(path, query) as SwellCollection<R> | undefined;
    return page?.results ?? [];
  };
  const readProducts = (query: SwellData) => readList('/products', {
    ...query,
    $sales_channel: { channel },
    // The price a guest pays, and the links of the product and its variants
    $pricing: { quantity: 1 },
    $url: storefrontId ? { storefront_id: storefrontId } : true,
    $currency: store.currency,
    ...(locale ? { $locale: locale } : {}),
    expand: [`variants:${MAX_VARIANTS}`, 'category'],
  });
  const readListings = (query: SwellData) => readList<FeedListing>(LISTINGS, { channel, ...query });

  // The answers of a batch, one for each operation: a refused one is `{ errors }` or `{ $error }`, not a rejection
  const write = async (operations: SwellData[]): Promise<any[]> => (operations.length ? swell.post('/:batch', operations) : []);
  const refusal = (answer: any) => answer?.errors ?? answer?.$error;
  // An array given as it is merges into the stored one, and never makes it shorter
  const put = ({ id, status, items, issues, date_checked }: FeedListing) => ({
    method: 'put', url: `${LISTINGS}/${id}`, data: { status, items: { $set: items }, issues: { $set: issues }, date_checked },
  });

  async function saveListings(listings: FeedListing[], gone: FeedListing[] = []): Promise<void> {
    const known = listings.filter(listing => listing.id);
    const created = listings.filter(listing => !listing.id);
    const answers = await write([
      ...created.map(data => ({ method: 'post', url: LISTINGS, data })),
      ...known.map(put),
      ...gone.map(({ id }) => ({ method: 'delete', url: `${LISTINGS}/${id}` })),
    ]);
    // A channel has one listing of a product, and another run may have created it meanwhile
    const taken = created.filter((_, index) => refusal(answers[index]));
    const rows = taken.length ? await readListings({ parent_id: { $in: taken.map(listing => listing.parent_id) }, limit: taken.length }) : [];
    const again = taken.flatMap(listing => rows.filter(row => row.parent_id === listing.parent_id).map(row => put({ ...listing, id: row.id })));
    const refused = [...(again.length < taken.length ? answers : answers.slice(created.length)), ...await write(again)].find(refusal);
    if (refused) throw new SwellError(refusal(refused), { status: 400, method: 'POST', endpointUrl: LISTINGS });
  }

  // `products` are those of `ids` in the channel now
  async function sync(ids: string[], products: SwellData[], deleted: string[] = []): Promise<Omit<FeedPage, 'next'>> {
    if (!ids.length) return { sent: 0, removed: 0 };
    const listings = new Map((await readListings({ parent_id: { $in: ids }, limit: ids.length })).map(listing => [String(listing.parent_id), listing]));
    const batch: FeedBatch<T> = { upsert: [], remove: [...deleted] };
    const drafts: FeedListing[] = [];
    for (const product of products) {
      const before = listings.get(String(product.id));
      const items = readFeedItems(product, store);
      const found: Array<{ id: string; issue: FeedIssue }> = [];
      const sent: FeedListing['items'] = [];
      const hidden = requireOnlineStore && product.sales_channels?.online_store === 'out';
      for (const item of items) {
        const { data, issues } = format(item);
        const all: FeedIssue[] = [
          ...(hidden ? [{ code: 'not_in_online_store', message: 'It isn’t in the Online Store, so shoppers can’t open its page.', severity: 'error' as const }] : []),
          ...(product.variants?.count > MAX_VARIANTS ? [{ code: 'too_many_variants', message: `Only its first ${MAX_VARIANTS} variants are listed.`, severity: 'warning' as const }] : []),
          ...issues,
        ];
        found.push(...all.map(issue => ({ id: item.id, issue })));
        if (all.some(issue => issue.severity === 'error')) continue;
        batch.upsert.push({ id: item.id, item, data });
        // Sent again, an item keeps the status it had until the service says otherwise
        sent.push({ id: item.id, status: before?.items?.find(({ id }) => id === item.id)?.status ?? 'pending' });
      }
      batch.remove.push(...(before?.items ?? []).filter(({ id }) => !sent.some(item => item.id === id)).map(({ id }) => id));
      drafts.push({
        ...(before?.id ? { id: before.id } : {}),
        parent_id: String(product.id),
        channel,
        status: 'pending',
        items: sent,
        issues: [...mergeIssues(found, 'feed', items.map(item => item.id)), ...(before?.issues ?? []).filter(issue => issue.source === 'service')],
        date_checked: '',
      });
    }
    const carried = new Set(products.map(product => String(product.id)));
    const gone = [...listings.values()].filter(listing => !carried.has(String(listing.parent_id)));
    batch.remove.push(...gone.flatMap(listing => (listing.items ?? []).map(({ id }) => id)));
    batch.remove = unique(batch.remove);

    const results = batch.upsert.length || batch.remove.length ? await send(batch) ?? [] : [];
    await saveListings(drafts.map(draft => applyResults(draft, results, hasFeedError(draft))), gone);
    return { sent: batch.upsert.length, removed: batch.remove.length };
  }

  const syncIds = async (ids: string[], deleted?: string[]): Promise<FeedPage> => ({
    next: null, ...await sync(ids, ids.length ? await readProducts({ id: { $in: ids }, limit: ids.length }) : [], deleted),
  });

  return {
    syncEvent(data) {
      // What was deleted is taken down by its own id: a product's listing goes with it, and a variant that goes
      // with its product may come as an id alone
      const deleted = String(data.$event?.type ?? '').endsWith('.deleted') ? unique([data.id]) : undefined;
      return syncIds(unique([data.parent_id ?? data.id]), deleted);
    },

    syncProducts: ids => syncIds(unique(ids)),

    async syncPage(cursor) {
      const { phase, after } = cursor ?? { phase: 'products' };
      const page = { sort: 'id asc', ...(after ? { id: { $gt: after } } : {}) };
      if (phase === 'products') {
        const products = await readProducts({ ...page, limit: pageSize });
        const ids = products.map(product => String(product.id));
        const done = await sync(ids, products);
        return { ...done, next: products.length < pageSize ? { phase: 'listings' } : { phase, after: ids[ids.length - 1] } };
      }
      const listings = await readListings({ ...page, limit: LISTINGS_PAGE });
      const ids = unique(listings.map(listing => listing.parent_id));
      const carried = new Set(ids.length ? (await readList('/products', { id: { $in: ids }, $sales_channel: { channel }, fields: 'id', limit: ids.length })).map(product => String(product.id)) : []);
      const done = await syncIds(ids.filter(id => !carried.has(id)));
      return { ...done, next: listings.length < LISTINGS_PAGE ? null : { phase, after: String(listings[listings.length - 1].id) } };
    },

    async saveResults(results) {
      for (let start = 0; start < results.length; start += LISTINGS_PAGE) {
        const part = results.slice(start, start + LISTINGS_PAGE);
        const listings = await readListings({ 'items.id': { $in: unique(part.map(result => result.id)) }, limit: part.length });
        await saveListings(listings.map(listing => applyResults(listing, part, hasFeedError(listing))));
      }
    },
  };
}

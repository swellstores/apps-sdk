import type { SwellData } from './backend.js';

/** What a feed needs to know of the store. A workflow can't read store settings: read them in the function that starts it. */
export interface FeedStore {
  /** The currency of the prices the feed reads. */
  currency: string;
  weightUnit: 'g' | 'kg' | 'oz' | 'lb';
}
export interface FeedMoney { amount: number; currency: string }
export type FeedAvailability = 'in_stock' | 'out_of_stock' | 'preorder' | 'backorder' | 'discontinued';
export interface FeedIssue {
  code: string;
  /** What to fix, in words a merchant reads. */
  message: string;
  /** An item with an error is not listed; one with a warning is. */
  severity: 'error' | 'warning';
}

/** One thing a shopper can buy: a variant, or a product without variants. */
export interface FeedItem {
  /** The variant's id, or the product's. It stays the same for as long as the item exists. */
  id: string;
  productId: string;
  /** The product's id, for a variant. */
  groupId?: string;
  sku?: string;
  /** The product's name. Formats add the variant's values to it. */
  name: string;
  /** Plain text. */
  description: string;
  /** The page of the product on the storefront, with the variant selected. */
  link: string | null;
  images: string[];
  /** The price before a sale, or null when a guest can't buy the item. */
  price: FeedMoney | null;
  /** What a guest pays now, when that is less than `price`. */
  salePrice?: FeedMoney;
  availability: FeedAvailability;
  condition: 'new' | 'refurbished' | 'used';
  brand?: string;
  gtin?: string;
  mpn?: string;
  /** Google's product category, by id or path. */
  googleCategory?: string;
  /** The name of the product's primary category in the store. */
  category?: string;
  ageGroup?: 'newborn' | 'infant' | 'toddler' | 'kids' | 'adult';
  gender?: 'male' | 'female' | 'unisex';
  /** The variant's options and their values. */
  options: Array<{ name: string; value: string }>;
  color?: string;
  size?: string;
  material?: string;
  pattern?: string;
  /** Packed for shipping. Swell has no weight or size of the product itself. */
  shippingWeight?: { value: number; unit: FeedStore['weightUnit'] };
  shippingDimensions?: { length: number; width: number; height: number; unit: 'in' | 'cm' };
  /** Sold only as a subscription, so its price is one payment's. */
  subscriptionOnly: boolean;
  /** The records the item was read from, for what a format doesn't cover. */
  product: SwellData;
  variant?: SwellData;
}

interface OptionValue { name: string; value: string; weight: number }

const DETAILS = { color: /^colou?rs?$/i, size: /^sizes?$/i, material: /^(materials?|fabrics?)$/i, pattern: /^patterns?$/i };
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', bull: '•', deg: '°', times: '×',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', reg: '®', trade: '™', copy: '©',
};

const text = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '');
const list = (value: unknown): SwellData[] => (Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : []);
const amount = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** A description's HTML as plain text, with its paragraphs and lists on lines of their own. */
export function plainText(html: unknown): string {
  if (typeof html !== 'string') return '';
  return html
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>|<\/(p|div|ul|ol|h[1-6]|tr|table|section|blockquote)\s*>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? entity;
      const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : '';
    })
    .replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function imagesOf(value: unknown): string[] {
  const urls = list(value).map(image => image.file?.url).filter((url): url is string => typeof url === 'string' && /^https?:\/\//i.test(url));
  return [...new Set(urls)];
}

// The storefront's own rule for a shopper with no location chosen, as services compare a feed with the product page:
// `stock_level` is the total, less what is held in locations
function availabilityOf(product: SwellData, record: SwellData): FeedAvailability {
  if (product.discontinued) return 'discontinued';
  if (product.stock_preorder) return 'preorder';
  if (product.stock_backorder) return 'backorder';
  if (!product.stock_tracking) return 'in_stock';
  return (record.stock_level || 0) - (record.stock_level_in_locations || 0) > 0 ? 'in_stock' : 'out_of_stock';
}

// Read with $pricing, `price` is what a guest pays and `orig_price`, when it is higher, the price before
function pricesOf(record: SwellData, currency: string): Pick<FeedItem, 'price' | 'salePrice'> {
  const price = amount(record.price);
  if (price === null) return { price: null };
  const before = amount(record.orig_price);
  return before !== null && before > price
    ? { price: { amount: before, currency }, salePrice: { amount: price, currency } }
    : { price: { amount: price, currency } };
}

// Without a standard purchase option among the ones a guest has, or with the delivery older products use
function isSubscriptionOnly(product: SwellData): boolean {
  const options = Object.keys(product.purchase_options ?? {}).filter(type => product.purchase_options[type]);
  return options.length ? !options.includes('standard') : product.delivery === 'subscription';
}

function detailsOf(options: FeedItem['options'], attributes: unknown): Pick<FeedItem, 'color' | 'size' | 'material' | 'pattern'> {
  const details: Record<string, string> = {};
  const given = Object.entries(attributes && typeof attributes === 'object' ? attributes : {});
  for (const [field, name] of Object.entries(DETAILS)) {
    const attribute = given.find(([key]) => name.test(key))?.[1];
    const value = options.find(option => name.test(option.name))?.value
      || (Array.isArray(attribute) ? attribute.map(text).filter(Boolean).join('/') : text(attribute));
    if (value) details[field] = value;
  }
  return details;
}

/**
 * The items of a product read as `createFeed` reads it: with `$pricing`, `$url`, and its variants and category expanded.
 * One for each variant on sale, or the product itself when it has none.
 */
export function readFeedItems(product: SwellData, store: FeedStore): FeedItem[] {
  const listing = product.listing ?? {};
  const rows = list(product.variants?.results).filter(variant => variant.active === true && variant.archived !== true);
  const values = new Map<string, OptionValue>();
  for (const option of list(product.options)) {
    for (const value of list(option.values)) {
      values.set(String(value.id), { name: text(option.name), value: text(value.name), weight: amount(value.shipment_weight) ?? 0 });
    }
  }

  return (rows.length ? rows : [undefined]).map(variant => {
    const record = variant ?? product;
    const chosen = (Array.isArray(variant?.option_value_ids) ? variant.option_value_ids : [])
      .flatMap((id: unknown) => values.get(String(id)) ?? []) as OptionValue[];
    const options = chosen.filter(({ name, value }) => name && value).map(({ name, value }) => ({ name, value }));
    const own = imagesOf(variant?.images);
    // As the cart adds it: a variant's own weight, or the product's and that of the values chosen
    const weight = amount(variant?.shipment_weight)
      ?? (amount(product.shipment_weight) ?? 0) + chosen.reduce((sum, value) => sum + value.weight, 0);
    const size = variant?.shipment_dimensions ?? product.shipment_dimensions;
    const item: FeedItem = {
      id: String(record.id),
      productId: String(product.id),
      name: text(product.name),
      description: plainText(product.description) || text(product.meta_description),
      link: typeof record.url === 'string' ? record.url : null,
      images: own.length ? own : imagesOf(product.images),
      ...pricesOf(record, store.currency),
      availability: availabilityOf(product, record),
      condition: listing.condition ?? 'new',
      options,
      ...detailsOf(options, product.attributes),
      subscriptionOnly: isSubscriptionOnly(product),
      product,
    };
    if (variant) {
      item.variant = variant;
      item.groupId = item.productId;
    }
    const known = {
      sku: record.sku, brand: listing.brand, googleCategory: listing.google_category, category: product.category?.name,
      // A number names one item: the product's can't stand for each of several variants
      gtin: variant?.listing?.gtin ?? (rows.length > 1 ? undefined : listing.gtin),
      mpn: variant?.listing?.mpn ?? (rows.length > 1 ? undefined : listing.mpn),
      ageGroup: listing.age_group, gender: listing.gender,
    };
    for (const [field, value] of Object.entries(known)) if (text(value)) Object.assign(item, { [field]: text(value) });
    if (weight > 0) item.shippingWeight = { value: weight, unit: store.weightUnit };
    if (size?.length > 0 && size.width > 0 && size.height > 0) {
      item.shippingDimensions = { length: size.length, width: size.width, height: size.height, unit: size.unit ?? 'in' };
    }
    return item;
  });
}

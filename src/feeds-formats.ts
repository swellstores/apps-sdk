import type { FeedAvailability, FeedIssue, FeedItem, FeedMoney } from './feeds-items.js';

export interface FeedFormatted<T> {
  data: T;
  issues: FeedIssue[];
}

const ISSUES = {
  subscription_only: 'It is sold only as a subscription, which this channel can’t list.',
  missing_price: 'It has no price for a shopper who isn’t signed in.',
  missing_link: 'It has no page on a storefront.',
  missing_image: 'It has no image.',
  missing_description: 'It has no description, so its name is used.',
  missing_brand: 'It has no brand.',
  missing_identifiers: 'It has no GTIN, and no brand with an MPN, so fewer shoppers will see it.',
  missing_availability_date: 'A pre-order needs the date it will be available.',
};
const issue = (code: keyof typeof ISSUES, severity: FeedIssue['severity'] = 'error'): FeedIssue => ({ code, message: ISSUES[code], severity });

// What no service lists a product without
function commonIssues(item: FeedItem): FeedIssue[] {
  const issues: FeedIssue[] = [];
  if (item.subscriptionOnly) issues.push(issue('subscription_only'));
  if (!item.price || !((item.salePrice ?? item.price).amount > 0)) issues.push(issue('missing_price'));
  if (!item.link) issues.push(issue('missing_link'));
  if (!item.images.length) issues.push(issue('missing_image'));
  if (!item.description) issues.push(issue('missing_description', 'warning'));
  return issues;
}

/** Text of at most `max` characters, cut between words. */
function cut(value: string, max: number): string {
  if (value.length <= max) return value;
  // Not in the middle of a word, unless it is most of the text, or of a character such as an emoji
  const head = value.slice(0, max).replace(/[\ud800-\udbff]$/, '');
  const end = /\s/.test(value[max]) ? max : head.search(/\s\S*$/);
  return (end > max / 2 ? head.slice(0, end) : head).trimEnd();
}

// The variant's values are kept whole, as they tell its item from the others
function titleOf(item: FeedItem, max: number): string {
  const values = item.options.map(option => option.value).join(' / ') || (item.variant ? String(item.variant.name ?? '') : '');
  if (!values) return cut(item.name, max);
  const suffix = cut(` - ${values}`, Math.floor(max / 2));
  return cut(item.name, max - suffix.length) + suffix;
}

function money({ amount, currency }: FeedMoney): string {
  let digits = 2;
  try { digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { /* Not a currency Intl knows */ }
  return `${amount.toFixed(digits)} ${currency}`;
}

// Leaves out what the item doesn't have
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined && !(Array.isArray(field) && !field.length))) as T;
}

export interface GoogleFeedOptions {
  /** ISO 639-1, such as `en`. */
  contentLanguage: string;
  /** Such as the country the products are sold in, `US`. */
  feedLabel: string;
  /** The brand of products that have none, such as the store's own. */
  brand?: string;
  /** When a pre-order becomes available, ISO 8601. Google refuses one without it, and Swell doesn't store it. */
  availabilityDate?: string;
}
export interface GooglePrice { amountMicros: string; currencyCode: string }
/** A ProductInput of Google's Merchant API v1, the body of `productInputs:insert`. */
export interface GoogleProductInput {
  offerId: string;
  contentLanguage: string;
  feedLabel: string;
  productAttributes: {
    title: string; description: string; link: string; imageLink: string; additionalImageLinks?: string[];
    availability: 'IN_STOCK' | 'OUT_OF_STOCK' | 'PREORDER' | 'BACKORDER'; availabilityDate?: string;
    price: GooglePrice; salePrice?: GooglePrice;
    brand?: string; gtins?: string[]; mpn?: string; condition: string; googleProductCategory?: string; productTypes?: string[];
    ageGroup?: string; gender?: string; color?: string; size?: string; material?: string; pattern?: string;
    itemGroupId?: string; variantOptions?: Array<{ name: string; value: string }>;
    shippingWeight?: GoogleMeasure; shippingLength?: GoogleMeasure; shippingWidth?: GoogleMeasure; shippingHeight?: GoogleMeasure;
    [attribute: string]: unknown;
  };
}
export interface GoogleMeasure { value: number; unit: string }

const GOOGLE_AVAILABILITY = { in_stock: 'IN_STOCK', out_of_stock: 'OUT_OF_STOCK', preorder: 'PREORDER', backorder: 'BACKORDER', discontinued: 'OUT_OF_STOCK' } as const;
// The largest package Google takes; it refuses an item over them, and takes one without
const GOOGLE_LONGEST = { in: 150, cm: 400 };
const GOOGLE_HEAVIEST = { lb: 2000, oz: 32000, kg: 1000, g: 1000000 };

export function toGoogle(item: FeedItem, options: GoogleFeedOptions): FeedFormatted<GoogleProductInput> {
  const issues = commonIssues(item);
  const brand = item.brand ?? options.brand;
  if (!item.gtin && !(brand && item.mpn)) issues.push(issue('missing_identifiers', 'warning'));
  if (item.availability === 'preorder' && !options.availabilityDate) issues.push(issue('missing_availability_date'));
  const price = (value: FeedMoney): GooglePrice => ({ amountMicros: String(Math.round(value.amount * 1e6)), currencyCode: value.currency });
  const { shippingWeight: weight, shippingDimensions: size } = item;
  const sides = size && [size.length, size.width, size.height].every(side => side >= 1 && side <= GOOGLE_LONGEST[size.unit]);
  const title = titleOf(item, 150);
  return {
    issues,
    data: {
      offerId: item.id,
      contentLanguage: options.contentLanguage,
      feedLabel: options.feedLabel,
      productAttributes: defined<GoogleProductInput['productAttributes']>({
        title,
        description: cut(item.description || title, 5000),
        link: item.link ?? '',
        imageLink: item.images[0] ?? '',
        additionalImageLinks: item.images.slice(1, 11),
        availability: GOOGLE_AVAILABILITY[item.availability],
        availabilityDate: ['preorder', 'backorder'].includes(item.availability) ? options.availabilityDate : undefined,
        price: price(item.price ?? { amount: 0, currency: '' }),
        salePrice: item.salePrice && price(item.salePrice),
        brand: brand && cut(brand, 70),
        gtins: item.gtin ? [item.gtin] : undefined,
        mpn: item.mpn && cut(item.mpn, 70),
        condition: item.condition.toUpperCase(),
        googleProductCategory: item.googleCategory,
        productTypes: item.category ? [cut(item.category, 750)] : undefined,
        ageGroup: item.ageGroup?.toUpperCase(),
        gender: item.gender?.toUpperCase(),
        color: item.color && cut(item.color, 100),
        size: item.size && cut(item.size, 100),
        material: item.material && cut(item.material, 200),
        pattern: item.pattern && cut(item.pattern, 100),
        itemGroupId: item.groupId,
        variantOptions: item.options,
        shippingWeight: weight && weight.value <= GOOGLE_HEAVIEST[weight.unit] ? weight : undefined,
        shippingLength: sides ? { value: size.length, unit: size.unit } : undefined,
        shippingWidth: sides ? { value: size.width, unit: size.unit } : undefined,
        shippingHeight: sides ? { value: size.height, unit: size.unit } : undefined,
      }),
    },
  };
}

export interface OpenAIFeedOptions {
  /** The store's name, as shoppers see it. */
  sellerName: string;
  /** The countries the store sells to, such as `['US']`. */
  targetCountries: string[];
  sellerUrl?: string;
  /** The brand of products that have none, such as the store's own. OpenAI refuses a row without one. */
  brand?: string;
}
/** A row of OpenAI's product feed, one line of a JSONL file. */
export interface OpenAIProductRow {
  item_id: string; title: string; description: string; url: string; brand: string; seller_name: string; seller_url?: string;
  image_url: string; additional_image_urls?: string[];
  availability: 'in_stock' | 'out_of_stock' | 'pre_order' | 'backorder'; price: string; sale_price?: string; target_countries: string[];
  group_id?: string; listing_has_variations?: true; variant_dict?: Record<string, string>;
  gtin?: string; mpn?: string; condition: string; product_category?: string;
  color?: string; size?: string; material?: string; gender?: string; age_group?: string;
  [field: string]: unknown;
}

const OPENAI_AVAILABILITY = { in_stock: 'in_stock', out_of_stock: 'out_of_stock', preorder: 'pre_order', backorder: 'backorder', discontinued: 'out_of_stock' } as const;

export function toOpenAI(item: FeedItem, options: OpenAIFeedOptions): FeedFormatted<OpenAIProductRow> {
  const issues = commonIssues(item);
  const brand = item.brand ?? options.brand;
  if (!brand) issues.push(issue('missing_brand'));
  const title = titleOf(item, 150);
  const grouped = Boolean(item.groupId && item.options.length);
  // A category as words: OpenAI doesn't take Google's ids
  const category = item.googleCategory && !/^\d+$/.test(item.googleCategory) ? item.googleCategory : item.category;
  return {
    issues,
    // Its weight and dimensions are the product's own. Swell has those of the package, so they stay out
    data: defined<OpenAIProductRow>({
      item_id: item.id,
      title,
      description: cut(item.description || title, 5000),
      url: item.link ?? '',
      brand: brand ?? '',
      seller_name: options.sellerName,
      seller_url: options.sellerUrl,
      image_url: item.images[0] ?? '',
      additional_image_urls: item.images.slice(1),
      availability: OPENAI_AVAILABILITY[item.availability],
      price: item.price ? money(item.price) : '',
      sale_price: item.salePrice && money(item.salePrice),
      target_countries: options.targetCountries,
      group_id: grouped ? item.groupId : undefined,
      listing_has_variations: grouped ? true : undefined,
      variant_dict: grouped ? Object.fromEntries(item.options.map(option => [option.name.toLowerCase(), option.value])) : undefined,
      gtin: item.gtin,
      mpn: item.mpn,
      condition: item.condition,
      product_category: category,
      color: item.color,
      size: item.size,
      material: item.material,
      gender: item.gender,
      age_group: item.ageGroup,
    }),
  };
}

export interface MetaFeedOptions {
  /** The brand of products that have none, such as the store's own. Meta refuses an item without one. */
  brand?: string;
}
/** The `data` of a PRODUCT_ITEM request in Meta's `items_batch`. */
export interface MetaProductItem {
  id: string; title: string; description: string; link: string; image: Array<{ url: string }>;
  availability: 'in stock' | 'out of stock' | 'available for order' | 'discontinued'; condition: string; price: string; sale_price?: string; brand: string;
  gtin?: string; mpn?: string; google_product_category?: string; product_type?: string; item_group_id?: string;
  color?: string; size?: string; material?: string; pattern?: string; additional_variant_attribute?: string;
  gender?: string; age_group?: string; shipping_weight?: string;
  [field: string]: unknown;
}

const META_AVAILABILITY: Record<FeedAvailability, MetaProductItem['availability']> = {
  in_stock: 'in stock', out_of_stock: 'out of stock', preorder: 'available for order', backorder: 'available for order', discontinued: 'discontinued',
};

export function toMeta(item: FeedItem, options: MetaFeedOptions = {}): FeedFormatted<MetaProductItem> {
  const issues = commonIssues(item);
  const brand = item.brand ?? options.brand;
  if (!brand) issues.push(issue('missing_brand'));
  const title = titleOf(item, 100);
  const own = [item.color, item.size, item.material, item.pattern];
  const word = (value: string) => value.replace(/[:,]+/g, ' ').replace(/\s+/g, ' ').trim();
  const others = item.options.filter(option => !own.includes(option.value)).slice(0, 3).map(({ name, value }) => `${word(name)}:${word(value)}`);
  return {
    issues,
    data: defined<MetaProductItem>({
      id: item.id,
      title,
      description: cut(item.description || title, 5000),
      link: item.link ?? '',
      image: item.images.slice(0, 21).map(url => ({ url })),
      availability: META_AVAILABILITY[item.availability],
      condition: item.condition,
      price: item.price ? money(item.price) : '',
      sale_price: item.salePrice && money(item.salePrice),
      brand: cut(brand ?? '', 100),
      gtin: item.gtin,
      mpn: item.mpn && cut(item.mpn, 100),
      google_product_category: item.googleCategory && cut(item.googleCategory, 250),
      product_type: item.category && cut(item.category, 750),
      item_group_id: item.groupId,
      color: item.color && cut(item.color, 100),
      size: item.size && cut(item.size, 200),
      material: item.material && cut(item.material, 200),
      pattern: item.pattern && cut(item.pattern, 100),
      additional_variant_attribute: others.length ? others.join(',') : undefined,
      gender: item.gender,
      age_group: item.ageGroup,
      shipping_weight: item.shippingWeight && `${item.shippingWeight.value} ${item.shippingWeight.unit}`,
    }),
  };
}

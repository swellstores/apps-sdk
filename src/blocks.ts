// Storefront app blocks, for hosts (the app block standard v1): reading the store's installed apps' declarations
// (swell.json storefront.embeds) as strictly as the standard asks, the rules a host applies when it places and renders
// a block, the page's CSP sources, and the block registry that mounts `script` blocks on a page.
//
// A declaration that breaks one rule is left out whole (every block of that app): a host shows no partial result. The
// reading has no DOM and runs on a server or in a Worker; startBlockRegistry runs in the page.

export type BlockPage = 'home' | 'product' | 'category' | 'category_list' | 'search' | 'cart' | 'content' | 'blog' | 'blog_post' | 'account' | 'not_found';
/** The page types a block's `pages` may list. */
export const BLOCK_PAGES: readonly BlockPage[] = Object.freeze(['home', 'product', 'category', 'category_list', 'search', 'cart', 'content', 'blog', 'blog_post', 'account', 'not_found']);

export type BlockPlacement = 'section' | 'inline';
/** Where a block's `placements` may say it goes: a section of its own, or inside a section that accepts app blocks. */
export const BLOCK_PLACEMENTS: readonly BlockPlacement[] = Object.freeze(['section', 'inline']);

/** Record pickers: the block gets the picked records' ids (a string, or an array of strings in order), never their data. */
export type BlockPickerType = 'product' | 'products' | 'category' | 'categories' | 'record' | 'records';
/** A page prop's pages: the declaring app's own, or the storefront's (its content pages, fixed routes and every installed app's pages). */
export type BlockPageFrom = 'app' | 'store';
export type BlockPropType = 'text' | 'textarea' | 'url' | 'number' | 'boolean' | 'select' | 'page' | BlockPickerType;
/** A prop of a block: a field the host's editor renders, whose value reaches the block. */
export interface BlockProp {
  id: string;
  type: BlockPropType;
  label: string;
  description?: string;
  default?: string | number | boolean;
  options?: { value: string; label: string }[];
  min?: number;
  /** A number's maximum, or the most records a list picker takes (default 10). */
  max?: number;
  /** A record or records picker's collection: one of the app's own (`apps/<app>/<collection>`). */
  collection?: string;
  /** A page prop's pages (default store). It has no default: unset, the block uses its own page. */
  from?: BlockPageFrom;
  /** false: a text or textarea value that is the same in every language, so merchants don't translate it. */
  localized?: false;
}

/**
 * Where the editor offers to add a block, on the merchant's say-so: a page type from its `pages`, after or before a
 * section type, and for an inline block the section type to add it inside.
 */
export interface BlockPosition {
  page: BlockPage;
  after?: string;
  before?: string;
  section?: string;
}

/**
 * What a host's editor renders a block from, never a shopper's data: exactly one of `source` (one of the same app's
 * `storefront.data` ids, meaning that source's declared sample) and `data`, and for the canvas's stand-in when no frame
 * runs, `image` (on Swell's CDN; a `frontend://` file is accepted and left out, as push doesn't upload it yet) and
 * `height` (px).
 */
export interface BlockSample {
  source?: string;
  data?: unknown;
  image?: string;
  height?: number;
}

/** A block an app declares. `component` is set for a block whose render is "component". */
export interface Block {
  id: string;
  label: string;
  description?: string;
  icon?: string;
  pages?: BlockPage[];
  placements?: BlockPlacement[];
  position?: BlockPosition;
  props?: BlockProp[];
  component?: string;
  sample?: BlockSample;
}

/** One app's blocks, as a host uses them. */
export interface AppBlocks {
  /** The installation's app slug. */
  app: string;
  name: string;
  /** The exact https URL of the app's script; absent for an app of `component` blocks only. */
  script?: string;
  integrity?: string;
  /** Third-party https origins its script calls (connect-src). */
  connect: string[];
  /** Third-party https origins, or "data:", its script loads images from (img-src). */
  img: string[];
  blocks: Block[];
  /** An app with `component` blocks: its installation's frontend origin, where their frames load (frame-src). */
  frame?: string;
  /** ...and its app record id. */
  appId?: string;
  /** Its app record's icon, on Swell's CDN. */
  icon?: string;
}

export type ReadResult = { ok: true; app: AppBlocks } | { ok: false; problem: string };

export const BLOCK_LIMITS = Object.freeze({
  /** Apps a host reads from one store. */
  apps: 10,
  /** Blocks per app (more are left out). */
  blocks: 20,
  /** Props per block. */
  props: 20,
  /** Options per select prop. */
  options: 50,
  /** connect and img origins, each. */
  sources: 10,
  /** Characters of a label or a name. */
  label: 80,
  /** Characters of a description. */
  description: 300,
  /** Characters of a text prop's default. */
  textDefault: 500,
  /** Records a list picker may take (its `max`; 10 when unset). */
  picked: 50,
  /** Characters of the script URL. */
  url: 500,
  /** Bytes of a block's sample `data` as JSON. */
  sampleData: 8 * 1024,
  /** Pixels of a block's sample `height`, at least and at most. */
  sampleHeightMin: 40,
  sampleHeightMax: 1200,
});

const APP_ID_RE = /^[a-z0-9_-]{1,40}$/;
const BLOCK_ID_RE = /^[a-z0-9_]{1,40}$/;
// No characters a CSP source list or an HTML attribute would read otherwise (space, ';', ',', quotes).
const SCRIPT_RE = /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?\/[A-Za-z0-9._~/%-]*(?:\?[A-Za-z0-9._~=&%-]*)?$/;
const ORIGIN_RE = /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/;
const INTEGRITY_RE = /^(?:sha256-[A-Za-z0-9+/]{43}=|sha384-[A-Za-z0-9+/]{64}|sha512-[A-Za-z0-9+/]{86}==)$/;
const ENTRY_KEYS = new Set(['version', 'app', 'name', 'script', 'integrity', 'connect', 'img', 'blocks']);
const DECLARED_KEYS = new Set(['version', 'script', 'integrity', 'connect', 'img', 'blocks']);
const BLOCK_KEYS = new Set(['id', 'label', 'description', 'icon', 'render', 'component', 'pages', 'placements', 'position', 'props', 'sample']);
const SAMPLE_KEYS = new Set(['source', 'data', 'image', 'height']);
const SAMPLE_SOURCE_RE = /^[a-z0-9_]{1,40}$/;
// The image hosts load (Swell's CDN), and the declaration's own file before push uploads it
const SAMPLE_IMAGE_RE = /^https:\/\/cdn\.swell\.store\/[A-Za-z0-9._~/%-]{1,400}$/;
const SAMPLE_FILE_RE = /^frontend:\/\/[A-Za-z0-9._~/-]{1,200}\.(?:png|webp|jpe?g)$/i;
const POSITION_KEYS = new Set(['page', 'after', 'before', 'section']);
const SECTION_TYPE_RE = /^[a-z][a-z0-9_]{0,39}$/;
const COMPONENT_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PROP_KEYS = new Set(['id', 'type', 'label', 'description', 'default', 'options', 'min', 'max', 'collection', 'from', 'localized']);
const PROP_TYPES = new Set(['text', 'textarea', 'url', 'number', 'boolean', 'select', 'page']);
const PAGE_FROM = new Set(['app', 'store']);
const PICKER_TYPES = new Set(['product', 'products', 'category', 'categories', 'record', 'records']);
const LIST_PICKER_TYPES = new Set(['products', 'categories', 'records']);
const COLLECTION_RE = /^[a-z][a-z0-9_-]{0,63}$/;
// The store's own models: Swell answers apps/<app>/<name> with one of these when the app has no collection of that name.
// The platform's list (schema-api-server api/admin/features/apps/storefront-embeds.js): the com API's models, the reserved
// models (events, notifications, settings), the content models (content_<name>) and the legacy com models still deployed
// (blogs, downloads, pages, webhooks). The platform also refuses the store's custom models and other deployed models at push,
// which no list here can know
const STANDARD_COLLECTIONS = new Set(['accounts', 'adsignals', 'async', 'attributes', 'base', 'blogs', 'carts', 'categories', 'contacts', 'content', 'content_blog-categories', 'content_blogs', 'content_pages', 'coupons', 'credits', 'downloads', 'events', 'giftcards', 'invoices', 'notifications', 'orders', 'pages', 'payments', 'products', 'promotions', 'purchaselinks', 'redirects', 'reportslices', 'returns', 'settings', 'shipments', 'smsmessages', 'subscriptions', 'visitors', 'webhooks']);
const PROP_ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const ICON_RE = /^[a-z0-9-]{1,40}$/;
const FRONTEND_LINK = 'frontend://';
const RECORD_ID_RE = /^[a-f0-9]{24}$/;
const STORE_ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const ICON_URL_RE = /^https:\/\/cdn\.(?:swell\.store|schema\.io)\/[A-Za-z0-9._~/%-]{1,400}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
// Text a host shows as is: control characters dropped and spaces collapsed, 1 to max characters.
const text = (v: unknown, max: number = BLOCK_LIMITS.label): string | null => {
  if (typeof v !== 'string') return null;
  // whitespace (newlines, tabs) becomes one space; other control characters go
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  return s && s.length <= max ? s : null;
};

// The https URL as it would be loaded, when it is exactly its normalized form and safe in a CSP source list.
function scriptUrl(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > BLOCK_LIMITS.url || !SCRIPT_RE.test(v)) return null;
  try {
    return new URL(v).href === v ? v : null;
  } catch {
    return null;
  }
}

function origins(v: unknown, data: boolean): string[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > BLOCK_LIMITS.sources) return null;
  return v.every((x) => typeof x === 'string' && (ORIGIN_RE.test(x) || (data && x === 'data:'))) ? [...new Set(v as string[])] : null;
}

// A record picker: the app's own collection for record and records, at most BLOCK_LIMITS.picked on a list, no default
function pickerOf(v: Record<string, unknown>, id: string, type: BlockPickerType, label: string, description: string | undefined): BlockProp | string {
  const list = LIST_PICKER_TYPES.has(type);
  const own = type === 'record' || type === 'records';
  if (own ? typeof v.collection !== 'string' || !COLLECTION_RE.test(v.collection) || STANDARD_COLLECTIONS.has(v.collection) : v.collection !== undefined) {
    return `(${id}).collection names one of the app's own collections (${COLLECTION_RE.source}, not a standard model's name such as products), on a record or records prop only`;
  }
  const max = v.max;
  if (v.min !== undefined || (max !== undefined && (!list || !Number.isInteger(max) || (max as number) < 1 || (max as number) > BLOCK_LIMITS.picked))) {
    return `(${id}).max is the most records a list picker takes, an integer from 1 to ${BLOCK_LIMITS.picked}; a picker has no min`;
  }
  if (v.options !== undefined) return `(${id}).options are a select prop's`;
  if (v.default !== undefined) return `(${id}).default isn't allowed on a record picker`;
  return {
    id, type, label, ...(description ? { description } : {}), ...(list ? { max: (max as number | undefined) ?? 10 } : {}),
    ...(own ? { collection: v.collection as string } : {}),
  };
}

function propOf(v: unknown): BlockProp | string {
  if (!isObj(v) || Object.keys(v).some((k) => !PROP_KEYS.has(k))) return 'must be {id, type, label, description?, default?, options?, min?, max?, collection?, from?, localized?}';
  const { id, type, min, max, default: d } = v;
  if (typeof id !== 'string' || !PROP_ID_RE.test(id)) return 'id must match [A-Za-z][A-Za-z0-9_]{0,39}';
  if (typeof type !== 'string' || (!PROP_TYPES.has(type) && !PICKER_TYPES.has(type))) return `(${id}).type must be text, textarea, url, number, boolean, select, page, product, products, category, categories, record or records`;
  const label = text(v.label);
  if (label === null) return `(${id}).label must be text of 1 to ${BLOCK_LIMITS.label} characters`;
  const description = v.description === undefined ? undefined : text(v.description, BLOCK_LIMITS.description);
  if (description === null) return `(${id}).description must be text of 1 to ${BLOCK_LIMITS.description} characters`;
  if (v.from !== undefined && (type !== 'page' || !PAGE_FROM.has(v.from as string))) return `(${id}).from must be app or store, of a page prop only`;
  // false: a text or textarea value that is the same in every language (true, the default, may be stated)
  if (v.localized !== undefined && ((type !== 'text' && type !== 'textarea') || typeof v.localized !== 'boolean')) {
    return `(${id}).localized must be false (or true, the default), of a text or textarea prop only`;
  }
  if (PICKER_TYPES.has(type)) return pickerOf(v, id, type as BlockPickerType, label, description);
  if (v.collection !== undefined) return `(${id}).collection is a record or records prop's`;
  const num = (x: unknown) => x === undefined || (typeof x === 'number' && Number.isFinite(x));
  if ((min !== undefined || max !== undefined) && (type !== 'number' || !num(min) || !num(max) || (min as number) > (max as number))) {
    return `(${id}).min and max are numbers (min at most max) of a number prop`;
  }
  let options: { value: string; label: string }[] | undefined;
  if (type === 'select') {
    const list = Array.isArray(v.options) && v.options.length <= BLOCK_LIMITS.options ? v.options : [];
    options = [];
    for (const o of list) {
      const optionLabel = isObj(o) ? text(o.label) : null;
      if (!isObj(o) || typeof o.value !== 'string' || !o.value || o.value.length > BLOCK_LIMITS.label || optionLabel === null || Object.keys(o).some((k) => k !== 'value' && k !== 'label')) break;
      if (options.some((x) => x.value === o.value)) break;
      options.push({ value: o.value, label: optionLabel });
    }
    if (!options.length || options.length !== list.length) return `(${id}).options must be 1 to ${BLOCK_LIMITS.options} {value, label}, each value once`;
  } else if (v.options !== undefined) return `(${id}).options are a select prop's`;
  // Unset, a page prop means the block's own page
  if (type === 'page' && d !== undefined) return `(${id}).default isn't allowed on a page prop`;
  const ok = d === undefined || (
    type === 'boolean' ? typeof d === 'boolean'
      : type === 'number' ? typeof d === 'number' && Number.isFinite(d) && !(typeof min === 'number' && d < min) && !(typeof max === 'number' && d > max)
        : type === 'select' ? options!.some((o) => o.value === d)
          : typeof d === 'string' && d.length <= BLOCK_LIMITS.textDefault);
  if (!ok) return `(${id}).default must be a value of its type`;
  return {
    id, type: type as BlockPropType, label, ...(description ? { description } : {}), ...(d !== undefined ? { default: d as string | number | boolean } : {}),
    ...(options ? { options } : {}), ...(min !== undefined ? { min: min as number } : {}), ...(max !== undefined ? { max: max as number } : {}),
    ...(type === 'page' ? { from: (v.from as BlockPageFrom | undefined) ?? 'store' } : {}),
    ...(v.localized === false ? { localized: false as const } : {}),
  };
}

function positionOf(p: unknown, block: Pick<Block, 'pages' | 'placements'>): BlockPosition | string {
  if (!isObj(p) || Object.keys(p).some((k) => !POSITION_KEYS.has(k))) return 'must be {page, after?, before?, section?}';
  const { page, after, before, section } = p;
  if (!BLOCK_PAGES.includes(page as BlockPage) || !blockAllowedOn(block, page as BlockPage)) return 'page must be a page type the block goes on';
  for (const [key, value] of Object.entries({ after, before, section })) {
    if (value !== undefined && (typeof value !== 'string' || !SECTION_TYPE_RE.test(value))) return `${key} must be a type name (${SECTION_TYPE_RE.source})`;
  }
  if (after !== undefined && before !== undefined) return 'sets after or before, not both';
  const inline = blockPlacedAs(block, 'inline');
  if (section !== undefined ? !inline : inline && !blockPlacedAs(block, 'section')) {
    return 'section names the section type an inline block goes inside, and is required when it is inline only';
  }
  return {
    page: page as BlockPage, ...(after !== undefined ? { after: after as string } : {}), ...(before !== undefined ? { before: before as string } : {}),
    ...(section !== undefined ? { section: section as string } : {}),
  };
}

const jsonBytes = (v: unknown): number => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? Infinity : new TextEncoder().encode(s).length;
  } catch {
    return Infinity;
  }
};

function sampleOf(v: unknown): BlockSample | string {
  if (!isObj(v) || Object.keys(v).some((k) => !SAMPLE_KEYS.has(k))) return 'must be {source | data, image?, height?}';
  const source = Object.hasOwn(v, 'source');
  if (source === Object.hasOwn(v, 'data')) return 'must have exactly one of source and data';
  if (source && (typeof v.source !== 'string' || !SAMPLE_SOURCE_RE.test(v.source))) return 'source must name one of the app\'s storefront.data sources';
  if (!source && jsonBytes(v.data) > BLOCK_LIMITS.sampleData) return `data must be JSON of at most ${BLOCK_LIMITS.sampleData} bytes`;
  if (v.image !== undefined && (typeof v.image !== 'string' || !(SAMPLE_IMAGE_RE.test(v.image) || SAMPLE_FILE_RE.test(v.image)))) {
    return 'image must be a frontend:// PNG, WebP or JPEG file, or its address on Swell\'s CDN';
  }
  const min = BLOCK_LIMITS.sampleHeightMin;
  const max = BLOCK_LIMITS.sampleHeightMax;
  if (v.height !== undefined && !(Number.isInteger(v.height) && (v.height as number) >= min && (v.height as number) <= max)) {
    return `height must be a whole number of pixels from ${min} to ${max}`;
  }
  return {
    ...(source ? { source: v.source as string } : { data: v.data }),
    ...(typeof v.image === 'string' && SAMPLE_IMAGE_RE.test(v.image) ? { image: v.image } : {}),
    ...(v.height !== undefined ? { height: v.height as number } : {}),
  };
}

function blockOf(b: unknown, onProblem?: (message: string) => void): Block | string {
  const label = isObj(b) ? text(b.label) : null;
  if (!isObj(b) || typeof b.id !== 'string' || !BLOCK_ID_RE.test(b.id) || label === null || Object.keys(b).some((k) => !BLOCK_KEYS.has(k))) {
    return 'must be {id: [a-z0-9_]{1,40}, label, description?, icon?, render?, component?, pages?, placements?, position?, props?, sample?}';
  }
  const description = b.description === undefined ? undefined : text(b.description, BLOCK_LIMITS.description);
  if (description === null) return `(${b.id}).description must be text of 1 to ${BLOCK_LIMITS.description} characters`;
  if (b.icon !== undefined && (typeof b.icon !== 'string' || !ICON_RE.test(b.icon))) return `(${b.id}).icon must match [a-z0-9-]{1,40}`;
  if (b.render !== undefined && b.render !== 'script' && b.render !== 'component') return `(${b.id}).render must be "script" or "component"`;
  const component = b.render === 'component';
  if (component ? typeof b.component !== 'string' || !COMPONENT_RE.test(b.component) : b.component !== undefined) {
    return `(${b.id}).component names a component (${COMPONENT_RE.source}) of a block whose render is "component", and only of one`;
  }
  const pages = b.pages;
  if (pages !== undefined && (!Array.isArray(pages) || !pages.length || pages.some((x, i) => !BLOCK_PAGES.includes(x as BlockPage) || pages.indexOf(x) !== i))) {
    return `(${b.id}).pages must be a non-empty list of ${BLOCK_PAGES.join(', ')}, each once`;
  }
  const placements = b.placements;
  if (placements !== undefined && (!Array.isArray(placements) || !placements.length || placements.some((x, i) => !BLOCK_PLACEMENTS.includes(x as BlockPlacement) || placements.indexOf(x) !== i))) {
    return `(${b.id}).placements must be a non-empty list of ${BLOCK_PLACEMENTS.join(', ')}, each once`;
  }
  // A position only steers the editor's offer, so one that breaks its rules is left out and the block kept
  const position = b.position === undefined ? undefined : positionOf(b.position, { pages: pages as BlockPage[] | undefined, placements: placements as BlockPlacement[] | undefined });
  if (typeof position === 'string') onProblem?.(`(${b.id}).position ${position}; left out`);
  // A sample only steers the editor too
  const sample = b.sample === undefined ? undefined : sampleOf(b.sample);
  if (typeof sample === 'string') onProblem?.(`(${b.id}).sample ${sample}; left out`);
  if (b.props !== undefined && (!Array.isArray(b.props) || b.props.length > BLOCK_LIMITS.props)) return `(${b.id}).props must be a list of at most ${BLOCK_LIMITS.props}`;
  const props: BlockProp[] = [];
  for (const [i, p] of ((b.props as unknown[] | undefined) ?? []).entries()) {
    const prop = propOf(p);
    if (typeof prop === 'string') return `(${b.id}).props[${i}] ${prop}`;
    if (props.some((x) => x.id === prop.id)) return `(${b.id}).props[${i}].id ${prop.id} is listed twice`;
    props.push(prop);
  }
  return {
    id: b.id, label, ...(description ? { description } : {}), ...(b.icon ? { icon: b.icon as string } : {}),
    ...(pages !== undefined ? { pages: pages as BlockPage[] } : {}), ...(placements !== undefined ? { placements: placements as BlockPlacement[] } : {}),
    ...(position !== undefined && typeof position !== 'string' ? { position } : {}), ...(b.props !== undefined ? { props } : {}), ...(component ? { component: b.component as string } : {}),
    ...(sample !== undefined && typeof sample !== 'string' ? { sample } : {}),
  };
}

export interface ReadOptions {
  /**
   * The installation origin and app record id of an installed app: its `component` blocks need them (their frames load
   * there). Without them, `component` blocks are left out (onProblem says so) and only `script` blocks stay.
   */
  frame?: { origin: string; appId: string };
  /** Where the problem is, for messages (default: the app's id). */
  at?: string;
  /** Problems that leave part of the declaration out but keep the rest. */
  onProblem?: (message: string) => void;
  /** Apps already read for this page or store: a second declaration of the same app is refused. */
  seen?: ReadonlySet<string>;
}

/**
 * One app's blocks from an entry of the form `{version?, app, name, script?, integrity?, connect?, img?, blocks}`,
 * `script` being the exact https URL to load. A broken rule refuses the whole entry, naming it.
 */
export function readAppBlocks(v: unknown, options: ReadOptions = {}): ReadResult {
  const at = options.at ?? 'the app\'s storefront.embeds';
  const fail = (problem: string): ReadResult => ({ ok: false, problem });
  if (!isObj(v)) return fail(`${at} is not an object`);
  const extra = Object.keys(v).find((k) => !ENTRY_KEYS.has(k));
  if (extra !== undefined) return fail(`${at} has an unknown key ${JSON.stringify(extra.slice(0, 40))}`);
  const { app, integrity } = v;
  if (v.version !== undefined && v.version !== 1) return fail(`${at}.version ${JSON.stringify(v.version).slice(0, 20)} is not one this storefront reads (1)`);
  if (typeof app !== 'string' || !APP_ID_RE.test(app)) return fail(`${at}.app must match [a-z0-9_-]{1,40}`);
  if (options.seen?.has(app)) return fail(`${at}.app ${app} is listed twice`);
  const name = text(v.name);
  if (name === null) return fail(`${at} (${app}).name must be text of 1 to ${BLOCK_LIMITS.label} characters`);
  const script = v.script === undefined ? undefined : scriptUrl(v.script);
  if (script === null) return fail(`${at} (${app}).script must be an https URL in normal form`);
  if (integrity !== undefined && (typeof integrity !== 'string' || !INTEGRITY_RE.test(integrity))) return fail(`${at} (${app}).integrity must be sha256-, sha384- or sha512-<base64>`);
  const connect = origins(v.connect, false);
  if (connect === null) return fail(`${at} (${app}).connect must be a list of at most ${BLOCK_LIMITS.sources} https origins`);
  const img = origins(v.img, true);
  if (img === null) return fail(`${at} (${app}).img must be a list of at most ${BLOCK_LIMITS.sources} https origins or "data:"`);
  if (!Array.isArray(v.blocks) || !v.blocks.length) return fail(`${at} (${app}).blocks must be a non-empty list`);
  if (v.blocks.length > BLOCK_LIMITS.blocks) options.onProblem?.(`${at} (${app}) has ${v.blocks.length} blocks; only the first ${BLOCK_LIMITS.blocks} are used`);
  const blocks: Block[] = [];
  const dropped: string[] = [];
  for (const [i, b] of v.blocks.slice(0, BLOCK_LIMITS.blocks).entries()) {
    const block = blockOf(b, (message) => options.onProblem?.(`${at} (${app}).blocks[${i}] ${message}`));
    if (typeof block === 'string') return fail(`${at} (${app}).blocks[${i}] ${block}`);
    if (blocks.some((x) => x.id === block.id) || dropped.includes(block.id)) return fail(`${at} (${app}).blocks[${i}].id ${block.id} is listed twice`);
    if (isComponentBlock(block) && !options.frame) dropped.push(block.id);
    else blocks.push(block);
  }
  if (dropped.length) options.onProblem?.(`${at} (${app}) blocks ${dropped.join(', ')} render as components, which only an installed app's declaration can offer; left out`);
  if (!blocks.length) return fail(`${at} (${app}) has no blocks this storefront shows`);
  if (hasScriptBlocks({ blocks }) && script === undefined) return fail(`${at} (${app}).script is required for its script blocks`);
  const framed = options.frame && blocks.some(isComponentBlock) ? { frame: options.frame.origin, appId: options.frame.appId } : {};
  return { ok: true, app: { app, name, ...(script !== undefined ? { script } : {}), ...(integrity ? { integrity: integrity as string } : {}), connect, img, blocks, ...framed } };
}

/**
 * The origin of an installation's frontend, where its block script and component frames load: Swell serves it at
 * `<store>--<installation>--app` on the store's own domain, the host of `adminUrl` (a storefront request's verified
 * context) less its first label. A loopback `adminUrl` (local mocks) gives `swell.test`. null: any other host, or ids
 * of another form.
 */
export function appFrontendOrigin(adminUrl: string, storeId: string, installationId: string): string | null {
  if (!STORE_ID_RE.test(storeId) || !RECORD_ID_RE.test(installationId)) return null;
  let u: URL;
  try {
    u = new URL(adminUrl);
  } catch {
    return null;
  }
  const host = LOOPBACK.has(u.hostname) ? `${storeId}.swell.test` : u.host.toLowerCase();
  return host.startsWith(`${storeId}.`) ? `https://${storeId}--${installationId}--app${host.slice(storeId.length)}` : null;
}

export interface InstalledOptions {
  /** An installation's frontend origin (appFrontendOrigin), or null to leave its app out. */
  origin: (installationId: string) => string | null;
  /** Each problem, as one line (a host logs it once). */
  onProblem?: (message: string) => void;
}

/**
 * The blocks of the store's installed apps, from `GET /:clients/:self/apps` with `app` expanded: one entry per
 * installation that is neither uninstalled nor inactive and whose app declares blocks, named by the app's slug (its
 * private id without the leading underscore), its `frontend://` script on that installation's frontend. At most
 * BLOCK_LIMITS.apps; an app whose declaration breaks a rule is left out (onProblem).
 */
export function readInstalledBlocks(raw: unknown, options: InstalledOptions): AppBlocks[] {
  const out: AppBlocks[] = [];
  const seen = new Set<string>();
  for (const r of isObj(raw) && Array.isArray(raw.results) ? raw.results : []) {
    if (!isObj(r) || r.uninstalled === true || r.active === false || !isObj(r.app)) continue;
    const declared = isObj(r.app.storefront) ? r.app.storefront.embeds : undefined;
    if (declared === undefined || declared === null) continue;
    const slug = typeof r.app_private_id === 'string' ? r.app_private_id.replace(/^_/, '') : '';
    const at = `the installed app ${JSON.stringify(slug.slice(0, 40))}'s storefront.embeds`;
    if (out.length === BLOCK_LIMITS.apps) {
      options.onProblem?.(`more than ${BLOCK_LIMITS.apps} installed apps declare app embeds; only the first ${BLOCK_LIMITS.apps} are used`);
      break;
    }
    if (!isObj(declared) || Object.keys(declared).some((k) => !DECLARED_KEYS.has(k))) {
      options.onProblem?.(`${at} must be {version?, script?, integrity?, connect?, img?, blocks}; left out`);
      continue;
    }
    const base = typeof r.id === 'string' ? options.origin(r.id) : null;
    const path = typeof declared.script === 'string' && declared.script.startsWith(FRONTEND_LINK) ? declared.script.slice(FRONTEND_LINK.length).replace(/^\/+/, '') : null;
    const appId = typeof r.app_id === 'string' && RECORD_ID_RE.test(r.app_id) ? r.app_id : null;
    if (base === null || (declared.script !== undefined && path === null)) {
      options.onProblem?.(`${at}.script must be a ${FRONTEND_LINK} link on the app's frontend; left out`);
      continue;
    }
    const result = readAppBlocks(
      { ...declared, app: slug, name: r.app.name, ...(path !== null ? { script: `${base}/${path}` } : {}) },
      { at, seen, onProblem: options.onProblem, ...(appId ? { frame: { origin: base, appId } } : {}) },
    );
    if (!result.ok) {
      options.onProblem?.(`${result.problem}; left out`);
      continue;
    }
    seen.add(result.app.app);
    const iconUrl = isObj(r.app.logo_icon) && typeof r.app.logo_icon.url === 'string' && ICON_URL_RE.test(r.app.logo_icon.url) ? r.app.logo_icon.url : null;
    out.push(iconUrl ? { ...result.app, icon: iconUrl } : result.app);
  }
  return out;
}

/** Whether a block may be placed on (and rendered on) a page of that type: its `pages`, else every type but account. */
export const blockAllowedOn = (block: Pick<Block, 'pages'>, page: BlockPage): boolean => (block.pages ? block.pages.includes(page) : page !== 'account');
/** Whether a block may be placed there: its `placements`, else a section of its own only. */
export const blockPlacedAs = (block: Pick<Block, 'placements'>, placement: BlockPlacement): boolean => (block.placements ?? ['section']).includes(placement);
/** Whether a block renders as a component in a frame (render "component"). */
export const isComponentBlock = (block: Pick<Block, 'component'>): boolean => typeof block.component === 'string';
/** Whether an app has `script` blocks (its script loads on a page that holds one). */
export const hasScriptBlocks = (app: Pick<AppBlocks, 'blocks'>): boolean => app.blocks.some((b) => !isComponentBlock(b));

/**
 * A block's props with each unset prop's default: a new instance's settings (no props), or a placed block's settings
 * with defaults the app added later. A value already set stays, an empty one too; pickers and page props have no
 * default, so they stay unset.
 */
export function fillBlockDefaults(block: Pick<Block, 'props'>, props: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = { ...props };
  for (const p of block.props ?? []) if (p.default !== undefined && out[p.id] === undefined) out[p.id] = p.default;
  return out;
}

/**
 * The CSP sources a page adds for its blocks. scripts: the apps whose `script` blocks it holds (or may show, in a cart
 * drawer); frames: those whose `component` blocks it holds. A script URL is a source without its query (CSP sources
 * have none).
 */
export function blockCspSources(scripts: readonly AppBlocks[], frames: readonly AppBlocks[] = []): { scriptSrc: string[]; connectSrc: string[]; imgSrc: string[]; frameSrc: string[] } {
  const uniq = (xs: string[]) => [...new Set(xs)];
  return {
    scriptSrc: uniq(scripts.flatMap((e) => {
      if (!e.script) return [];
      const u = new URL(e.script);
      return [u.origin + u.pathname];
    })),
    connectSrc: uniq(scripts.flatMap((e) => e.connect)),
    imgSrc: uniq(scripts.flatMap((e) => e.img)),
    frameSrc: uniq(frames.flatMap((e) => (e.frame ? [e.frame] : []))),
  };
}

// ---- The block registry (in the page) ----

/** What every `script` block's mount gets about the page. */
export interface BlockStorefront {
  storeId: string;
  storefrontId: string;
  locale?: string;
  currency?: string;
  mode: 'live' | 'preview';
}

/** The page a block is mounted on: its page type and, when it has one, its Swell record's id. */
export interface BlockPageContext {
  type: BlockPage;
  /** The record's id on a product, category, content page or blog post page. */
  id?: string;
  /**
   * On a product page with options to pick: what the shopper has picked in the page's product form, kept up to date
   * (`onPageChange`, or a component's next render). Absent elsewhere, in an editor, and from a host that doesn't say.
   */
  selection?: BlockSelection;
}

/** The options picked on a product page: the choice alone, never what a shopper typed (a name to engrave) or who they are. */
export interface BlockSelection {
  /** The variant with exactly these values; absent while no variant matches, or the product has none. */
  variant_id?: string;
  /** Each option with a value picked, in the form's order; an option waiting for its choice, or a box left unticked, isn't listed. */
  options: readonly BlockSelectedOption[];
}
export interface BlockSelectedOption {
  /** The option's id, and its picked value's (the value's name when it has no id). */
  id: string;
  value_id: string;
  /** Their names in the page's language, when the host knows them. */
  name?: string;
  value?: string;
}

export interface BlockMountContext {
  props: Record<string, unknown>;
  app: string;
  block: string;
  storefront: BlockStorefront;
  /** The app proxy's base path on this page's origin. */
  proxy: string;
  /** The storefront's own public key, once the platform issues one. Never a key of the host's own installation. */
  publicKey?: string;
  /** The page the block is on; a block in a cart drawer gets `{ type: 'cart' }`. Absent when the host doesn't say. */
  page?: BlockPageContext;
  /**
   * Calls the handler with the block's `page` each time it changes while the block is mounted: a shopper picking another
   * option on a product page (`page.selection`). `context.page` is the new one by then too. Returns a function that
   * removes the handler; a block that leaves the page loses its handlers by itself. Absent from an older host.
   */
  onPageChange?(handler: (page: BlockPageContext) => void): () => void;
}

export interface BlockRegistration {
  app: string;
  blocks: Record<string, { mount(element: HTMLElement, context: BlockMountContext): void | (() => void) }>;
}

/** The page each block is on: one for the whole page, or a function of the mount element. */
export type BlockPageOption = BlockPageContext | ((element: Element) => BlockPageContext | undefined);

/** What starting the blocks returns: call it to stop them and clean every block up. */
export interface BlockRuntime {
  (): void;
  /**
   * The page changed under its blocks: a shopper picked another option (`page.selection`). Each mounted block whose own
   * page differs is told, and blocks mounted later start with it. Takes what the `page` option takes; a mounted block
   * for which that is undefined keeps the page it has.
   */
  setPage(page: BlockPageOption | undefined): void;
}

export interface BlockRegistryOptions {
  /** The apps whose scripts this page loads: a registration of any other app is ignored. */
  apps: readonly string[];
  storefront: BlockStorefront;
  publicKey?: string;
  /**
   * The page each block is on: one for the whole page, or a function of the mount element (a cart drawer's blocks get
   * `{ type: 'cart' }`). Mounts get no `page` when it's absent or the function returns undefined.
   */
  page?: BlockPageOption;
  /** The mount element's id attribute (default `data-app-block`; the props are always in `data-app-props`). */
  attribute?: string;
  /** The document (default: the global one). */
  document?: Document;
}

declare global {
  interface Window {
    SwellAppBlocks?: BlockRegistration[] | { push(...registrations: BlockRegistration[]): void };
  }
}

/**
 * Starts the page's block registry: `window.SwellAppBlocks` becomes an object whose `push` registers an app's blocks
 * (an array an app script pushed to before is registered too). Each registered block mounts on every matching element
 * now and added later, once per element; its cleanup runs when the element leaves the page, and when its props change
 * (the block then mounts again). Returns a function that stops the registry and cleans up every block, with `setPage` for
 * a page that changes under its blocks.
 */
export function startBlockRegistry(options: BlockRegistryOptions): BlockRuntime {
  const doc = options.document ?? document;
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  if (!win) throw new Error('startBlockRegistry needs a document with a window');
  const attribute = options.attribute ?? 'data-app-block';
  const selector = `[${attribute}][data-app-props]`;
  const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
  const registered: Record<string, BlockRegistration['blocks']> = Object.create(null);
  // each mounted element: the props it mounted with, its cleanup, its context and who waits for a new page
  interface Mounted { props: string; cleanup?: () => void; context?: BlockMountContext; handlers: Set<(page: BlockPageContext) => void> }
  const mounted = new Map<Element, Mounted>();
  let current = options.page;
  const pageOf = (el: Element) => (typeof current === 'function' ? current(el) : current);

  const cleanup = (el: Element) => {
    const m = mounted.get(el);
    mounted.delete(el);
    m?.handlers.clear();
    if (m?.cleanup) {
      try {
        m.cleanup();
      } catch (e) {
        console.error(e);
      }
    }
  };
  const mount = (el: Element) => {
    const raw = el.getAttribute('data-app-props') ?? '';
    const was = mounted.get(el);
    if (was && was.props === raw) return;
    if (was) cleanup(el);
    const id = el.getAttribute(attribute) ?? '';
    const slash = id.indexOf('/');
    const app = id.slice(0, slash);
    const block = id.slice(slash + 1);
    if (slash < 1 || !has(registered, app) || !has(registered[app], block)) return;
    const definition = registered[app][block];
    if (!definition || typeof definition.mount !== 'function') return;
    let props: unknown;
    try {
      props = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isObj(props)) return;
    const entry: Mounted = { props: raw, handlers: new Set() };
    mounted.set(el, entry);
    try {
      const page = pageOf(el);
      entry.context = {
        props, app, block, storefront: options.storefront, proxy: `/.swell/apps/${app}`,
        ...(options.publicKey ? { publicKey: options.publicKey } : {}), ...(page ? { page } : {}),
        onPageChange(handler) {
          if (mounted.get(el) === entry) entry.handlers.add(handler);
          return () => void entry.handlers.delete(handler);
        },
      };
      const off = definition.mount(el as HTMLElement, entry.context);
      if (typeof off === 'function') entry.cleanup = off;
    } catch (e) {
      console.error(e);
    }
  };
  const scan = () => {
    doc.querySelectorAll(selector).forEach(mount);
    for (const el of [...mounted.keys()]) if (!el.isConnected || !el.matches(selector)) cleanup(el);
  };
  const add = (x: unknown) => {
    if (!isObj(x) || typeof x.app !== 'string' || !options.apps.includes(x.app) || has(registered, x.app) || !isObj(x.blocks)) return;
    registered[x.app] = x.blocks as BlockRegistration['blocks'];
    scan();
  };

  const queued = win.SwellAppBlocks;
  win.SwellAppBlocks = { push: (...registrations: BlockRegistration[]) => registrations.forEach(add) };
  if (Array.isArray(queued)) queued.forEach(add);
  const observer = new win.MutationObserver(scan);
  observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-app-props', attribute] });
  const stop = () => {
    observer.disconnect();
    for (const el of [...mounted.keys()]) cleanup(el);
  };
  return Object.assign(stop, {
    setPage(page: BlockPageOption | undefined) {
      current = page;
      for (const [el, { context, handlers }] of [...mounted]) {
        const next = pageOf(el);
        if (!next || !context || JSON.stringify(next) === JSON.stringify(context.page)) continue;
        context.page = next;
        for (const handler of [...handlers]) {
          try {
            handler(next);
          } catch (e) {
            console.error(e);
          }
        }
      }
    },
  });
}

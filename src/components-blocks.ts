// The host of `component` storefront app blocks (the app block standard v1, 4.5): each block's App Component mounts in
// a frame on its app's installation origin, now and whenever its element is added (a cart drawer), with the block's
// props as params and the storefront, theme tokens and page as context; it unmounts when the element leaves the page, and
// mounts again when its props change. The fallback stays until the frame is ready, then the host hides it. A block whose
// component can't start (its app was removed or renamed it since the page was made, its list or its frame can't be
// reached, it fails as it loads) is tried again after RETRY_MS and longer each time, RETRIES times, then not until its props
// change or the page loads again: taking its frame away is itself a change of the page the host sees.
import { createComponents } from './components-client.js';
import type { BlockPageContext, BlockPageOption, BlockRuntime } from './blocks.js';
import type { ComponentHandle } from './components-host.js';
import type { ComponentTheme, ComponentToken } from './components-types.js';

/** The theme tokens a host passes as `context.tokens` (the standard's --swell-* custom properties, without the prefix). */
export const BLOCK_TOKENS = Object.freeze(['color-text', 'color-muted', 'color-background', 'color-surface', 'color-accent', 'color-on-accent', 'color-border', 'font-body', 'font-heading', 'radius', 'space']);

// The first pause before a block that couldn't start is tried again; each next one is four times as long: 5, 20, 80, 320 s
const RETRY_MS = 5_000;
const RETRIES = 4;
/** A block that couldn't start: what it was asked to show, how often it failed, and whether it still waits */
interface Failure { key: string; tries: number; waiting: boolean; timer?: ReturnType<typeof setTimeout> }

export interface ComponentBlocksOptions {
  storeId: string;
  /** For the SDK's component list. A placeholder when `url` names the host's own list route, which reads with its key. */
  publicKey: string;
  /** Base of the component list (`<url>/api/apps/<app>/components`). Defaults to the store's storefront API. */
  url?: string;
  /** The block's component token (a storefront host fetches `/.swell/component-token?app=<app>`). */
  getToken: (app: string) => Promise<ComponentToken>;
  /** The page's `component` blocks by `"<app>/<block>"`: the component and the frame's accessible title. */
  blocks: Readonly<Record<string, { component: string; title: string }>>;
  /** `context.storefront`, as `script` blocks get it. Its `locale`, the page's language, is each component's `props.locale` too. */
  storefront: Readonly<Record<string, unknown>>;
  /**
   * `context.page`, as `script` blocks get it: the page type and, on a product, category, content page or blog post
   * page, its record's id. A function of the mount element tells a cart drawer's blocks apart (`{ type: 'cart' }`).
   * Components get no `page` when it's absent or the function returns undefined.
   */
  page?: BlockPageOption;
  /**
   * The color theme where a block sits (`props.theme`), light by default. A function of the mount element tells a dark
   * section's blocks apart. Read when a block mounts.
   */
  theme?: ComponentTheme | ((element: Element) => ComponentTheme | undefined);
  /** The mount element's id attribute (default `data-app-block`). */
  attribute?: string;
  /** Set on a mount element once its frame is ready (default `data-app-frame-ready`): hide the fallback with it. */
  readyAttribute?: string;
  /** Class of the element the frame mounts in, appended to the mount element (default `swell-app-frame`). */
  frameClass?: string;
  /** The document (default: the global one). */
  document?: Document;
}

/**
 * Mounts the page's `component` blocks, and keeps them in step with the page. A `script` block (not in `blocks`) is
 * left alone. A block that can't start is tried again after 5, 20, 80 and 320 seconds. Returns a function that stops and
 * unmounts every block, with `setPage` for a page that changes under its blocks: each component renders again with the new
 * `context.page`.
 */
export function startComponentBlocks(options: ComponentBlocksOptions): BlockRuntime {
  const doc = options.document ?? document;
  const win = doc.defaultView;
  if (!win) throw new Error('startComponentBlocks needs a document with a window');
  const attribute = options.attribute ?? 'data-app-block';
  const ready = options.readyAttribute ?? 'data-app-frame-ready';
  const frameClass = options.frameClass ?? 'swell-app-frame';
  const selector = `[${attribute}][data-app-props]`;
  const list = () => createComponents({ storeId: options.storeId, publicKey: options.publicKey, url: options.url, getToken: options.getToken });
  let components = list();
  const mounted = new Map<HTMLElement, { props: string; handle: ComponentHandle<unknown>; frame: HTMLElement; page?: BlockPageContext }>();
  let current = options.page;
  const pageOf = (el: Element) => (typeof current === 'function' ? current(el) : current);
  // The blocks that couldn't start, by what they were asked to show; one with a timer, or out of tries, waits
  const failed = new Map<HTMLElement, Failure>();
  const locale = typeof options.storefront.locale === 'string' && options.storefront.locale ? options.storefront.locale : undefined;

  const tokens = (el: HTMLElement) => {
    const style = win.getComputedStyle(el);
    const out: Record<string, string> = {};
    for (const t of BLOCK_TOKENS) {
      const v = style.getPropertyValue(`--swell-${t}`).trim();
      if (v) out[t] = v;
    }
    return out;
  };
  const context = (el: HTMLElement, page: BlockPageContext | undefined) => ({ storefront: options.storefront, tokens: tokens(el), ...(page ? { page } : {}) });
  const unmount = (el: HTMLElement) => {
    const m = mounted.get(el);
    if (!m) return;
    mounted.delete(el);
    el.removeAttribute(ready);
    m.handle.unmount();
    m.frame.remove();
  };
  const recover = (el: HTMLElement) => {
    clearTimeout(failed.get(el)?.timer);
    failed.delete(el);
  };
  const pause = (el: HTMLElement, key: string) => {
    const tries = failed.get(el)?.tries ?? 0;
    const entry: Failure = { key, tries: tries + 1, waiting: true };
    if (tries < RETRIES) {
      entry.timer = setTimeout(() => {
        entry.waiting = false;
        components = list(); // which reads the app's list again: a component missing while its app updates is back in it
        scan();
      }, RETRY_MS * 4 ** tries);
    }
    failed.set(el, entry);
  };
  const mount = (el: HTMLElement) => {
    const raw = el.getAttribute('data-app-props') ?? '';
    const was = mounted.get(el);
    if (was && was.props === raw) return;
    if (was) unmount(el);
    const id = el.getAttribute(attribute) ?? '';
    const block = Object.prototype.hasOwnProperty.call(options.blocks, id) ? options.blocks[id] : undefined;
    if (!block || id.indexOf('/') < 1) return;
    let params: unknown;
    try {
      params = JSON.parse(raw);
    } catch {
      return;
    }
    if (!params || typeof params !== 'object' || Array.isArray(params)) return;
    const key = `${id} ${raw}`;
    const last = failed.get(el);
    if (last && last.key !== key) recover(el);
    else if (last?.waiting) return;
    const page = pageOf(el);
    const theme = typeof options.theme === 'function' ? options.theme(el) : options.theme;
    const frame = doc.createElement('div');
    frame.className = frameClass;
    el.append(frame);
    const handle = components.mount(frame, {
      app: id.slice(0, id.indexOf('/')),
      component: block.component,
      title: block.title,
      params: params as Record<string, unknown>,
      context: context(el, page),
      ...(locale ? { locale } : {}),
      ...(theme ? { theme } : {}),
    });
    const entry = { props: raw, handle, frame, page };
    mounted.set(el, entry);
    handle.ready.then(
      () => {
        if (mounted.get(el) !== entry) return;
        recover(el);
        el.setAttribute(ready, '');
      },
      () => {
        // it couldn't load or start, or left the page: the fallback stays
        if (mounted.get(el) !== entry) return;
        pause(el, key);
        unmount(el);
      },
    );
  };
  const scan = () => {
    doc.querySelectorAll<HTMLElement>(selector).forEach(mount);
    for (const el of [...mounted.keys()]) if (!el.isConnected || !el.matches(selector)) unmount(el);
    for (const el of [...failed.keys()]) if (!el.isConnected) recover(el);
  };
  scan();
  const observer = new win.MutationObserver(scan);
  observer.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-app-props', attribute] });
  const stop = () => {
    observer.disconnect();
    for (const el of [...failed.keys()]) recover(el);
    for (const el of [...mounted.keys()]) unmount(el);
  };
  return Object.assign(stop, {
    setPage(page: BlockPageOption | undefined) {
      current = page;
      for (const [el, entry] of mounted) {
        const next = pageOf(el);
        if (!next || JSON.stringify(next) === JSON.stringify(entry.page)) continue;
        entry.page = next;
        entry.handle.update({ context: context(el, next) });
      }
    },
  });
}

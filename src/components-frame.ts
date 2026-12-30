import type { SwellPaymentCartMethods } from '@swell/app-types/index.js';
import type { ComponentModule, ComponentProps, ComponentTheme } from './components-types.js';
import { firstTabbable } from './components-focus.js';
import { HOST_TEXT, TOKEN_HEADER, unwrap, wrap } from './components-protocol.js';
import type { FrameMessage, HostMessage, Rect, WireProps } from './components-protocol.js';

export interface FrameOptions {
  /**
   * URL of the component bundle: an ES module exporting mount, update and unmount. Relative URLs resolve against the
   * frame page. Without it the frame asks the platform: `<page path>.json` answers `{ bundleUrl }` for the build the
   * installation runs, as the platform's shell page (`component-frame.html`) expects, and `ui: { url }` when the
   * component uses the host's UI kit.
   */
  bundleUrl?: string;
  /** Render target. Defaults to #root, created when missing. */
  root?: HTMLElement;
  /** @internal Test seam: the frame window. */
  window?: Window & typeof globalThis;
  /** @internal Test seam: the host window. Defaults to window.parent. */
  parent?: Pick<Window, 'postMessage'>;
  /** @internal Test seam: loads the bundle and the UI kit. */
  importModule?: (url: string) => Promise<unknown>;
}

// #root is a flow root, so its children's margins count in the height reported to the host. The frame takes the
// content's height and never scrolls: content reaching past its edge, such as room for a focus ring, would show
// scrollbars, and their width would wrap the content and change the height again.
const BASE_STYLE = 'html,body{margin:0;padding:0;background:transparent}html{overflow:clip}#root{display:flow-root}';

function isModule(value: unknown): value is ComponentModule {
  const module = value as Partial<ComponentModule> | null;
  return !!module && typeof module.mount === 'function' && typeof module.update === 'function' && typeof module.unmount === 'function';
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

// One object for every render, so a component that depends on it sees no change
const NO_CONFIG = Object.freeze({ settings: Object.freeze({}) });

// How long the root waits for the frame's size to change before it moves anyway: a frame as large in the page as
// over the viewport never changes size
const SETTLE_MS = 1000;
// How long a check for a modal waits for an animation frame
const PAUSED_MS = 100;
// Farther than any edge of the root
const FAR = 1e6;
// How long after a request that can write settles the frame waits for another before it tells the host, so requests
// that settle close together lead to one read of the host's data
const FETCHED_MS = 100;
// The methods of `props.cart`, which the host offers as the actions `cart.<method>`
const CART_METHODS: readonly (keyof SwellPaymentCartMethods)[] = [
  'addItem', 'updateItem', 'removeItem', 'setItems', 'applyCoupon', 'removeCoupon', 'applyGiftcard', 'removeGiftcard',
  'submitOrder',
];

/** The UI kit module defines this global. */
interface SwellUI {
  configure(config: object): void;
}

interface FrameMeta {
  bundleUrl: string;
  /** The UI kit module, for a component that uses it */
  uiUrl?: string;
}

// Only the platform knows which build the installation runs, so it answers next to the shell page
async function fetchMeta(win: Window & typeof globalThis): Promise<FrameMeta> {
  const response = await win.fetch(new URL(`${win.location.pathname}.json`, win.location.href).href, { headers: { Accept: 'application/json' } });
  if (response.status === 404) throw new Error('Component not found');
  if (!response.ok) throw new Error(`Component metadata failed (${response.status})`);
  const { bundleUrl, ui } = (await response.json()) as { bundleUrl?: unknown; ui?: { url?: unknown } };
  if (typeof bundleUrl !== 'string' || !bundleUrl) throw new Error('Component metadata has no bundle URL');
  const uiUrl = typeof ui?.url === 'string' && ui.url ? new URL(ui.url, win.location.href).href : undefined;
  return { bundleUrl: new URL(bundleUrl, win.location.href).href, uiUrl };
}

/** Runs inside the component frame: connects to the host page and renders the component bundle. */
export function startComponentFrame(options: FrameOptions = {}): void {
  const win = options.window ?? window;
  const parent = options.parent ?? win.parent;
  const params = new URLSearchParams(win.location.search);
  const parentOrigin = params.get('parent');
  const channel = params.get('channel');
  if (!parentOrigin || !channel || parent === win) throw new Error('App component frames must be embedded by a Swell host');
  // Asked right away, so the answer arrives while the host handshake runs; a failure is reported when the bundle loads
  const meta = options.bundleUrl !== undefined
    ? Promise.resolve<FrameMeta>({ bundleUrl: new URL(options.bundleUrl, win.location.href).href })
    : fetchMeta(win);
  meta.catch(() => {});
  const importModule = options.importModule ?? ((url: string) => import(/* webpackIgnore: true */ /* @vite-ignore */ url));
  // The UI kit loads alongside the host handshake and the bundle. It resolves to the kit, or to null when the
  // component does not use it; it rejects when the kit fails, and the component then mounts without it.
  const kit = meta.then(({ uiUrl }) => uiUrl ? importModule(uiUrl).then(() => {
    const ui = (win as { SwellUI?: Partial<SwellUI> }).SwellUI;
    if (typeof ui?.configure !== 'function') throw new Error('the module defines no SwellUI');
    return ui as SwellUI;
  }) : null, () => null);
  kit.catch(() => {});
  const document = win.document;
  const style = document.createElement('style');
  style.textContent = BASE_STYLE;
  document.head.appendChild(style);
  // The host's text where the component sits, as an element there would inherit it. It sets the body, so `rem`
  // keeps the browser's root size, in a cascade layer declared first, so every style of the component outranks it,
  // layered or not. A value is a plain CSS value: one that could end the rule is left out.
  const hostText = document.createElement('style');
  document.head.prepend(hostText);
  const showHostText = (text: unknown) => {
    const values = typeof text === 'object' && text !== null ? (text as Record<string, unknown>) : {};
    const declarations = HOST_TEXT.flatMap((name) => {
      const value = values[name];
      return typeof value === 'string' && value && !/[;{}!<>\\]|\/\*/.test(value) ? [`${name}:${value}`] : [];
    });
    hostText.textContent = declarations.length ? `@layer swell-host{body{${declarations.join(';')}}}` : '';
  };
  let root = options.root ?? document.getElementById('root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);
  }
  const target: HTMLElement = root;

  // The frame shows the theme from its start: the host puts it in the frame's URL, which keeps the current one
  // for a reload
  let rootTheme: ComponentTheme | undefined;
  const showTheme = (theme: ComponentTheme) => {
    if (theme === rootTheme) return;
    rootTheme = theme;
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    const url = new URL(win.location.href);
    url.searchParams.set('theme', theme);
    win.history.replaceState(win.history.state, '', url.href);
  };
  showTheme(params.get('theme') === 'dark' ? 'dark' : 'light');

  let props: WireProps | null = null;
  let token: string | null = null;
  let module: ComponentModule | null = null;
  let mounting: Promise<void> | null = null;
  // The loaded UI kit, set before the first render
  let ui: SwellUI | null = null;
  let overlay = false;
  let lastHeight = -1;
  let scheduled = 0;
  let unpaused = 0;
  let mayTurnOn = false;
  // The viewport-covering element while overlay is on
  let blocker: Element | null = null;
  const handlers = new Map<string, ((data: unknown) => unknown)[]>();
  // Host actions announced in init, the namespaces of them in the props, and calls waiting for their reply
  let actions: string[] = [];
  let offered: { payment?: object; cart?: object; checkout?: object } = {};
  let calls = 0;
  const replies = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

  const post = (message: FrameMessage) => parent.postMessage(wrap(channel, message), parentOrigin);
  const fail = (error: unknown) => post({ type: 'error', message: errorMessage(error) });

  // The app origin (functions, /app-api): the token goes only there, never to third parties
  const toApp = (input: RequestInfo | URL) =>
    new URL(input instanceof Request ? input.url : String(input), win.location.href).origin === win.location.origin;
  const withToken: typeof fetch = (input, init) => {
    if (!token || !toApp(input)) return win.fetch(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set(TOKEN_HEADER, token);
    return win.fetch(input, { ...init, headers });
  };
  // A request other than GET and HEAD to the app origin may change the host's data through the app's backend: once it
  // settles, success or failure, and no other settles for FETCHED_MS, the host hears of it
  let fetched = 0;
  const settled = () => {
    win.clearTimeout(fetched);
    fetched = win.setTimeout(() => post({ type: 'fetched' }), FETCHED_MS);
  };
  const fetchWithToken: typeof fetch = (input, init) => {
    const response = withToken(input, init);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (!/^(GET|HEAD)$/i.test(method) && toApp(input)) response.then(settled, settled);
    return response;
  };

  const unknownAction = (name: string) => Promise.reject(new Error(`Unknown host action "${name}"`));
  // Sends an action the host offers and settles with its reply
  const request = <T>(name: string, data?: unknown): Promise<T> => {
    if (!actions.includes(name)) return unknownAction(name);
    const call = ++calls;
    return new Promise<T>((resolve, reject) => {
      replies.set(call, { resolve: resolve as (value: unknown) => void, reject });
      post({ type: 'call', call, name, data });
    });
  };

  // Created once, so the component gets the same functions on every render
  const callbacks = {
    // The component sees its own value before the next event; hosts only send values that change
    // elsewhere. The re-render runs in a microtask, so setValue during a render does not re-enter it
    setValue: (value: unknown) => {
      if (props) {
        props = { ...props, value };
        Promise.resolve().then(() => module?.update(target, componentProps())).catch(fail);
      }
      post({ type: 'change', value });
    },
    setValidity: (error: string | null) => post({ type: 'validity', error: typeof error === 'string' ? error : null }),
    fetch: fetchWithToken,
    on(event: string, handler: (data: unknown) => unknown) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return () => {
        handlers.set(event, (handlers.get(event) ?? []).filter(item => item !== handler));
      };
    },
    // A namespace's action (`cart.addItem`) is reached as its method only
    call<T = unknown>(name: string, data?: unknown): Promise<T> {
      return name.includes('.') ? unknownAction(name) : request<T>(name, data);
    },
  };
  // Host actions as methods, created once like the callbacks; a namespace is in the props with the methods the host
  // offers, when it offers any. A payment method sends its one argument as the action's data; a cart or checkout method
  // is the action `cart.<method>` or `checkout.<method>` and sends its arguments as a list, so a method of several
  // reaches the host whole.
  const payment = {
    createIntent: <T>(data?: unknown) => request<T>('createIntent', data),
    getIntent: <T>(data?: unknown) => request<T>('getIntent', data),
  };
  const cart = Object.fromEntries(CART_METHODS.map(name => [name, (...args: unknown[]) => request(`cart.${name}`, args)]));
  const checkout = { validate: (...args: unknown[]) => request('checkout.validate', args) };
  // Picked when the host announces its actions, so the component gets the same object on every render
  const offer = (key: string, namespace: object, prefix = '') => {
    const methods = Object.entries(namespace).filter(([name]) => actions.includes(prefix + name));
    return methods.length ? { [key]: Object.fromEntries(methods) } : {};
  };
  // The frame knows the page's host from the validated parent origin, so every host gives it without sending it
  const domain = new URL(parentOrigin).hostname;
  const componentProps = () => ({
    ...(props as WireProps), context: { ...(props?.context as object), domain }, config: props?.config ?? NO_CONFIG, ...callbacks,
    ...offered,
  }) as ComponentProps;

  // A host before themes sends none: its pages are light
  const applyTheme = () => {
    if (!props) return;
    props = { ...props, theme: props.theme === 'dark' ? 'dark' : 'light' };
    showTheme(props.theme);
  };

  // At least 1px, as a host sets the frame to the height it gets, so a modal opened from an empty component has an
  // area: in a frame without height a modal has none either, and overlay could not tell it from an empty fixed
  // container. `empty` tells the host the component renders nothing.
  const reportHeight = () => {
    if (overlay) return;
    const height = Math.ceil(target.getBoundingClientRect().height);
    if (height !== lastHeight) {
      lastHeight = height;
      post({ type: 'resize', height: Math.max(1, height), empty: height === 0 });
    }
  };

  // The root at its place in the host viewport, which the frame covers. The page's edges over the component are the
  // viewport's too: past them the root is cut off, so the component does not show over a bar it was under. A popover
  // of the component is in the top layer, which the cut does not reach.
  const placeRoot = ({ top, left, width, clip }: Rect) => {
    const edge = (at: number | undefined, origin: number, far: number) => `${typeof at === 'number' ? at - origin : far}px`;
    const [t, r, b, l] = [edge(clip?.top, top, -FAR), edge(clip?.right, left, FAR), edge(clip?.bottom, top, FAR), edge(clip?.left, left, -FAR)];
    Object.assign(target.style, {
      position: 'absolute', top: `${top}px`, left: `${left}px`, width: `${width}px`,
      clipPath: clip ? `polygon(${l} ${t}, ${r} ${t}, ${r} ${b}, ${l} ${b})` : '',
    });
  };

  const focusModal = () => blocker && firstTabbable(blocker as HTMLElement)?.focus();

  // Overlay is on for a modal or for an open popover, such as the list of a select, which needs room beyond the
  // component's box. Only a modal takes the component's controls and focus: a popover belongs to them.
  let modal = false;
  let popover = false;

  // The root is in the frame's own flow while the frame is in the host's page, and at its place in the host
  // viewport while the frame covers it. The host changes the frame's size a moment after it answers, so the root
  // moves with the size, before that size is first painted: with the root at the other size's place the component
  // would show at the viewport's corner, or nowhere.
  // The place the host last sent in this overlay
  let spot: Rect | null = null;
  // The root is at its place in the viewport
  let covered = false;
  // This overlay's first place is answered: the host covers the viewport at `placed`
  let answered = false;
  // The size changed before this overlay's first place came: a host that does not wait for `placed` covers already
  let resized = false;
  let settle = 0;
  // A popover that opens while the frame is in the page would show in the frame's own box, out of its place, for
  // the frames the host takes to cover the viewport: it is see-through until the root is at its place. It keeps
  // focus, which a list takes as it opens, and a transition cannot fade it out instead.
  let veil: CSSStyleSheet | null = null;
  let veiled: (Document | ShadowRoot)[] = [];
  let unveiling = 0;
  const unveil = () => {
    win.clearTimeout(unveiling);
    for (const root of veiled) root.adoptedStyleSheets = root.adoptedStyleSheets.filter(sheet => sheet !== veil);
    veiled = [];
  };
  const veilPopovers = (roots: (Document | ShadowRoot)[]) => {
    unveil();
    if (!veil) {
      veil = new win.CSSStyleSheet();
      veil.replaceSync(':popover-open, :popover-open::backdrop { opacity: 0 !important; transition: none !important; }');
    }
    for (const root of roots) root.adoptedStyleSheets = [...root.adoptedStyleSheets, veil];
    veiled = roots;
    // A host that never covers the viewport must not keep the popover unseen
    unveiling = win.setTimeout(unveil, SETTLE_MS);
  };
  const cover = () => {
    win.clearTimeout(settle);
    if (!spot) return;
    covered = true;
    placeRoot(spot);
    // An open popover places itself against the component on resize, as the UI kit's lists do
    if (popover) win.dispatchEvent(new win.Event('resize'));
    unveil();
  };
  const uncover = () => {
    win.clearTimeout(settle);
    covered = false;
    Object.assign(target.style, { position: '', top: '', left: '', width: '', clipPath: '' });
    reportHeight();
  };
  // A box that fills the frame tells its size: a resize observer runs after a new size is laid out and before it is
  // painted, in every browser. The resize event comes a frame later in Chromium, and an animation frame comes
  // before the layout in Firefox. It is outside the body, which is the component's.
  const frameSize = document.createElement('swell-frame-size');
  frameSize.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none';
  document.documentElement.appendChild(frameSize);
  new win.ResizeObserver(() => {
    if (overlay === covered) return;
    if (!overlay) uncover();
    else if (spot) cover();
    else resized = true;
  }).observe(frameSize);

  const applyOverlay = (modalOpened = false) => {
    // The component's own controls are under the modal's backdrop: out of the Tab order and the pointer's reach
    if (modal) target.setAttribute('inert', '');
    else target.removeAttribute('inert');
    // The modal takes focus from the component under it, or when nothing has focus, unless it took focus itself
    const active = document.activeElement;
    if (modalOpened && (!active || active === document.body || target.contains(active))) focusModal();
    const on = modal || popover;
    if (overlay === on) return;
    overlay = on;
    document.documentElement.style.overflow = on ? 'hidden' : '';
    post({ type: 'overlay', on });
    win.clearTimeout(settle);
    spot = null;
    answered = false;
    resized = false;
    if (!on) {
      unveil();
      // The root stays at its place until the host has put the frame back in the page
      if (covered) settle = win.setTimeout(uncover, SETTLE_MS);
      lastHeight = -1;
      reportHeight();
    }
  };

  const setOverlay = (on: boolean) => {
    const opened = on && !modal;
    modal = on;
    applyOverlay(opened);
  };

  const isOpenPopover = (element: Element) => {
    try {
      return element.matches(':popover-open');
    } catch {
      // A browser without the Popover API opens none
      return false;
    }
  };
  // The page and the open shadow roots, where the UI kit renders the lists of its fields, that have an open popover
  const popoverRoots = (root: Document | ShadowRoot): (Document | ShadowRoot)[] => {
    const elements = Array.from(root.querySelectorAll('*'));
    return [...(elements.some(isOpenPopover) ? [root] : []), ...elements.flatMap(element => (element.shadowRoot ? popoverRoots(element.shadowRoot) : []))];
  };

  // Checked after what can open or close a popover; while one is open, on every frame, as it can also close
  // without an event the frame sees, such as from a timer
  let popoverCheck = 0;
  const checkPopover = () => {
    win.cancelAnimationFrame(popoverCheck);
    popoverCheck = win.requestAnimationFrame(() => {
      const roots = popoverRoots(document);
      const open = roots.length > 0;
      if (open !== popover) {
        popover = open;
        // This frame is the first to paint the popover
        if (open && !covered) veilPopovers(roots);
        applyOverlay();
      }
      if (popover) checkPopover();
    });
  };
  for (const type of ['click', 'keydown', 'input', 'focusin']) win.addEventListener(type, checkPopover, true);

  // An SDK opened a modal: a fixed element covering the frame viewport (Stripe 3DS, QR codes, vendor modals).
  // An element without area covers nothing, even while the frame itself is zero high.
  const isBlocking = (element: Element) => {
    if (element === target || element.tagName === 'SCRIPT' || element.tagName === 'STYLE') return false;
    const computed = win.getComputedStyle(element);
    if (computed.position !== 'fixed' || computed.display === 'none' || computed.visibility === 'hidden' || computed.opacity === '0') return false;
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.width >= win.innerWidth * 0.9 && box.height >= win.innerHeight * 0.9;
  };

  // DOM changes can switch overlay on and off. A frame resize can only switch it off: overlay itself
  // resizes the frame, and an element that covers only the small frame would otherwise flip it forever.
  const detectOverlay = (turnOn: boolean) => {
    mayTurnOn ||= turnOn;
    const check = () => {
      win.cancelAnimationFrame(scheduled);
      win.clearTimeout(unpaused);
      unpaused = 0;
      blocker = Array.from(document.body.children).find(isBlocking) ?? null;
      if (mayTurnOn || !blocker) setOverlay(!!blocker);
      mayTurnOn = false;
    };
    win.cancelAnimationFrame(scheduled);
    scheduled = win.requestAnimationFrame(check);
    // Browsers run no animation frames in a cross-origin frame scrolled out of view, as a payment method is when
    // the page's Pay button is far below it. More changes do not restart the wait: a spinner makes them all along
    unpaused ||= win.setTimeout(check, PAUSED_MS);
  };

  // The frame moves the root itself during overlay; that is no new modal
  new win.MutationObserver((records) => {
    if (records.some(record => record.target !== target || record.type !== 'attributes')) detectOverlay(true);
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
  win.addEventListener('resize', () => detectOverlay(false));

  new win.ResizeObserver(reportHeight).observe(target);
  // A hidden or offscreen cross-origin frame is not rendered, so its ResizeObserver stays silent: a component that
  // fills in out of sight, such as a wallet button once the wallet answers, reports its height from its DOM changes
  new win.MutationObserver(reportHeight).observe(target, { childList: true, subtree: true, attributes: true, characterData: true });

  let loading: Promise<ComponentModule> | null = null;

  // One import per frame: an init that arrives while the bundle loads waits for the same import
  const loadModule = () => {
    loading ??= meta.then(({ bundleUrl }) => importModule(bundleUrl)).then((loaded) => {
      if (!isModule(loaded)) throw new Error('Component bundle must export mount, update and unmount');
      return loaded;
    });
    return loading;
  };

  // Without a host config the kit keeps its defaults
  const configureUi = () => {
    const config = props?.ui?.config;
    if (ui && config) ui.configure(config);
  };

  // Mounts with the latest props (updates may arrive while the bundle loads) and reports ready once mount resolves.
  // A kit that fails is reported after ready: the component works without it, and the host keeps it usable.
  async function mount() {
    const loaded = await loadModule();
    let uiError: unknown = null;
    try {
      ui = await kit;
      configureUi();
    } catch (error) {
      uiError = error;
    }
    const mountedProps = props;
    await loaded.mount(target, componentProps());
    module = loaded;
    if (props !== mountedProps) await loaded.update(target, componentProps());
    // The height first, so at ready the host's height and data-empty show the first render
    reportHeight();
    post({ type: 'ready' });
    if (uiError) post({ type: 'error', message: `Swell UI failed to load: ${errorMessage(uiError)}` });
  }

  async function handle(message: HostMessage) {
    switch (message.type) {
      case 'init':
        actions = Array.isArray(message.actions) ? message.actions.filter(name => typeof name === 'string') : [];
        offered = { ...offer('payment', payment), ...offer('cart', cart, 'cart.'), ...offer('checkout', checkout, 'checkout.') };
        props = message.props;
        applyTheme();
        showHostText(message.text);
        token = message.token;
        if (!mounting) {
          mounting = mount();
          return mounting;
        }
        await mounting;
        await module?.update(target, componentProps());
        return;
      case 'reply': {
        const pending = replies.get(message.call);
        if (!pending) return;
        replies.delete(message.call);
        if (typeof message.error === 'string') pending.reject(new Error(message.error));
        else pending.resolve(message.result);
        return;
      }
      case 'update':
        if (!props) return;
        props = { ...props, ...message.props };
        applyTheme();
        // The kit restyles live; the component re-renders with the new props as for any update
        if ('ui' in message.props) configureUi();
        await module?.update(target, componentProps());
        return;
      case 'token':
        token = message.token;
        return;
      case 'event': {
        // The handlers registered when the event arrived, in order, each after the previous one settles; one
        // removed meanwhile, as a re-render's effect cleanup does, no longer runs
        try {
          let result: unknown;
          for (const handler of handlers.get(message.name) ?? []) {
            if (!handlers.get(message.name)?.includes(handler)) continue;
            const value = await handler(message.data);
            if (value !== undefined) result = value;
          }
          post({ type: 'result', call: message.call, result });
        } catch (error) {
          post({ type: 'result', call: message.call, error: errorMessage(error) });
        }
        return;
      }
      case 'text':
        showHostText(message.text);
        return;
      case 'rect':
        if (!overlay) return;
        spot = message.rect;
        if (!answered) {
          answered = true;
          post({ type: 'placed' });
        }
        // The root moves at once when the frame covers the viewport already; else when the host has covered it
        if (covered || resized) cover();
        else {
          win.clearTimeout(settle);
          settle = win.setTimeout(cover, SETTLE_MS);
        }
        return;
      case 'focus':
        // During a modal the modal takes focus, never the component under its backdrop
        if (modal) focusModal();
        else firstTabbable(target)?.focus();
        return;
    }
  }

  win.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== parent || event.origin !== parentOrigin) return;
    const message = unwrap<HostMessage>(event.data, channel);
    if (message) handle(message).catch(fail);
  });

  post({ type: 'hello', themes: true, staged: true });
}

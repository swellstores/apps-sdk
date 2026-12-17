import type { SwellCheckoutComponentProps, SwellCheckoutContext, SwellPaymentCartMethods, SwellPaymentCheckoutMethods, SwellPaymentContext } from '@swell/app-types/index.js';

/** Props every app component receives. Places differ only in what they put into them. */
export interface ComponentProps<TValue = unknown, TContext = Record<string, unknown>, TSettings = Record<string, unknown>> {
  /** Bound value, when the place provides one. */
  readonly value: TValue;
  setValue(value: TValue): void;
  /**
   * Data of the place, provided by the host, with `domain`: the hostname (no scheme, no port) of the page that shows
   * the component; for a checkout on a custom domain, that domain.
   */
  readonly context: TContext & { readonly domain: string };
  /** Configuration from the usage site. */
  readonly params: Readonly<Record<string, unknown>>;
  /** The app's public settings. */
  readonly settings: Readonly<Record<string, unknown>>;
  /**
   * What the merchant set for this placement: `settings` holds the values of the fields the component's `config`
   * declares in `settings`, by field id. Empty when the host sets none.
   */
  readonly config: { readonly settings: Readonly<TSettings> };
  readonly locale: string;
  readonly readonly: boolean;
  /**
   * The host's color theme. The frame also sets it as `data-theme` and `color-scheme` on its root element, so CSS
   * can follow it with `:root[data-theme="dark"]`. `'light'` when the host passes none.
   */
  readonly theme: ComponentTheme;
  /**
   * The host's UI kit settings, for a component pushed with `ui: true`. The frame has already applied
   * `ui.config` to the kit (`globalThis.SwellUI`) before the first render and on every change.
   */
  readonly ui?: ComponentUi;
  setValidity(error: string | null): void;
  /** fetch that adds the component token to requests to the frame's own origin. */
  readonly fetch: typeof fetch;
  /**
   * Handles a host event. Every handler registered for the event runs, in the order registered, each after the
   * previous one settles. The first error thrown answers the host's `emit` and the later handlers do not run;
   * otherwise `emit` resolves with the last result other than `undefined`. A handler registered again, as an effect
   * does on a re-render, moves to the end, so keep steps that depend on each other in one handler. One removed while
   * the event runs is skipped, and one registered meanwhile runs from the next event.
   */
  on(event: string, handler: (data: unknown) => unknown): () => void;
  /**
   * Calls an action the host offers and resolves with its result: one of the `actions` the host passes to `mount`
   * whose name has no namespace, or a payment component's `createIntent` and `getIntent`. Rejects with the host's
   * error, or with `Unknown host action "<name>"`.
   * @deprecated In Swell's checkout and dashboard it reaches only a payment component's `createIntent` and
   * `getIntent`; use `payment` of `PaymentComponentProps`.
   */
  call<T = unknown>(name: string, data?: unknown): Promise<T>;
}

/** Props of a component the merchant placed in the checkout, and of a shipping extension's component inside its delivery option. */
export interface CheckoutComponentProps<TValue = unknown, TSettings = Record<string, unknown>>
  extends ComponentProps<TValue, SwellCheckoutContext, TSettings>, SwellCheckoutComponentProps {
  // Both bases declare context, so it is declared again as the type that fits both
  readonly context: SwellCheckoutContext & { readonly domain: string };
}

/**
 * Props of a payment extension's component, in its payment method's option (`checkout.payment.methods`) or in place of
 * the checkout's Pay button while the method is chosen (`checkout.payment.button`).
 */
export interface PaymentComponentProps<TValue = unknown, TCart extends object = Record<string, unknown>, TSettings = Record<string, unknown>>
  extends ComponentProps<TValue, SwellPaymentContext<TCart>, TSettings> {
  /** The payment intents of the method, through the Swell vault. */
  readonly payment: ComponentPayment;
  /**
   * Changes the cart on the checkout steps. While the method's payment runs, a call rejects at once. `submitOrder` is
   * there for the chosen method's component in `checkout.payment.button` only.
   */
  readonly cart?: SwellPaymentCartMethods;
  /**
   * Asks the checkout whether it can place the order: `validate()`, in the click handler of the method's own Pay button
   * before the provider's window opens. There for the chosen method's component in `checkout.payment.button` only.
   */
  readonly checkout?: SwellPaymentCheckoutMethods;
}

/** The host's payment actions, each resolving with the vault's answer or rejecting with its error. */
export interface ComponentPayment {
  /** Creates a payment intent with the gateway; the account comes from `context.cart.account_id`. */
  createIntent<T = unknown>(data?: unknown): Promise<T>;
  /** Reads a payment intent from the gateway. */
  getIntent<T = unknown>(data?: unknown): Promise<T>;
}

export type ComponentTheme = 'light' | 'dark';

/** The host's UI kit settings. `config` is the kit config the host runs with, a plain structured-cloneable object passed to `SwellUI.configure`. */
export interface ComponentUi {
  readonly config?: Readonly<object>;
}

/** Optional static metadata a component file exports as `config`. */
export interface ComponentConfig {
  readonly description?: string;
  /** Makes the component the UI of an extension of the app's swell.json. A string is the legacy swell.app contract. */
  readonly extension?: { readonly id: string };
  /** Host places the component opts into. */
  readonly targets?: readonly { readonly id: ComponentTarget }[];
  /**
   * Loads the host's UI kit (Swell UI) into the frame, configured like the host's, before the first render. The Swell
   * CLI sets it when the component's code creates a `<swell-*>` element; an explicit value wins.
   */
  readonly ui?: boolean;
  /** Fields the merchant sets for each placement, in the editor. They reach the component as `props.config.settings`. */
  readonly settings?: readonly ComponentSetting[];
}

/**
 * A field the merchant sets for each placement: a line of text, a switch or a number, each with one input in the
 * editor. Its value is public: the checkout sends it to every shopper. Unset, it is missing from
 * `props.config.settings`.
 */
export interface ComponentSetting {
  /** The key of its value in `props.config.settings`. */
  readonly id: string;
  readonly type: 'text' | 'boolean' | 'number';
  readonly label?: string;
  /** Help under the input. */
  readonly description?: string;
  /** Shown in an empty text or number input. */
  readonly placeholder?: string;
}

/** Module the CLI builds for each component. */
export interface ComponentModule {
  /** The frame reports the component ready once a returned promise resolves. */
  mount(root: HTMLElement, props: ComponentProps): void | Promise<void>;
  update(root: HTMLElement, props: ComponentProps): void | Promise<void>;
  unmount(root: HTMLElement): void;
}

/** Data a host passes to a component. Values must be structured-cloneable. */
export interface ComponentInput<TValue = unknown, TContext = Record<string, unknown>> {
  value?: TValue;
  /** The component's `context` without `domain`, which the frame sets. */
  context?: Omit<TContext, 'domain'>;
  params?: Record<string, unknown>;
  readonly?: boolean;
  locale?: string;
  /** The host's color theme, light by default. Update it when the host switches. */
  theme?: ComponentTheme;
  /** The host's UI kit config, a plain structured-cloneable object, applied in the frames of components that use the kit. Update it when it changes. */
  ui?: { config?: object };
  /** What the merchant set for this placement. Update it when the merchant changes it. */
  config?: { settings: Record<string, unknown> };
}

/** Short-lived platform token. `expires` is in epoch seconds. */
export interface ComponentToken {
  readonly token: string;
  readonly expires: number;
}

/** A host place id. The SDK knows no list: the platform defines places and validates ids on push. */
export type ComponentTarget = string;

import { SwellBackendAPI, SwellError, getStorefrontCartSummary, getStorefrontConfig, requireStoreUser, verifySwellContext, verifySwellWebhook } from '@swell/apps-sdk';
import type { SwellCollection, SwellRequestContext, StoreUser, SwellHeadersEnv, SwellData, TransactionOperation, TransactionOptions, SwellWebhook, VerifySwellWebhookOptions } from '@swell/apps-sdk';
import { createStorefrontClient } from '@swell/apps-sdk/storefront';
import type { CookieOptions } from '@swell/apps-sdk/storefront';
import { createAI } from '@swell/apps-sdk/ai';
import type { SwellAIMessage, SwellAIRun } from '@swell/apps-sdk/ai';
import type { PublicConfig, SwellClient } from 'swell-js';
const headers = new Headers();
const config: PublicConfig = { storeId: 's', publicKey: 'pk' };
const backend = new SwellBackendAPI({ storeId: 's', secretKey: 'k', apiHost: 'https://api.test' });
const explicit = new SwellBackendAPI({ storeId: 's', accessToken: 't', apiHost: 'https://api.test' });
// @ts-expect-error raw header parsing is not part of the public API
import { parseSwellHeaders } from '@swell/apps-sdk';
// @ts-expect-error the unverified context type is not part of the public API
import type { SwellContext } from '@swell/apps-sdk';
// @ts-expect-error public config requires a request context
getStorefrontConfig(headers);
// @ts-expect-error backend clients do not accept raw headers
new SwellBackendAPI({ headers });
const result: Promise<{ count: number }> = backend.get<{ count: number }>('/products');
const list: Promise<SwellCollection<{ id: string }>> = backend.get<SwellCollection<{ id: string }>>('/products');
const updated: Promise<{ id: string }> = backend.put<{ id: string }>('/products/1', { name: 'Updated' });
const created: Promise<{ id: string }> = backend.post<{ id: string }>('/products', { name: 'New' });
const deleted: Promise<null> = backend.delete<null>('/products/1');
const settings: Promise<{ enabled: boolean }> = backend.settings<{ enabled: boolean }>('app');
const workflow: Promise<SwellData> = backend.workflows.create('sync', { id: '1' });
const operations: TransactionOperation[] = [{ method: 'put', url: '/products/1', data: { name: 'Updated' } }];
const retryOptions: TransactionOptions = { retry: { limit: 2, base: 100, max: 1000, jitter: false } };
const transaction: Promise<any[]> = backend.transaction(operations, retryOptions);
backend.transaction(operations, { retry: true });
// @ts-expect-error retry delays are milliseconds, not strings
backend.transaction(operations, { retry: { base: '100' } });
const called: Promise<{ ok: boolean }> = backend.functions.call<{ ok: boolean }>('multiseller', 'sync', { id: 1 });
backend.functions.call('multiseller', 'report', { month: 9 }, { method: 'get' });
// @ts-expect-error only the four route methods are supported
backend.functions.call('multiseller', 'report', {}, { method: 'patch' });
const cookies = { get(name: string) { return name; }, set(name: string, value: string, options: CookieOptions) { const age: number | undefined = options.maxAge; } };
const snake: SwellClient<'snake'> = createStorefrontClient(config, { cookies });
const camel: SwellClient<'camel'> = createStorefrontClient({ ...config, useCamelCase: true }, { cookies });
const originalRequest = snake.request;
snake.request = <T,>(...args: Parameters<SwellClient['request']>): Promise<T> => originalRequest<T>(...args);
const wrapped: Promise<{ ok: boolean }> = snake.request<{ ok: boolean }>('get', '/custom', 'id', { limit: 1 }, { force: true });
createStorefrontClient(config, { cookieOptions: {}, cookies: { get() { return undefined; }, set() {} } });
// @ts-expect-error a cookie reader is required even when a writer is supplied
createStorefrontClient(config, { cookies: { set() {} } });
// @ts-expect-error raw headers are not a backend option
new SwellBackendAPI({ headers, ...{ storeId: 's', secretKey: 'k', apiHost: 'https://api.test' } });
// @ts-expect-error exactly one credential is required
new SwellBackendAPI({ storeId: 's', secretKey: 'k', accessToken: 't', apiHost: 'https://api.test' });
async function requestContext(env: SwellHeadersEnv) {
  const resolved: SwellRequestContext = await verifySwellContext(headers, { env, appId: 'app', storeId: 'store' });
  const storeUser: StoreUser = requireStoreUser(resolved);
  const optional: StoreUser | null = resolved.storeUser;
  const cart: Readonly<{ id: string, item_quantity: number }> | null | undefined = getStorefrontCartSummary(resolved);
  const publicConfig: PublicConfig = getStorefrontConfig(resolved);
  const client = new SwellBackendAPI({ context: resolved });
  // @ts-expect-error verified context and raw credentials cannot be mixed
  new SwellBackendAPI({ context: resolved, secretKey: 'override' });
  // @ts-expect-error context and headers cannot be mixed
  new SwellBackendAPI({ context: resolved, headers });
  // @ts-expect-error request identity is immutable
  resolved.storeId = 'different';
  // @ts-expect-error raw headers do not provide a store user
  requireStoreUser(headers);
}
async function webhookRequest(env: SwellHeadersEnv, body: string | Uint8Array) {
  const options: VerifySwellWebhookOptions = { env, appId: 'app', url: 'https://example.com/hooks/orders' };
  // @ts-expect-error the address the webhook is set to is required
  await verifySwellWebhook(headers, body, { env, appId: 'app' });
  // @ts-expect-error the options are required
  await verifySwellWebhook(headers, body);
  await verifySwellWebhook(headers, body, { appId: 'app', url: new URL('https://example.com/hooks/orders') });
  const webhook: SwellWebhook = await verifySwellWebhook(headers, body, options);
  const eventId: string | undefined = webhook.eventId;
  // @ts-expect-error the verified webhook is immutable
  webhook.storeId = 'different';
  return eventId;
}
new SwellError('no');
const retryAfter: number | undefined = new SwellError('later', { status: 503, retryAfter: 600 }).retryAfter;
// An app's own error class may supply retryAfter itself, as a field or as an accessor
class LaterField extends SwellError { retryAfter = 30; }
class LaterAccessor extends SwellError { get retryAfter() { return 30; } }
// @ts-expect-error Function execution is not part of the public SDK.
import type { SwellRequest } from '@swell/apps-sdk/functions';
import { createComponents, startComponentFrame } from '@swell/apps-sdk/components';
import type { ComponentConfig, ComponentHandle, ComponentPayment, ComponentProps, ComponentToken, NamedMountOptions, PaymentContext, PaymentRedirectData, PaymentSubmitData, PaymentComponentProps, PaymentSubmitResult, PlaceComponent, TargetHandle } from '@swell/apps-sdk/components';
const components = createComponents({ storeId: 's', publicKey: 'pk', getToken: async (app: string): Promise<ComponentToken> => ({ token: app, expires: 0 }) });
function mountComponent(element: HTMLElement) {
  const handle: ComponentHandle<string> = components.mount<string>(element, { app: 'app', component: 'ColorPicker', value: '#fff', context: { id: '1' } });
  const ready: Promise<void> = handle.ready;
  handle.on('change', (value: string) => value.toUpperCase());
  handle.on('validity', (error: string | null) => error);
  handle.on('error', (error: Error) => error.message);
  handle.update({ value: '#000', readonly: true });
  // @ts-expect-error mount returns the handle, not a promise
  components.mount(element, { app: 'app', component: 'ColorPicker' }).then;
  const result: Promise<{ ok: boolean }> = handle.emit<{ ok: boolean }>('submit', { cart: {} });
  // @ts-expect-error the component name is required
  components.mount(element, { app: 'app' });
  // @ts-expect-error a string component cannot receive a number
  handle.update({ value: 1 });
  return result;
}
function ColorPicker({ value, setValue, fetch }: ComponentProps<string>) {
  setValue(value.trim());
  // @ts-expect-error setValue is typed by the component's value type
  setValue(1);
  return fetch('/functions/app/fn');
}
const componentConfig: ComponentConfig = { description: 'Color' };
const paymentConfig: ComponentConfig = { extension: { id: 'card' }, targets: [{ id: 'checkout.payment.methods' }] };
// Any place id type-checks: the platform owns the list
const laterConfig: ComponentConfig = { targets: [{ id: 'some.future.place' }] };
// A component declares the fields of its placement settings and reads their values, typed by its third parameter
const bannerConfig: ComponentConfig = {
  targets: [{ id: 'checkout.*' }],
  settings: [
    { id: 'text', type: 'text', label: 'Banner text', placeholder: 'Free shipping' },
    { id: 'bold', type: 'boolean', label: 'Bold text' },
    { id: 'limit', type: 'number', label: 'Limit', description: 'How many to show' },
  ],
};
// @ts-expect-error a placement setting is a text, boolean or number field
const selectConfig: ComponentConfig = { settings: [{ id: 'tone', type: 'select' }] };
function Banner({ config }: ComponentProps<never, CheckoutContext, { text?: string }>) {
  const text: string | undefined = config.settings.text;
  // @ts-expect-error the settings are the merchant's, read-only in the component
  config.settings.text = '';
  return text;
}
function untypedBanner({ config }: ComponentProps) { return config.settings.anything; }
function configureBanner(handle: ComponentHandle<never>) { handle.update({ config: { settings: { text: 'Free shipping' } } }); }
function mountPlace(element: HTMLElement, method: { id: string; extension_app_id: string }) {
  const select = (c: PlaceComponent): boolean => c.app === method.extension_app_id && c.extension?.id === method.id && c.targets.some(({ id }) => id === 'checkout.payment.methods');
  const place: TargetHandle = components.mount(element, { target: 'checkout.payment.methods', select, context: { cart: {} } });
  const type: string | undefined = ({} as PlaceComponent).extension?.type;
  // @ts-expect-error the platform returns every component of the place; the host picks them with select
  components.mount(element, { target: 'checkout.payment.methods', filters: { method: 'card' } });
  // @ts-expect-error select sees no app settings
  const bySettings = (c: PlaceComponent) => Boolean(c.settings);
  // @ts-expect-error select receives the components; it does not edit them
  const editing = (c: PlaceComponent) => { c.app = 'other'; return true; };
  const results: Promise<PaymentSubmitResult[]> = place.emit<PaymentSubmitResult>('submit', { billing: {} });
  // @ts-expect-error a place has no bound value
  place.update({ value: 1 });
  return results;
}
function Pay({ payment, on, context }: PaymentComponentProps<never, { note?: string }>) {
  const place: string = context.target;
  const domain: string = context.domain;
  const note: string | undefined = context.cart.note;
  on('submit', async (data): Promise<PaymentSubmitResult> => ({ billing: { ...(data as PaymentSubmitData).billing, intent: await payment.createIntent<{ id: string }>({ amount: context.cart.capture_total }) } }));
  on('redirect', (data): PaymentSubmitResult => ({ billing: { intent: (data as PaymentRedirectData).params.payment_intent } }));
  const read: Promise<unknown> = payment.getIntent({ id: 'pi_1' });
}
const paymentProps: ComponentProps<unknown, PaymentContext> = {} as PaymentComponentProps;
const typedPayment: ComponentPayment = ({} as PaymentComponentProps).payment;
// @ts-expect-error only a payment extension's component gets payment
({} as ComponentProps).payment;
// A payment method's own Pay button places the order through the checkout, with the label of the checkout's button
const buttonConfig: ComponentConfig = { extension: { id: 'wallet' }, targets: [{ id: 'checkout.payment.button' }] };
function WalletButton({ cart, checkout, context }: PaymentComponentProps) {
  const label: string | undefined = context.label;
  const methods: PaymentCartMethods | undefined = cart;
  const asked: PaymentCheckoutMethods | undefined = checkout;
  const valid: Promise<boolean> | undefined = checkout?.validate?.();
  const placed: Promise<CheckoutOrder> | undefined = cart?.submitOrder?.({ billing: { wallet: { token: 't' } } });
  const plain: Promise<CheckoutOrder> | undefined = cart?.submitOrder?.();
  // @ts-expect-error only the chosen method's button gets submitOrder
  cart?.submitOrder({});
  return placed?.then(order => order.number);
}
// @ts-expect-error a component the merchant placed gets no submitOrder
({} as CheckoutComponentProps).cart?.submitOrder;
// @ts-expect-error nor checkout
({} as CheckoutComponentProps).checkout;
// Apps built before payment still call the actions by name
function LegacyPay({ call }: ComponentProps<never, PaymentContext>) { return call<{ id: string }>('createIntent', { amount: 1 }); }
import type { CheckoutComponentProps, CheckoutContext, CheckoutOrder, PaymentCartMethods, PaymentCheckoutMethods } from '@swell/apps-sdk/components';
// @ts-expect-error the address shape stays in @swell/app-types
import type { CheckoutAddress } from '@swell/apps-sdk/components';
// A checkout component reads where it stands and the public cart, and keeps the app's own cart fields in value
function GiftNote({ value, setValue, context }: ComponentProps<{ note?: string }, CheckoutContext>) {
  setValue({ note: value?.note ?? '' });
  // @ts-expect-error setValue is typed by the app's own fields
  setValue({ note: 1 });
  const compact: boolean = context.target.startsWith('checkout.summary.');
  const step: 'contact' | 'delivery' | 'payment' | 'confirmation' = context.step;
  const total: number | undefined = context.cart.grand_total;
  const service: string | undefined = context.cart.shipping?.service_name;
  const item: string | undefined = context.item?.product?.name;
  const order: string | undefined = context.order?.number;
  // @ts-expect-error the cart carries no store settings
  context.cart.settings;
  // @ts-expect-error nor the identifiers that address the cart in the checkout API
  context.cart.checkout_id;
  // @ts-expect-error the context is read-only
  context.cart.grand_total = 0;
}
// A host passes the checkout context without domain, which the frame sets
function mountGiftNote(element: HTMLElement, cart: CheckoutContext['cart']) {
  const options: NamedMountOptions<unknown, CheckoutContext> = { app: 'app', component: 'GiftNote', context: { target: 'checkout.summary.totals.before', cart, step: 'payment' } };
  return components.mount(element, options);
}
startComponentFrame({ bundleUrl: 'https://cdn.test/component.js' });
import type { MountOptions } from '@swell/apps-sdk/components';
// MountOptions keeps its alpha.6 meaning: the options of mounting one component by name
function wrap(element: HTMLElement, o: MountOptions<string>) { return components.mount(element, o); }
import { appFrontendOrigin, blockAllowedOn, blockCspSources, readAppBlocks, readInstalledBlocks, startBlockRegistry } from '@swell/apps-sdk/blocks';
import type { AppBlocks, BlockMountContext, BlockPage, BlockRuntime, BlockSelection } from '@swell/apps-sdk/blocks';
import { startComponentBlocks } from '@swell/apps-sdk/components';
// A host reads the store's installed apps' blocks, checks a placement, and builds its CSP
const installed: AppBlocks[] = readInstalledBlocks({ results: [] }, { origin: (id: string) => appFrontendOrigin('https://s.swell.store', 's', id), onProblem: (m: string) => console.warn(m) });
const page: BlockPage = 'product';
const placeable: boolean = installed.every((app) => app.blocks.every((b) => blockAllowedOn(b, page)));
const csp: { scriptSrc: string[]; connectSrc: string[]; imgSrc: string[]; frameSrc: string[] } = blockCspSources(installed, installed);
const read = readAppBlocks({ app: 'a', name: 'A', script: 'https://a.test/embed.js', blocks: [{ id: 'b', label: 'B' }] });
if (read.ok) read.app.blocks.map((b) => b.label);
else read.problem.length;
// @ts-expect-error a page type is one of the standard's
blockAllowedOn({ pages: ['product'] }, 'checkout');
const stopRegistry: () => void = startBlockRegistry({ apps: ['a'], storefront: { storeId: 's', storefrontId: 'f', mode: 'preview' }, attribute: 'data-app-embed' });
const stopComponents: () => void = startComponentBlocks({ storeId: 's', publicKey: 'pk', getToken: async (): Promise<ComponentToken> => ({ token: 't', expires: 0 }), blocks: { 'a/c': { component: 'Card', title: 'Card' } }, storefront: {} });
function banner(element: HTMLElement, context: BlockMountContext) { element.textContent = `${context.app}/${context.block} ${context.proxy}`; }
// A host tells its blocks what the shopper picked, and a block follows it; an older host has no onPageChange
const runtimes: BlockRuntime[] = [startBlockRegistry({ apps: [], storefront: { storeId: 's', storefrontId: 'f', mode: 'live' } }), startComponentBlocks({ storeId: 's', publicKey: 'pk', getToken: async (): Promise<ComponentToken> => ({ token: 't', expires: 0 }), blocks: {}, storefront: {}, theme: 'dark' })];
const picked: BlockSelection = { variant_id: 'v', options: [{ id: 'size', value_id: 'm', name: 'Size', value: 'M' }] };
runtimes.forEach((runtime) => runtime.setPage({ type: 'product', id: 'p', selection: picked }));
function sizes(element: HTMLElement, context: BlockMountContext) {
  const show = (page = context.page) => { element.textContent = page?.selection?.options.map((o) => o.value ?? o.value_id).join(', ') ?? ''; };
  show();
  return context.onPageChange?.(show);
}

const ai = createAI({ storeUrl: 'https://s.swell.store', secretKey: 'k' });
const reply: Promise<SwellAIMessage> = ai.messages.create({ model: 'swell-data', max_tokens: 100, messages: [], swell: { effort: 'low', skills: ['swell-app'] } });
const run: Promise<SwellAIRun> = ai.runs.start('context');
// The header as a request gives it: a missing one rejects when the run starts
ai.runs.start(new Headers().get('Swell-Context'));
// A stand-in written when start took only a string still fits
const startStandIn: typeof ai.runs.start = (context: string) => run;
// @ts-expect-error apps name a task, never a provider's model
ai.messages.create({ model: 'claude-opus-5-5', max_tokens: 1, messages: [] });

import { createFeed, feedChannel, readFeedStore, toGoogle, toMeta } from '@swell/apps-sdk/feeds';
import type { FeedCursor, FeedStore, GoogleProductInput, MetaProductItem } from '@swell/apps-sdk/feeds';
// A Backend client runs a feed, as req.swell does; `send` gets what the format makes
const feedStore: Promise<FeedStore> = readFeedStore(backend);
const feed = createFeed({
  swell: backend, channel: feedChannel({}) ?? 'google', store: { currency: 'USD', weightUnit: 'lb' },
  format: (item) => toGoogle(item, { contentLanguage: 'en', feedLabel: 'US' }),
  send: async ({ upsert }) => { const inputs: GoogleProductInput[] = upsert.map(({ data }) => data); return inputs.map(({ offerId }) => ({ id: offerId, status: 'pending' as const })); },
});
const nextPage: Promise<FeedCursor | null> = feed.syncPage().then(({ next }) => next);
// An app adds what a format doesn't cover
createFeed<MetaProductItem>({ swell: backend, channel: 'meta', store: { currency: 'USD', weightUnit: 'lb' }, format: (item) => { const { data, issues } = toMeta(item); return { data: { ...data, custom_label_0: String(item.product.type) }, issues }; }, send: async () => {} });
// @ts-expect-error a weight unit is one of Swell's
createFeed({ swell: backend, channel: 'meta', store: { currency: 'USD', weightUnit: 'stone' }, format: toMeta, send: async () => {} });

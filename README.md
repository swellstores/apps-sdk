# Swell Apps SDK

The Swell Apps SDK is a TypeScript library for building server-side Swell apps. It
provides access to the Backend and Storefront APIs, along with helpers for app
configuration, customer sessions and store user identity.

Use it in Swell-hosted apps, Cloudflare Workers or Node.js servers. For browser
applications, use [`swell-js`](https://github.com/swellstores/swell-js).

## Installation

```sh
npm install @swell/apps-sdk swell-js@^5.9.4
```

Supports Node.js 22.12+ and Cloudflare Workers, with no Node compatibility flags
needed in Workers. Includes ES modules, CommonJS and TypeScript declarations.

Version 2 replaces the 1.x theme API. Existing theme applications should remain on
1.x until migrated to `@swell/themes-sdk`.

## Getting started

### Request context

Swell supplies the current store's configuration, credentials and store user identity
with each request. Verify this context once, then reuse it to create clients and check
store user access. Use the same pattern for Swell-hosted and self-hosted frontends.

```ts
import { verifySwellContext } from '@swell/apps-sdk';

const context = await verifySwellContext(request.headers, {
  appId: 'my_app', // The id in your app's swell.json.
});
```

When an app component makes the request, `context.surface` says where it runs: `'admin'`, `'checkout'` or `'storefront'`, and `context.appHost` is the host of your app's own address the call came through (its component frame's origin, `host[:port]`, lowercase). Treat `'storefront'` and `'checkout'` calls like public routes; check `context.surface === 'admin'` before doing anything that only a merchant may do.

On a `'checkout'` call, `context.cartId` is the cart the shopper's checkout addresses, `context.accountId` the signed-in shopper (`undefined` for a guest) and `context.checkoutHost` the host of the checkout page (custom domains included, `host[:port]`, lowercase). Read that cart with the Backend API rather than trusting cart data the browser sends.

### Storefront requests

A storefront app block calls its app through Swell: from the page through the storefront's app proxy (`/.swell/apps/<app_id>/<path>` on the storefront's own address, forwarded to your frontend's `/app-api/storefront/<path>`), or from a block component with `props.fetch`. Either way the context says which storefront it came from, so the app needs no list of allowed origins:

```ts
import { isStorefrontRequest, verifySwellContext } from '@swell/apps-sdk';

const context = await verifySwellContext(request.headers, { appId: 'my_app' });
if (!isStorefrontRequest(context)) return new Response(null, { status: 403 });
// context.storeId, context.storefrontId, context.storefrontHost, context.accountId, context.mode, context.clientIp
```

`isStorefrontRequest` is true when `surface` is `'storefront'` and the context names a storefront. It proves the request came through one of the store's storefronts, not who sent it: storefront pages are public, so rate-limit these routes, and check that `accountId` (the logged-in customer, `undefined` for a visitor) owns any private data you return. `storefrontHost` is the address the shopper used, custom domains included; `mode` is `'live'`, `'preview'` or `'editor'`. When `context.hostApp` is set, another installed app (a storefront host such as Wave) made the call on a shopper's behalf, server to server: `storeId` and `installationId` are Swell's, but `storefrontId`, `storefrontHost`, `accountId` and `mode` are that host's assertion, checked by Swell only for consistency (the storefront is the host's, the account exists). Trust `accountId` as far as you trust the host; `clientIp` is unset. `clientIp` is the shopper's IP address as Swell's own rate limits take it: through the app proxy your server only sees Swell's, so key per-shopper rate limits on it. The proxy forwards one credential of your own, `X-App-Authorization` (a signed-in customer's token, say); `Authorization` is Swell's.

In a server component, pass `await headers()`. Keep the context and clients on the
server, scoped to the incoming request.

### Backend API calls

```ts
import { SwellBackendAPI } from '@swell/apps-sdk';

// Reuse the context resolved for this request.
const backend = new SwellBackendAPI({ context });

// Fetch products from the Backend API.
const products = await backend.get('/products', { limit: 10 });
```

For an external server, read credentials from your server configuration:

```ts
const backend = new SwellBackendAPI({ storeId, secretKey, apiHost: 'https://api.swell.store' });
```

### Storefront API calls

Use the Storefront API for customer-facing data and cart or account operations.
In this example, `cookies` is your framework's cookie jar. Its reads must include
pending writes and deletions.

```ts
import { getStorefrontConfig } from '@swell/apps-sdk';
import { createStorefrontClient } from '@swell/apps-sdk/storefront';

// Build public storefront configuration from the request context.
const config = getStorefrontConfig(context);
const storefront = createStorefrontClient(config, {
  cookies: {
    get: name => cookies.get(name)?.value,
    set: (name, value, options) => { cookies.set(name, value, options); },
  },
});

// Use the same methods available in swell-js.
const products = await storefront.products.list({ limit: 10 });
```

External servers can supply `storeId`, `publicKey` and `swell-js` options such as
`url`, `locale` or `currency` directly as the config. Only the `/storefront` entry
loads the `swell-js` runtime.

### AI

Apps that declare the `use_ai` permission call Swell's AI gateway. They name a task, never a provider
or a model: `swell-design` for writing and design, `swell-data` for working with store data, and
`swell-image` for images. The store chooses the model that runs each, and each call is charged to the store.

```ts
import { createAI } from '@swell/apps-sdk/ai';

const ai = createAI({ context });

const reply = await ai.messages.create({
  model: 'swell-data',
  max_tokens: 2000,
  messages: [{ role: 'user', content: 'Which products are low on stock?' }],
  swell: { effort: 'low' },
});
// reply.swell: { task, model, cost_micros }
```

Requests and responses take the Messages shape. `messages.stream` yields the stream's events, then
a final `{ type: 'swell' }` event. `status()` says whether AI is available and enabled for the app.
Gateway errors reject as `SwellError` with Swell's `code`, such as `ai_not_enabled`.

`messages.create`, `messages.stream` and `images.create` take `{ signal }` as a second argument, such as
`{ signal: AbortSignal.timeout(20_000) }`. `createAI({ context, retries: 2 })` repeats a call up to twice
after 429, 408, 409, a 5xx or a network failure, waiting longer each time and honoring `Retry-After`.
Retries are off by default, and a refusal such as 402 or 403 is never repeated.

The client calls the model once per request; your app runs its own tool loop. For a dashboard user,
start a run with the request's Swell-Context header. Its token calls the Backend API with only what
both your app's permissions and the user's role allow:

```ts
const { run, token } = await ai.runs.start(request.headers.get('Swell-Context'));
const backend = new SwellBackendAPI({ storeId: context.storeId, apiHost: context.apiHost, accessToken: token });
// Send swell: { run } with each of the run's messages.
```

`swell: { skills: ['swell-backend-api'] }` gives the model Swell's skills and a `swell_skill` tool.
Answer its tool uses with `ai.skills.answer(toolUse, skills)`.

For an external server, pass `{ storeUrl, secretKey }`: the store's URL, such as
`https://my-store.swell.store`, and your app's secret key.

### Browser configuration

Send the public config from `getStorefrontConfig` to your browser app through a
loader or endpoint with `Cache-Control: private, no-store`. Then initialize swell-js:

```ts
import swell from 'swell-js';

swell.init(config.storeId, config.publicKey, config);
```

Keep the request context on the server. It contains credentials.

### Storefront cart count

With `storefront.context` set to `"summary"` in `swell.json`, a storefront page can render the cart count without calling `cart.get()`. Pass the same object returned by `verifySwellContext` to both helpers.

```ts
import { getStorefrontCartSeed, getStorefrontCartSummary } from '@swell/apps-sdk';

const cart = getStorefrontCartSummary(context);
const count = cart === null ? 0 : cart?.item_quantity;
const initialCart = getStorefrontCartSeed(context);
```

A verified summary contains `id` and `item_quantity`. A value of `null` means the shopper has no cart. If the gateway omitted the summary or the SDK could not verify it, both helpers return `undefined`. Show the cart link without a count in that case.

For a version of swell-js that accepts `initialCart`, send the seed alongside the public config in the same shopper’s response. Set `Cache-Control: private, no-store` on that HTML or JSON.

### Store users

A store user is someone signed in to the store's Swell dashboard. Use
`requireStoreUser` to check that a request belongs to one before applying your
application's permission checks:

```ts
import { requireStoreUser } from '@swell/apps-sdk';

const storeUser = requireStoreUser(context); // { userId, storeId }, or a 401 SwellError.
const optional = context.storeUser; // null for a visitor; no exception needed.
```

### Webhooks

Swell signs each webhook request it sends. Verify the request against the body it
arrived with before acting on its event:

```ts
import { verifySwellWebhook } from '@swell/apps-sdk';

const webhook = await verifySwellWebhook(request.headers, await request.text(), {
  appId: 'my_app', // The id in your app's swell.json.
  url: 'https://example.com/hooks/orders', // The address the webhook is set to in Swell.
});
// webhook.event is the event the body carries.
```

## Product feeds

`@swell/apps-sdk/feeds` keeps a sales channel's products listed on a service that takes a product feed, such as Google Merchant Center, OpenAI or Meta. It reads the products the merchant put in your app's channel, writes them in the service's shape, hands you what to send and delete, and saves how each product stands there in `products:listings`. It runs on the server only. Your app makes the calls to the service.

```ts
import { createFeed, feedChannel, readFeedStore, toGoogle } from '@swell/apps-sdk/feeds';

const feed = createFeed({
  swell: req.swell,
  channel,                              // feedChannel(await req.swell.settings()): undefined until the merchant sets the channel up
  store,                                // await readFeedStore(req.swell): the currency and the weight unit
  format: (item) => toGoogle(item, { contentLanguage: 'en', feedLabel: 'US' }),
  send: async ({ upsert, remove }) => {
    // Create or replace each `upsert` ({ id, item, data }), and delete each id of `remove`. Throw to have it sent again.
    // Return what the service says of the items at once, if anything: [{ id, status, issues? }]
  },
});

await feed.syncEvent(req.data);         // product.created, .updated, .deleted and .stock_adjusted, and the variants' own events
await feed.saveResults(results);        // [{ id, status, issues? }]: what the service says later, such as after a review
```

Sync the whole channel when the app gets `sales_channel.mode_updated`, and on a schedule. One call of `syncPage` reads one page, so give each its own step of a workflow. A workflow can't read store settings: read `store` in the function that starts it, and pass it in the params with `channel`.

```ts
let cursor = null;
for (let page = 1; page === 1 || cursor; page += 1) {
  ({ next: cursor } = await step.do(`page ${page}`, () => feed.syncPage(cursor)));
}
```

Each sync reads a product's state now, not what its event says, so events that repeat or come late do no harm. A product that has left the channel is taken down. So is one that isn't in the Online Store, as its page won't open; pass `requireOnlineStore: false` for a service that sells on its own pages. Subscribe to the variants' deleted event as well as the product's: a deleted product sends one for each of its variants, and that is what takes them down.

| Format | Shape | Options |
| --- | --- | --- |
| `toGoogle(item, options)` | A `ProductInput` of the Merchant API v1 | `contentLanguage`, `feedLabel`, `brand?`, `availabilityDate?` |
| `toOpenAI(item, options)` | A row of the product feed | `sellerName`, `targetCountries`, `sellerUrl?`, `brand?` |
| `toMeta(item, options?)` | The `data` of an `items_batch` request | `brand?` |

Each returns `{ data, issues }`. An item with an issue of severity `error` isn't sent, and its product's listing says why: no price for a guest, no page, no image, sold only as a subscription, no brand (OpenAI and Meta), or a pre-order without `availabilityDate` (Google). `brand` is the fallback for products without one. To add a field, or write a format of your own, return the same from your own function: `item.product` and `item.variant` are the records.

An item is a variant on sale, or a product without variants, and its id is the record's. Prices are what a guest pays for one, with the price before a sale beside it. Stock is what the product page shows. Weight and dimensions are those of the package, so `toOpenAI`, which asks for the product's own, leaves them out.

## Components

App components are small UI bundles from an app's `components/` folder. Swell renders each one in an isolated iframe on the app installation's origin, so app code never runs in the host page. `@swell/apps-sdk/components` is browser code and is only bundled when you import it.

### Writing a component

Components are Preact components. Import only the props type from the SDK:

```tsx
import type { ComponentProps } from '@swell/apps-sdk/components';

export const config = { description: 'Brand color picker' };

export default function ColorPicker({ value, setValue, readonly }: ComponentProps<string>) {
  return <input type="color" value={value} disabled={readonly} onInput={(e) => setValue(e.currentTarget.value)} />;
}
```

| Prop | Description |
| --- | --- |
| `value`, `setValue(value)` | The bound value, when the place provides one (for example a content field). `setValue` re-renders the component with the new value (in a microtask, before the next event) and sends it to the host; the host sends a value back only when it changes elsewhere or when the host rejects the one you set |
| `context` | Data of the place: for a content field `{ record, field }`. Every place also gets `context.domain`, the hostname (no scheme, no port) of the page that shows the component, such as the custom domain of a checkout on one; the frame takes it from the host page's origin |
| `params` | Configuration from the place that uses the component |
| `settings` | The app's public settings |
| `config` | What the merchant set where the component is placed: `config.settings` holds the values of the fields the component declares in its `config.settings` (see [Checkout components](#checkout-components)), and is empty when the host sets none |
| `locale`, `readonly` | Display locale and read-only state |
| `theme` | The host's color theme, `'light'` or `'dark'`, re-rendered when it changes. The frame sets it as `data-theme` and `color-scheme` on its root from its start, so CSS can follow it with `:root[data-theme="dark"]`. The frame's body also starts from the host's text where the component sits, its font, size, line height, color and font smoothing; any style of yours overrides it |
| `ui` | The host's UI kit settings (`{ config }`), for a component that uses the kit (see [Using the host's UI kit](#using-the-hosts-ui-kit)) |
| `setValidity(error)` | Report a validation error, or `null` when valid |
| `fetch` | Like `fetch`, but requests to the app's own origin (app functions, `/app-api`) carry a platform token when the host provides one, so they receive a verified `Swell-Context` with `surface` |
| `call(name, data)` | Deprecated. Calls an action the host offers and resolves with its result: one of the `actions` the host passes to `mount` whose name has no namespace (see [Rendering components](#rendering-components)), or a payment component's `createIntent` and `getIntent`. In Swell's checkout and dashboard `call` reaches only the payment actions, which a payment component uses through `payment` (see [Payment components](#payment-components)) |
| `on(event, handler)` | Handle a host event. Returns a function that removes the handler. Every handler of the event runs, in the order registered, each after the previous one settles; the first error thrown answers the host's `emit`, otherwise the last result other than `undefined` does. A handler registered again, as an effect does on a re-render, moves to the end, so keep steps that depend on each other in one handler. One removed while the event runs is skipped, and one registered meanwhile runs from the next event |

### Using the host's UI kit

A component that uses Swell UI elements gets the host's UI kit, configured like the host's, so its controls look like the host page:

```tsx
// The global SwellUI is ready at the first render; each <swell-*> element loads when its tag first appears
export default function GiftNote() {
  return <swell-input label="Gift note" />;
}
```

- The Swell CLI pushes a component with `ui: true` when its built code creates a `<swell-*>` element: as a tag in markup or JSX, or through `createElement('swell-input')`. An explicit `ui` in the component's `config` wins: `ui: true` for a component that builds tag names at run time, `ui: false` to keep the kit out.
- The platform answers the frame's `<page>.json` with `ui: { url }` for such a component, and the frame imports the kit's loader from it alongside the component bundle, without waiting for the host.
- The loader watches the frame's document: each kit element loads on the first use of its tag, and until then it is hidden and keeps its place in the layout.
- A component that renders kit elements inside a shadow root of its own passes that root to the loader, which then watches it as it watches the document:

  ```ts
  SwellUI.load(shadowRoot);
  ```

- A component that needs elements defined, for example to call their methods, awaits `SwellUI.ready()` (every kit element on the page now) or `SwellUI.ready(['swell-input'])`. It rejects when an element cannot load.
- The types come from `@swell/swell-ui`, which declares the global `SwellUI`, and `@swell/swell-ui/preact`, which types the elements in Preact's JSX. Install the package as a dev dependency, `npm install -D @swell/swell-ui`, and add both to `compilerOptions.types` in `tsconfig.json`. The platform loads the kit's code, so a component imports the kit only as types: the Swell CLI leaves a value import of `@swell/swell-ui` out of the bundle and warns.
- Before the first render the frame calls `SwellUI.configure(config)` with the config the host passed as `ui.config`; without one the kit keeps its defaults. When the host updates `ui`, the frame configures the kit again and the kit restyles in place; the component re-renders as for any update.
- When the kit fails to load, the component still mounts without it and reports ready, and then the frame reports the error, which reaches the host's `error` listeners. The component keeps working, including `emit`.
- A component pushed without `ui: true` never loads the kit.

### Payment components

A component becomes the UI of a payment method by declaring the extension it implements in `config`:

```tsx
import { useEffect } from 'preact/hooks';
import type { PaymentComponentProps, PaymentSubmitResult } from '@swell/apps-sdk/components';

export const config = {
  extension: { id: 'card' },
  targets: [{ id: 'checkout.payment.methods' }],
};

export default function Card({ payment, on, context }: PaymentComponentProps) {
  // Register in an effect, whose cleanup (the function `on` returns) removes the handler of the previous render
  useEffect(() => on('submit', async (): Promise<PaymentSubmitResult> => {
    const intent = await payment.createIntent<{ id: string }>({ amount: context.cart.capture_total });
    return { billing: { intent } };
  }), [on, payment, context]);
  return <div>Card form</div>;
}
```

- `extension: { id }` ties the component to an extension of the app's `swell.json`. An object is the new contract; a string is the legacy `swell.app` contract.
- `targets: [{ id: 'checkout.payment.methods' }]` opts the component into hosted checkout's payment methods place.
- A payment component declares its props as `PaymentComponentProps`: the props of every component, with a `PaymentContext` as `context` (the `target` place, the `cart` with `account_id`, `currency` and `capture_total`, the selected `method`, and the page's `domain`), `payment`, `cart`, the cart methods of [Checkout components](#checkout-components) (`PaymentCartMethods`), and, in `checkout.payment.button`, `checkout` (`PaymentCheckoutMethods`). Pass your own cart type as its second generic, `PaymentComponentProps<never, MyCart>`.
- `submit` (data `PaymentSubmitData`) and `redirect` (data `PaymentRedirectData`, after a redirect back to checkout) handlers return `{ billing }` (`PaymentSubmitResult`), which is merged into the cart's billing.
- `payment.createIntent(data)` and `payment.getIntent(data)` create or read a payment intent through the Swell vault; the account comes from `context.cart.account_id`. The cart in `context` comes from the host page, so when the amount matters, compute or verify it on the server in `create_intent`.
- Render visible content before opening a modal, so the customer sees the component in the payment methods list.

#### A payment method's own Pay button

A provider's window, such as the Apple Pay or Google Pay sheet, a popup or a passkey prompt, opens only from a click in the document that opens it, so a click on the checkout's Pay button cannot open it in your frame. A method whose payment runs in such a window has its own Pay button: a component in the place `checkout.payment.button`, which stands in place of the checkout's Pay button while the method is chosen and places the order once the shopper confirmed:

```tsx
import { useState } from 'preact/hooks';
import type { PaymentComponentProps } from '@swell/apps-sdk/components';
// The provider's SDK
import { wallet } from './wallet';

export const config = {
  extension: { id: 'wallet' },
  targets: [{ id: 'checkout.payment.button' }],
};

export default function WalletButton({ cart, checkout, context, readonly }: PaymentComponentProps) {
  const [busy, setBusy] = useState(false);
  // Where the browser can't pay with the wallet, the method leaves the list
  if (!wallet.available(context.domain)) return null;
  const pay = async () => {
    // The checkout shows what to fix, as its Pay button does, and answers within the click
    if (!(await checkout!.validate!())) return;
    setBusy(true);
    // Opened in the click handler, with nothing slow before it
    const session = wallet.open({ amount: context.cart.capture_total, currency: context.cart.currency });
    try {
      await cart!.submitOrder!({ billing: { wallet: { token: await session.token } } });
      session.complete('success');
    } catch (error) {
      session.complete('failure', (error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return <swell-button size="large" loading={busy} disabled={readonly} onClick={pay}>{context.label}</swell-button>;
}
```

- `checkout.payment.button` holds one component per payment method: the app's component whose `extension.id` is the method's and whose `targets` list the place. The merchant doesn't place it; it comes with the method. A method has a component in `checkout.payment.methods` for fields in its option, one in `checkout.payment.button` for its own button, or both.
- While the method is chosen, its button stands where the checkout's Pay button is, at that button's width, between the total and the legal text. The button components of the other methods stay mounted with no height, so a component that renders nothing, in either place, takes its method out of the list.
- `context.label` is the text of the checkout's Pay button, such as `Pay $25.00`, in the shopper's language. In a component that uses the UI kit (see [Using the host's UI kit](#using-the-hosts-ui-kit)), `<swell-button size="large" loading={busy} disabled={readonly}>{context.label}</swell-button>` looks like the checkout's Pay button. `readonly` is true while the checkout loads or a payment runs.
- `cart.submitOrder({ billing })` places the order as the checkout's Pay button does: the checkout checks its form, saves the cart, recalculates it, merges `billing` into the cart's billing as it merges a `submit` handler's result, and places the order. It resolves with the placed order (`CheckoutOrder`) and rejects with the checkout's message, such as a field error or an unfinished step, which the checkout shows as well; with `The total changed. Check it and pay again.` when the amount due changed since the component last rendered, which then renders with the new cart; or with the order's error. A provider's redirect, an asynchronous payment and the order page follow as after the checkout's Pay.
- `checkout.validate()` checks, as the checkout's Pay button does first, whether the checkout could place the order now, as far as the page knows without the server. It resolves with `true`, or with `false` once the checkout showed the shopper what to fix as a press of Pay shows it: the field errors, the step's message, or an unfinished earlier step, which opens. It answers `false` while an order is being placed. Call it in the button's click handler before the provider's window opens: the window opens only while the click's activation lasts, and the answer comes over `postMessage` in milliseconds. The server's checks, such as a total that changed, still run in `cart.submitOrder`. With Stripe's Express Checkout Element, whose `click` handler has 1 second to open the sheet:

  ```tsx
  expressCheckout.on('click', async (event) => {
    if (await checkout!.validate!()) event.resolve();
    else event.reject();
  });
  ```

- Only the chosen method's button component gets `submitOrder` and `checkout.validate`, and a second `submitOrder` while one runs rejects; a call from a method that is no longer chosen rejects. Components the merchant placed and the components in `checkout.payment.methods` get the other cart methods only.
- A return from the provider's page reaches the method's button component as `redirect`, when the method has one.
- The classic checkout leaves out the methods that have a component in `checkout.payment.button`.

### Checkout components

A component in a hosted checkout place works with the props every component gets:

- `context` is a `CheckoutContext`; a payment method's component gets a `PaymentContext`. The context types come from `@swell/app-types` and `@swell/apps-sdk/components` re-exports them, with `CheckoutCart`, `CheckoutCartItem`, `CheckoutOrder` and `PaymentMethodInfo`.
- `value` holds the app's own fields that the place binds, as one object. `setValue(value)` sets the whole object, so pass it with the change: `setValue({ ...value, gift_message })`. When the host rejects the write, it sends the previous value back and fires `error`.
- `setValidity(message)` holds the checkout's next step and shows the message; `setValidity(null)` releases it.
- `props.fetch` adds the component token, which names the cart, to requests to the app's own origin. Once such a request other than `GET` and `HEAD` settles, the checkout reads the cart again, once for requests that settle close together, so a change the app's backend made shows in `context.cart`.

A component the merchant placed in the checkout, and a shipping extension's component inside its delivery option, declares its props as `CheckoutComponentProps`. Every component on the checkout steps, a payment method's included, changes the cart through `props.cart`, the swell-js cart methods: `addItem(item)`, `updateItem(id, item)`, `removeItem(id)`, `setItems(items)`, `applyCoupon(code)`, `removeCoupon()`, `applyGiftcard(code)` and `removeGiftcard(id)`, typed as `CheckoutCartMethods` with items as `CheckoutCartItemInput`. The checkout runs each one at a time with its own cart writes, after a payment in progress, and the server applies its rules: it sets the prices and checks stock, limits and coupons. A method resolves with the new `CheckoutCart` once every component has it in `context.cart`, and rejects with the server's message, which the component shows. A payment method's own component that calls one while its payment runs is refused at once with `The cart can't change while the payment runs.` `cart` is missing on the order page, whose cart is the placed order.

```tsx
import { useState } from 'preact/hooks';
import type { CheckoutComponentProps } from '@swell/apps-sdk/components';

// The protection plan's product
const PLAN = '<product id>';

export default function ProtectionPlan({ cart, context }: CheckoutComponentProps) {
  const [error, setError] = useState('');
  if (!cart || context.cart.items.some(item => item.product_id === PLAN)) return null;
  return (
    <>
      <button onClick={() => cart.addItem({ product_id: PLAN, quantity: 1 }).catch((e: Error) => setError(e.message))}>Add protection</button>
      {error && <p>{error}</p>}
    </>
  );
}
```

A component can ask the merchant for settings of each placement. It declares them in `config.settings`, each a `text`, `boolean` or `number` field with an `id` and, as it needs them, a `label`, a `description` and a `placeholder`. The editor shows each with one input: a text box, a switch or a number box. The component reads the values from `props.config.settings` by field id; a field the merchant leaves empty is missing there. The checkout sends the values to every shopper, so they are public. The platform refuses any other field type and any `ui` on push. The third type parameter of `ComponentProps` types the values:

```tsx
import type { CheckoutContext, ComponentProps } from '@swell/apps-sdk/components';

export const config = {
  targets: [{ id: 'checkout.*' }],
  settings: [
    { id: 'text', type: 'text', label: 'Banner text' },
    { id: 'bold', type: 'boolean', label: 'Bold text' },
  ],
};

export default function Banner(props: ComponentProps<never, CheckoutContext, { text?: string; bold?: boolean }>) {
  const { text, bold } = props.config.settings;
  return <p style={{ fontWeight: bold ? 600 : 400 }}>{text}</p>;
}
```

### Rendering components

Hosts render installed apps' components with `createComponents`:

```ts
import { createComponents } from '@swell/apps-sdk/components';

const components = createComponents({ storeId: 'my-store', publicKey: 'pk_...' });

const badge = components.mount('#badge', {
  app: 'my_app',
  component: 'ProductBadge',
  context: { product },
});

badge.on('change', (value) => { /* … */ });
badge.on('error', (error) => { /* show that the component is unavailable */ });
badge.update({ context: { product: nextProduct } });

await badge.ready;
const result = await badge.emit('submit', data);
badge.unmount();
```

`mount` returns the handle right away and loads the app's component list in the background. It throws only when the target element does not exist.

The `context` you pass to `mount` and `update` leaves out `domain`, and its type omits it: the frame sets `context.domain` from your page's origin.

| Handle | Description |
| --- | --- |
| `ready` | Resolves when the component has mounted in its frame, with the target's height and `data-empty` already set from its first render. Rejects when the app or component cannot be loaded, when the frame page does not start within 10 seconds of loading, when the props cannot be sent, or when you unmount first |
| `on(event, handler)` | Listen to `change` (new value), `validity` (error or `null`), `fetched` (a `props.fetch` request to the app's own origin other than `GET` and `HEAD` settled, once for those that settle close together: the app's backend may have changed your data) and `error` (load, start, token and component failures, including the ones that reject `ready`). Returns a function that removes the listener; other event names are ignored |
| `update(input)` | Re-render with new `value`, `context`, `params`, `readonly`, `locale`, `theme`, `ui` or `config` (`{ settings }`, the placement's settings). Updates made before the component list loads are kept |
| `emit(event, data)` | Waits for `ready`, then resolves with the last result other than `undefined` of the component's `on` handlers for the event, or rejects with the first error one throws |
| `focus()` | Moves keyboard focus to the component's first control, for example when your form focuses its first invalid field. During overlay, to the component's modal |
| `unmount()` | Removes the frame. Before the component list loads, it cancels the mount; `ready` and pending `emit` calls reject |

Pass `ui: { config }` to `mount` with the config your page gives Swell UI (a plain, structured-cloneable object), and update it when it changes. Components that use the kit apply it in their frames; others ignore it.

Pass `actions` to `mount` to offer host actions. The actions `cart.<method>` reach a component as `props.cart.<method>(...)` and get the method's arguments as a list: `cart.updateItem` gets `[id, item]`, `cart.submitOrder` gets `[{ billing }]`. `props.cart` holds the methods you offer and is missing when you offer none: offer every method of `CheckoutCartMethods`, and `cart.submitOrder` to the chosen payment method's button component only. The action `checkout.validate` reaches that component as `props.checkout.validate()`, and `props.checkout` is missing when you don't offer it. Components reach an action without a namespace only with the deprecated `call(name, data)`. Payment components get the built-in `createIntent` and `getIntent` as `payment.createIntent(data)` and `payment.getIntent(data)`, served by the Swell vault at `vaultUrl` (default `https://vault.schema.io`). Set `vaultUrl` in `createComponents` to use another vault.

Props and event data must be structured-cloneable. Props that cannot be cloned fire `error`, and at mount they also reject `ready`; event data that cannot be cloned rejects that `emit` call.

Hosts that have their own session, like the Swell admin, pass `getToken: (app) => Promise<{ token, expires }>`. The token is refreshed a minute before it expires; if a refresh fails, the component keeps the current token and the host retries. Without `getToken` the frame gets no token, and `props.fetch` sends requests without a token header.

The frame is an iframe inside the target element, so it behaves like any element of your page: it takes part in the layout, your popovers, sticky bars and dialogs stack over it, scrolling containers clip it, and Tab and Shift+Tab move into it and on to the neighbouring elements. Tab skips a component whose frame has not started yet, failed to start or reported an error before it rendered. The target's height follows the component's content from the frame's first report on, and is then at least 1px so that a modal opened from an empty component can still cover the viewport. While the component renders nothing, the element the frame fills, the target or, in a place, each component's own element in it, has the `data-empty` attribute, so your CSS can take back the room around it: its margins, its container's gap, and with a negative margin its pixel. Keep that element laid out at its width with its pixel unclipped: browsers stop rendering a cross-origin frame that is out of view, such as one under `display: none` or clipped by an ancestor of no height, so the component could neither show its next content nor open a modal. An older frame runtime never sets `data-empty`. The frame itself never scrolls, so content reaching past the component's sides shows no scrollbars. The frame's body takes the text of the target's place: its font family, size, weight, style, line height, letter spacing, color and font smoothing, as an element there would inherit them, so plain text in the component looks like your page's. They sit in a cascade layer below every style of the component, layered or not, and `rem` keeps the browser's root size. The host reads them again when you call `update()` and sends them when they changed, such as after a theme switch; a change made without an `update()`, or a color still in a transition when you call it, reaches the frame with the next `update()`. A web font of your page is not loaded in the frame, so the next font in the family list shows unless the component loads it. Do not move the target in the DOM while the component is mounted: browsers reload a moved iframe, so the component would start again with the current props.

When a component opens a modal (a payment SDK's 3D Secure challenge, a QR code), its frame covers the viewport until the modal closes. The frame enters the browser's top layer (the Popover API), so z-index, `transform`, `opacity` and `overflow` on the target's ancestors cannot confine it; in browsers without the Popover API it is a fixed box with the highest z-index, which a transformed or filtered ancestor still confines. Meanwhile the rest of your page is `inert` and does not scroll, and keyboard focus moves into the modal. The component itself stays where it was in your page: a part of it that a sticky bar covered, or that its scroller cut off, stays hidden, though the frame is above both.

An open popover in the component, such as the list of a select, needs more room than the component's own box, so its frame covers the viewport the same way while the popover is open: the component stays where it was and keeps focus and its controls, and the popover can open past the component's edges, as the UI kit's lists do. A click outside the popover closes it, as on any page.

Component frames load from the app installation's origin, a subdomain of `swell.store`. If the host page has a Content Security Policy, allow these origins in `frame-src`, for example `frame-src https://*.swell.store`.

#### Rendering a place

Hosts that render the components of a place, such as hosted checkout, mount the place instead of one component:

```ts
const methods = components.mount('#payment', {
  target: 'checkout.payment.methods',
  select: (c) => c.app === method.extension_app_id && c.extension?.id === method.id,
  context: { cart },
});
methods.on('validity', (error) => { /* … */ });
const results = await methods.emit('submit', { billing });
```

The handle has `ready`, `components` (the mounted components), `on('validity' | 'fetched' | 'error')`, `update` (context, params, readonly, locale, theme and ui; a place has no bound value), `emit`, `focus` and `unmount`. `emit` waits for `ready` and resolves with an array, one result per component that handled the event.

The platform returns every component of the store's active installed apps that declares the target; the host decides which of them to mount. `select` is called once for each of them before any frame is created, with its `name`, `app` (the app id), `targets` and `extension` (`id` and `type`), but not the app settings. It returns `true` for the components to mount; without `select` the place mounts all of them. A `select` that throws fails the place like a failed load: `ready` rejects, `error` fires, and no frames are created. `select` is fixed at mount; remount the place to change the method.

Hosts cannot override the built-in payment actions: `createIntent` and `getIntent` win over `actions` of the same names.

### Hosting storefront app blocks

A storefront app that lets merchants place installed apps' blocks (widgets an app declares in its `swell.json` `storefront.embeds`) reads the declarations on its server, and starts the block runtimes in the page. `@swell/apps-sdk/blocks` reads the declarations as strictly as the app block standard asks: a declaration that breaks one rule is left out whole, so the page never shows part of an app.

```ts
import { appFrontendOrigin, blockAllowedOn, blockCspSources, blockPlacedAs, fillBlockDefaults, readInstalledBlocks } from '@swell/apps-sdk/blocks';

// GET /:clients/:self/apps?expand=app with your installation's key, on your server
const apps = readInstalledBlocks(installations, {
  origin: (installationId) => appFrontendOrigin(context.adminUrl, context.storeId, installationId),
  onProblem: (message) => console.warn(message), // log each once
});

blockAllowedOn(block, 'product');       // where a merchant may place a block, and where it renders
blockPlacedAs(block, 'inline');         // offered inside sections that accept app blocks; 'section': as a section of its own
block.position;                         // { page, after?, before?, section? }: where to offer adding it, never placed without the merchant
block.sample;                           // { source | data, image?, height? }: what the editor renders it from, never a shopper's data
fillBlockDefaults(block);               // a new instance's settings: each prop's default (pickers and page props have none)
fillBlockDefaults(block, settings);     // a placed block's settings, with the defaults of props it hasn't set
const csp = blockCspSources(scriptApps, componentApps); // { scriptSrc, connectSrc, imgSrc, frameSrc }
```

Each app has its blocks, its script (an https URL on its installation's frontend) with its `integrity`, the third-party `connect` and `img` origins its script uses, and for `component` blocks the `frame` origin they load from. `readAppBlocks` reads one entry whose `script` is already an https URL. A block's `position` only steers the editor's offer, and its `sample` only the editor's render (`source`, one of the app's `storefront.data` ids, or `data`, at most 8 KB of JSON; an `image` on Swell's CDN and a `height` from 40 to 1200 px for the canvas's stand-in), so one that breaks its rules is left out (`onProblem` says so) and the block kept. A `frontend://` image is accepted and left out: `swell app push` doesn't upload it to Swell's CDN yet.

Render each placed block as `<div class="swell-app-block" data-app-block="<app>/<block>" data-app-props="<json>">…fallback…</div>`, load each app's script once on pages that hold its `script` blocks, and start the runtimes:

```ts
import { startBlockRegistry } from '@swell/apps-sdk/blocks';
import { startComponentBlocks } from '@swell/apps-sdk/components';

startBlockRegistry({ apps: ['my_app'], storefront: { storeId, storefrontId, mode: 'live' } });

startComponentBlocks({
  storeId,
  publicKey: 'host',                    // a placeholder: `url` reads the list on your server with your key
  url: `${location.origin}/your-components`,
  getToken: (app) => fetch(`/.swell/component-token?app=${app}`).then((r) => r.json()),
  blocks: { 'my_app/gift_card': { component: 'GiftCardForm', title: 'Gift card' } },
  storefront: { storeId, storefrontId, locale: 'en-US', mode: 'live' },
  page: { type: 'product', id: productId },
});
```

`startBlockRegistry` makes `window.SwellAppBlocks` an object whose `push` registers an app's blocks (registrations pushed before it starts count too). It mounts each block on every matching element, now and when one is added later (a cart drawer), once per element; it cleans up when the element leaves the page, and cleans up and mounts again when its props change. It ignores apps the page didn't load and a second registration of an app. Each mount gets `{ props, app, block, storefront, proxy, page, onPageChange }`, `proxy` being the app proxy's path on the page's origin and `page` the `page` option: `{ type, id?, selection? }`, the page type (`BLOCK_PAGES`) and, on a product, category, content page or blog post page, its record's id. Pass a function of the mount element instead to tell a cart drawer's blocks `{ type: 'cart' }`.

On a product page with options, tell the blocks what the shopper has picked with `page.selection`: `{ variant_id?, options: [{ id, value_id, name?, value? }] }`, the picked values alone. Leave out text options: what a shopper typed isn't the blocks' to read. Both runtimes return a function with `setPage(page)`; call it with the whole new page each time the shopper picks another value. A `script` block hears of it through `context.onPageChange((page) => …)`, which returns a function that stops it, and a component renders again with the new `context.page`. A block whose own page is the same, such as one in a cart drawer, hears nothing.

```ts
const scripts = startBlockRegistry({ …, page: { type: 'product', id: productId, selection } });
form.addEventListener('change', () => scripts.setPage({ type: 'product', id: productId, selection: readSelection(form) }));
```

`startComponentBlocks` mounts each `component` block's App Component in a frame on its app's origin, with the block's props as `params` and `{ storefront, tokens, page }` as `context` (`tokens`: the element's `--swell-*` theme properties, listed in `BLOCK_TOKENS`; `page`: its `page` option, which takes the same value or function as the registry's). It sets `data-app-frame-ready` on the element once the frame is ready, so your CSS can hide the fallback, and unmounts the frame when the element leaves. The component's `locale` is `storefront.locale`, and its `theme` the `theme` option: `'light'` (the default) or `'dark'`, or a function of the mount element when some sections are dark. A block that can't start (its app no longer has the component, the list or the frame can't be reached, the component fails as it loads) keeps its fallback and is tried again after 5, 20, 80 and 320 seconds, then not until its props change or the page loads again. Both return a function that stops them, and take `attribute` for a host whose elements name their block in another attribute.

## API reference

### Backend client

Pass `{ context }` for a frontend request, or explicit credentials for an external
server. Backend calls require an access token or secret key and an absolute HTTP(S)
`apiHost`. Do not mix input sources. Invalid constructor options throw immediately;
all backend methods return promises and reject on failure.

| Method | Result |
| --- | --- |
| `get(path, query?)` | Response data |
| `post(path, data?)`, `put(path, data?)`, `delete(path, data?)` | Response data |
| `settings(appId?)` | Installed-app settings; defaults to the configured app ID |
| `workflows.create(name, params?)` | Created workflow instance |
| `transaction(ops, options?)` | Operation results in input order |
| `functions.call(appId, name, data?, options?)` | Function response payload |

Response generics describe expected data without validating it. `SwellCollection<T>`
is for ordinary paginated lists; aggregations and `page: false` return other shapes.

Requests stay on the configured host; redirects are refused. Use endpoint paths,
not absolute URLs. Request IDs are forwarded when supplied. GET queries use bracket
notation, omit undefined values, encode Dates as ISO strings, and preserve native
null separately from the string `'null'`. Other methods send JSON.

**Workflows:** supplied parameters must be JSON-safe and at most 128 KiB of serialized
UTF-8 JSON. Omitted parameters are not sent. Invalid or oversized parameters reject
with `workflow_params_unserializable` or `workflow_params_too_large`.

**Transactions:** each operation contains `method`, `url` and optional `data`.
Retries are off by default. Set `retry: true` or
`retry: { limit: 3, base: 100, max: 5000, jitter: true }` to enable them. These are the
defaults: `limit` counts additional attempts, and delays are in milliseconds. Only
`transaction_conflict` and `transaction_throttled` retry. Ordinary requests and network
failures are not retried.

**Private functions:** use the app slug from `context.appId` and authorize the caller
first. `options.method` defaults to `post`; `get`, `put` and `delete` are also supported.
GET data must contain only flat string, number or boolean values. Caller headers are
not forwarded; response status and headers are not returned. Function errors and
non-2xx statuses reject with `SwellError`.

Private-app calls require platform support for app-slug lookup and fail on deployments
without it. Function execution and `req.swell` remain managed by the CLI and platform.

### Cookies and caching

Cookie adapters exchange decoded values and own the current state. If your framework
reads only incoming cookies, track pending writes and deletions in request-local state.
The SDK keeps no cookie cache.

Native cookie names and defaults apply: path `/`, one week, `sameSite: 'lax'`.
`cookieOptions` replaces these defaults; `{}` delegates attributes to the adapter.
Per-write attributes take precedence.

Omit `cookies.set` for read-only access. Attempted writes then throw, including session
rotation during GET requests. A supplied writer may throw or skip a write; after a skip,
its reader must still report the actual state. Writer return values are ignored.
Persist cookies in writable route handlers or actions.

Let the reader return every Swell cookie, `swell-visitor` included: swell-js sends it
as `X-Visitor`, so a cart created on the server keeps its ad attribution. Record consent
with `swell.consent.set()` from the browser's swell-js; on the server it rejects.

For API response caching, replace `storefront.request` before first use. The SDK
leaves response caching to your application.

### Request context options

`verifySwellContext(headers, { env?, appId?, storeId?, vaultUrl? })` returns the request
context or throws if verification fails. Set `appId` and, for a single-store app,
`storeId` from trusted configuration to reject contexts intended for another app or
store. Without these options, it verifies the source but does not restrict the
destination. `vaultUrl` provides an optional vault endpoint override.

Configuration is read from `process.env`, or from `env` when supplied. Workers without
Node compatibility should pass their bindings as `env`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `SWELL_VERIFY_HEADERS` | enabled | Set exactly `"false"` to skip signature verification during local development. |
| `SWELL_HEADERS_JWKS_URL` | `https://keys.swell.store/jwks.json` | Override the verification-key endpoint. |

For local development against a local Swell instance, put `SWELL_VERIFY_HEADERS=false`
in `.dev.vars`. Remove it or set it to `"true"` to restore verification. Token structure
and claim validation still apply, but the context is no longer authenticated: anyone
who can reach the frontend directly can supply forged context, including a store user.
Use this bypass only for local development.

For server integrations, construct `SwellBackendAPI` with explicit credentials and
`createStorefrontClient` with explicit public configuration. These clients do not
require an HTTP request or a store user.

### Webhook options

`verifySwellWebhook(headers, body, { url, env?, appId?, storeId? })` returns the webhook or
throws if verification fails. Pass `appId`, `storeId` or both from trusted configuration:
`appId` accepts only webhooks of apps with that id, and `storeId` only the webhooks of
that store. Without either it throws, since any Swell store can send a signed webhook to
any address. An app id is unique to its developer and store, so another developer's
private app can have yours: check `storeId` against the stores your app is installed in
before acting for one.

`url` is the address the webhook is set to in Swell: a string, a `URL`, or an object
with its `href`, such as Next's `request.nextUrl`. The signature
names the endpoint Swell sent the request to, so a request that one endpoint of a store
received and sent on to another is refused there. Pass the address from your
configuration. The request URL serves only where the platform routes requests to your
endpoint strictly by its host; never build it from the `Host` or `X-Forwarded-*` headers,
which the sender sets. The same address written another way, with an upper-case host, a
default port or a fragment, matches; its path and query must be the same.

It reads the same configuration as the request context. `SWELL_VERIFY_HEADERS=false`
also turns off webhook verification, so while it is set anyone can send a webhook your
endpoint accepts.

Swell retries a delivery that fails, and a signature stays valid for five minutes, so
one event can arrive more than once. Skip an `eventId` you have already handled. Order
webhooks, which an order's checkout calls as it runs, carry no `eventId` or `webhookId`.

### Store users

`requireStoreUser(context)` returns `{ userId, storeId }` or throws `SwellError` with
status 401 and code `store_user_required`. For optional access, read
`context.storeUser`, which is null for visitors.

A store user is anyone signed in to the store's dashboard, including partners and Swell
support, who may not appear in the store's own user list. Swell's proxy handles their
authentication and write-origin checks; your application decides what each store user
may do.

### Errors

Import `SwellError` from the root package. Use `status` and optional `code`/`body` for
error handling; `message` is for people and may change.

- Structured backend errors retain their body; string errors have no body.
- HTTP-200 non-GET validation failures use status 400 and the `errors` field map as
  `body`. Successful GET responses containing `errors` are returned as data.
- Function invocation failures retain the response payload, or the invocation envelope
  when the payload is null or absent, in `body`.
- Header verification uses 401 / `invalid_swell_context` for absent, malformed, expired
  or rejected tokens, and 503 / `swell_jwks_unavailable` for key-service failures. The
  message says when the header is absent or the context expired.
  Webhook verification uses 401 / `invalid_swell_webhook` and the same 503.
- Backend/storefront network errors remain native. Local configuration errors may be
  ordinary `Error` instances; not every failure is a `SwellError`.

## Development

```sh
npm ci
npm run verify
```

`verify` builds the SDK, runs unit tests and typechecks, then checks the packed package,
browser/Worker boundaries and workerd execution.

## License

[MIT](LICENSE)

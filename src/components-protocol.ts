export const PROTOCOL = 'swell:component';
/**
 * Protocol evolution: changes within version 1 are additive. Both sides ignore message types and
 * fields they do not know, so new messages and fields need no version change. A breaking change
 * (a removed or renamed message or field, or a changed meaning) needs a new version.
 */
export const PROTOCOL_VERSION = 1;
export const TOKEN_HEADER = 'Swell-Component-Token';

/**
 * The edges, in the host viewport, past which the host's page hides the component: the bottom of a sticky bar over
 * it, or an edge of its scroller. A side without an edge is not hidden.
 */
export interface Clip {
  readonly top?: number;
  readonly right?: number;
  readonly bottom?: number;
  readonly left?: number;
}

/** Placeholder position in the host viewport. */
export interface Rect {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  // Optional: none when the page hides no part of the component, and an older host sends none
  readonly clip?: Clip;
}

/** Component props as sent over postMessage: data only. */
export interface WireProps {
  value: unknown;
  context: unknown;
  params: Record<string, unknown>;
  settings: Record<string, unknown>;
  locale: string;
  readonly: boolean;
  theme: 'light' | 'dark';
  // Optional: a host before the UI kit sends none
  ui?: { config?: object };
  // Optional: a host without placement settings, or before them, sends none
  config?: { settings: Record<string, unknown> };
}

/** The properties of the host's text that a frame's body takes, as an element in the host's page would inherit them. */
export const HOST_TEXT = [
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'color',
  '-webkit-font-smoothing',
  '-moz-osx-font-smoothing',
] as const;

/** The host's text where the component sits, as computed values; a property the host's browser lacks is left out. */
export type HostText = Partial<Record<(typeof HOST_TEXT)[number], string>>;

export type HostMessage =
  // text: the host's text; an older host sends none and the frame keeps the browser's defaults
  | { type: 'init'; props: WireProps; token: string | null; actions?: string[]; text?: HostText }
  | { type: 'text'; text: HostText }
  | { type: 'update'; props: Partial<WireProps> }
  | { type: 'token'; token: string | null }
  | { type: 'event'; call: number; name: string; data: unknown }
  | { type: 'reply'; call: number; result?: unknown; error?: string }
  | { type: 'rect'; rect: Rect }
  | { type: 'focus' };

export type FrameMessage =
  // themes: the frame shows the theme prop, which a frame runtime older than 2.0.0-alpha.9 does not.
  // staged: the frame answers an overlay's first rect with `placed` and takes that place when its size changes, so
  // the host covers the viewport only after `placed`; an older frame runtime is covered at once
  | { type: 'hello'; themes?: boolean; staged?: boolean }
  | { type: 'ready' }
  | { type: 'change'; value: unknown }
  | { type: 'validity'; error: string | null }
  // empty: the component renders nothing, and `height` is the frame's least, 1px; an older frame runtime sends none
  | { type: 'resize'; height: number; empty?: boolean }
  | { type: 'overlay'; on: boolean }
  | { type: 'placed' }
  | { type: 'result'; call: number; result?: unknown; error?: string }
  | { type: 'call'; call: number; name: string; data: unknown }
  // A `props.fetch` request other than GET and HEAD settled, the last of those that settled close together: the app's
  // backend may have changed the host's data
  | { type: 'fetched' }
  | { type: 'error'; message: string };

interface Envelope {
  $swell: typeof PROTOCOL;
  v: number;
  channel: string;
}

export function wrap<T extends HostMessage | FrameMessage>(channel: string, message: T): T & Envelope {
  return { ...message, $swell: PROTOCOL, v: PROTOCOL_VERSION, channel };
}

/** The message when it belongs to this protocol version and channel, otherwise null. */
export function unwrap<T extends HostMessage | FrameMessage>(data: unknown, channel: string): T | null {
  if (!data || typeof data !== 'object') return null;
  const envelope = data as Partial<Envelope> & { type?: unknown };
  if (envelope.$swell !== PROTOCOL || envelope.v !== PROTOCOL_VERSION || envelope.channel !== channel || typeof envelope.type !== 'string') return null;
  return data as T;
}

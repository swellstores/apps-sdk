import type { Clip, Rect } from './components-protocol.js';

export interface PlacedFrame {
  readonly iframe: HTMLIFrameElement;
  /**
   * Sizes the placeholder, which the iframe fills, to the component's height, at least 1px so that a modal opened from
   * an empty component has an area, and marks it `data-empty` while the component renders nothing.
   */
  setHeight(height: number, empty?: boolean): void;
  /** The placeholder position, with the edges past which the page hides the component. */
  place(): Rect;
  /** Covers the viewport while the component shows a modal or an open popover. Returns the placeholder position. */
  setOverlay(on: boolean): Rect;
  destroy(): void;
}

// A plain block that fills the placeholder. During overlay the iframe is also a popover: these inline styles keep
// the user agent's popover border, padding and colors off it
const IN_FLOW: Record<string, string> = {
  display: 'block', position: 'static', inset: 'auto', margin: '0', padding: '0', border: '0',
  width: '100%', height: '100%', 'max-width': 'none', 'max-height': 'none', overflow: 'visible',
  background: 'transparent', 'z-index': 'auto',
};
// The z-index only matters without the Popover API: the top layer is above every z-index
const COVER: Record<string, string> = { position: 'fixed', inset: '0px', width: '100vw', height: '100vh', 'z-index': '2147483647' };

function rectOf(element: HTMLElement): Rect {
  const { top, left, width } = element.getBoundingClientRect();
  return { top, left, width };
}

// Where the lines that look for the iframe's hidden edges cross it, as shares of its part in the viewport
const LINES = [0.25, 0.5, 0.75];

/**
 * How far from the start of a line the iframe first shows, or null when it shows nowhere the line looks. A coarse
 * walk finds where it shows, and halving then finds the edge to a quarter of a pixel.
 */
function hiddenLength(shows: (offset: number) => boolean, length: number): number | null {
  if (shows(0.5)) return 0;
  const stride = Math.max(8, length / 16);
  let hidden = 0.5;
  let shown = -1;
  for (let offset = stride; offset < length && shown < 0; offset += stride) {
    if (shows(offset)) shown = offset;
    else hidden = offset;
  }
  if (shown < 0) return null;
  while (shown - hidden > 0.25) {
    const middle = (hidden + shown) / 2;
    if (shows(middle)) shown = middle;
    else hidden = middle;
  }
  return shown;
}

/**
 * The edges past which the page hides the iframe while it is in the page: where something of the page is over it,
 * such as a sticky bar, or where its scroller ends. Each side takes the least that three lines across the iframe
 * find hidden, so something over one corner hides nothing. Undefined when no side is hidden, and when the iframe
 * shows nowhere the lines look, as under a see-through layer of the page: hiding the component would lose it.
 */
function clipOf(iframe: HTMLIFrameElement, window: Window): Clip | undefined {
  const root = iframe.getRootNode() as Document | ShadowRoot;
  if (typeof root.elementFromPoint !== 'function') return undefined;
  const box = iframe.getBoundingClientRect();
  // Past the viewport nothing needs hiding: the covering iframe ends there too
  const top = Math.max(box.top, 0);
  const left = Math.max(box.left, 0);
  const height = Math.min(box.bottom, window.innerHeight) - top;
  const width = Math.min(box.right, window.innerWidth) - left;
  if (!(width >= 1 && height >= 1)) return undefined;
  const shows = (x: number, y: number) => root.elementFromPoint(x, y) === iframe;
  const least = (hidden: (share: number) => number | null) => {
    const found = LINES.map(hidden).filter((length): length is number => length !== null);
    return found.length ? Math.min(...found) : null;
  };
  const fromTop = least(share => hiddenLength(offset => shows(left + width * share, top + offset), height));
  if (fromTop === null) return undefined;
  const fromBottom = least(share => hiddenLength(offset => shows(left + width * share, top + height - offset), height)) ?? 0;
  const fromLeft = least(share => hiddenLength(offset => shows(left + offset, top + height * share), width)) ?? 0;
  const fromRight = least(share => hiddenLength(offset => shows(left + width - offset, top + height * share), width)) ?? 0;
  if (!fromTop && !fromBottom && !fromLeft && !fromRight) return undefined;
  return {
    ...(fromTop > 0 && { top: top + fromTop }),
    ...(fromRight > 0 && { right: left + width - fromRight }),
    ...(fromBottom > 0 && { bottom: top + height - fromBottom }),
    ...(fromLeft > 0 && { left: left + fromLeft }),
  };
}

/**
 * Puts the component iframe in the placeholder, so it lays out, stacks, clips and takes focus like any other
 * element of the host page. For overlay the iframe enters the top layer as a manual popover: it covers the
 * viewport above everything else and escapes its ancestors' opacity, transform, filter and overflow, without
 * moving in the DOM (a moved iframe reloads). Without the Popover API it is a fixed box with the top z-index,
 * which a transformed or filtered ancestor still confines. During overlay the rest of the page is inert and
 * does not scroll. The covering iframe is above all of the page, also above what hid a part of the component,
 * so the place the frame gets for its root names the edges past which the component stays hidden.
 */
export function placeFrame(placeholder: HTMLElement, src: string, title: string, onOverlayRect: (rect: Rect) => void): PlacedFrame {
  const document = placeholder.ownerDocument;
  const window = document.defaultView;
  if (!window) throw new Error('Component placeholder must be attached to a window');
  const iframe = document.createElement('iframe');
  iframe.src = src;
  iframe.title = title;
  iframe.setAttribute('allow', 'payment *; publickey-credentials-get *');
  const style = (styles: Record<string, string>) => {
    for (const name in styles) iframe.style.setProperty(name, styles[name]);
  };
  style(IN_FLOW);
  // No height until the component reports one: an iframe without a height is 150px
  placeholder.style.height = '0px';
  placeholder.appendChild(iframe);

  let overlay = false;
  let frame = 0;
  let lastRect = '';
  // Under the covering iframe nothing of the page can be found, so overlay keeps the edges found before it. They
  // are the viewport's: a sticky bar or a scroller's edge stays where it is while the component moves under it
  let clip: Clip | undefined;
  const place = (): Rect => {
    if (!overlay) clip = clipOf(iframe, window);
    const rect = rectOf(placeholder);
    return clip ? { ...rect, clip } : rect;
  };
  let savedOverflow: string | null = null;
  // Elements made inert for the overlay, restored after it; elements that were inert already are left alone
  let inerted: Element[] = [];

  const keyOf = (rect: Rect) => `${rect.top}:${rect.left}:${rect.width}`;
  const follow = () => {
    const rect = place();
    const key = keyOf(rect);
    if (key !== lastRect) {
      lastRect = key;
      onOverlayRect(rect);
    }
    frame = window.requestAnimationFrame(follow);
  };

  // Everything beside the iframe's ancestors: focus and clicks cannot reach the page under the overlay
  const inertRest = () => {
    for (let node: Element = iframe; node.parentElement && node !== document.body; node = node.parentElement) {
      for (const sibling of Array.from(node.parentElement.children)) {
        if (sibling === node || sibling.hasAttribute('inert')) continue;
        sibling.setAttribute('inert', '');
        inerted.push(sibling);
      }
    }
  };

  const lockScroll = (lock: boolean) => {
    const root = document.documentElement;
    if (lock && savedOverflow === null) {
      savedOverflow = root.style.overflow;
      root.style.overflow = 'hidden';
    }
    if (!lock && savedOverflow !== null) {
      root.style.overflow = savedOverflow;
      savedOverflow = null;
    }
  };

  // The iframe is a popover only during overlay, so host styles for [popover] never reach it in the page.
  // showPopover throws for an iframe out of the page or already shown; the overlay styles apply either way
  const popover = (show: boolean) => {
    if (show) iframe.setAttribute('popover', 'manual');
    const toggle = show ? iframe.showPopover : iframe.hidePopover;
    try {
      if (typeof toggle === 'function') toggle.call(iframe);
    } catch {
      // Out of the page, or already in that state
    }
    if (!show) iframe.removeAttribute('popover');
  };

  const release = () => {
    window.cancelAnimationFrame(frame);
    for (const element of inerted) element.removeAttribute('inert');
    inerted = [];
    lockScroll(false);
  };

  return {
    iframe,
    setHeight(height, empty = false) {
      placeholder.style.height = `${Math.max(1, height)}px`;
      placeholder.toggleAttribute('data-empty', empty);
    },
    place,
    setOverlay(on) {
      // Before the iframe covers the viewport, while the page still shows what hides it
      const rect = on ? place() : rectOf(placeholder);
      if (on === overlay) return rect;
      overlay = on;
      if (on) {
        style(COVER);
        popover(true);
        lockScroll(true);
        inertRest();
        lastRect = keyOf(rect);
        frame = window.requestAnimationFrame(follow);
      } else {
        release();
        popover(false);
        style(IN_FLOW);
        clip = undefined;
      }
      return rect;
    },
    destroy() {
      release();
      iframe.remove();
      placeholder.style.height = '';
      placeholder.removeAttribute('data-empty');
    },
  };
}

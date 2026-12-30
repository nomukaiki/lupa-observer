// Which of a screen's shapes someone saw. A layout has a card of its own in the
// dashboard. Within a layout, sizes tell apart windows on which the same place can
// be something else; they are only shown where each has enough clicks.

/** Window widths from which a website counts as made for a tablet and for a computer. Many sites change there. */
const TABLET = 768;
const DESKTOP = 1024;
/** An iPad app in a window narrower than this has the layout of an iPhone. */
const IPAD_NARROW = 600;
/** The widest small phone, the narrowest large one, and the narrowest wide window on a computer. */
const SMALL = 380;
const LARGE = 414;
const WIDE = 1536;

/** `width` is 0 when the SDK does not say: then the kind of device decides. */
export function layoutOf(platform: string, device: string, width: number): string {
  if (platform === "web") {
    if (width > 0) return width < TABLET ? "phone" : width < DESKTOP ? "tablet" : "desktop";
    return device === "Phone" ? "phone" : device === "Tablet" ? "tablet" : "desktop";
  }
  if (platform === "ios") return device.startsWith("iPad") && !(width > 0 && width < IPAD_NARROW) ? "tablet" : "phone";
  return "";
}

/** The same in SQL, for the events. */
export const LAYOUT = `multiIf(
  platform = 'web' AND window_width > 0, multiIf(window_width < ${TABLET}, 'phone', window_width < ${DESKTOP}, 'tablet', 'desktop'),
  platform = 'web', multiIf(device = 'Phone', 'phone', device = 'Tablet', 'tablet', 'desktop'),
  platform = 'ios', if(startsWith(device, 'iPad') AND NOT (window_width > 0 AND window_width < ${IPAD_NARROW}), 'tablet', 'phone'),
  '')`;

/**
 * The kind of device in SQL, for the events: the layout, or what a platform
 * without layouts runs on. Never empty.
 */
export const DEVICE = `multiIf(
  platform IN ('web', 'ios'), ${LAYOUT},
  platform = 'macos', 'desktop',
  platform = 'watchos', 'watch',
  platform = 'tvos', 'tv',
  'other')`;

/** In SQL, for rows with a layout. Empty where the width is not known or the layout is not split. */
export const SIZE = `multiIf(
  window_width = 0, '',
  layout = 'phone', multiIf(window_width <= ${SMALL}, 'small', window_width < ${LARGE}, 'standard', 'large'),
  layout = 'desktop', if(window_width < ${WIDE}, 'standard', 'wide'),
  '')`;

/**
 * What a picture can be of, and how wide the window is for it. The standard size
 * has the layout's own picture. The camera has the same widths.
 */
export const WIDTHS: Record<string, number> = {
  phone: 393,
  "phone-small": 375,
  "phone-large": 430,
  tablet: 810,
  desktop: 1280,
  "desktop-wide": 1920,
};

/** The name a size's picture is stored under. */
export function pictureLayout(layout: string, size: string): string {
  return size === "standard" ? layout : `${layout}-${size}`;
}

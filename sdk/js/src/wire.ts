// Writes proto/lupa/v1/collector.proto by hand, because a protobuf library would
// make a 3 KB script several times larger. The numbers are the fields' numbers
// there. The tests read the result with the code generated from it.
import type { Event, Size, Tap } from "./client.ts";

type Bytes = number[];

const TYPES = { track: 1, page: 2, identify: 4 };
const IDENTITIES = { kept: 1, page: 2 };
const utf8 = new TextEncoder();

export function encodeBatch(writeKey: string, appVersion: string | undefined, sdkVersion: string, events: (Event | Tap)[]): Uint8Array<ArrayBuffer> {
  const out: Bytes = [];
  text(out, 1, writeKey);
  time(out, 2, new Date().toISOString());
  message(out, 3, (context) => {
    text(context, 1, "web");
    text(context, 2, appVersion);
    text(context, 6, navigator.language);
    text(context, 7, "lupa-web");
    text(context, 8, sdkVersion);
  });
  for (const event of events) {
    if (event.type === "tap") {
      message(out, 5, (tap) => {
        text(tap, 1, event.id);
        time(tap, 2, event.timestamp);
        text(tap, 3, event.page);
        double(tap, 4, event.x);
        double(tap, 5, event.y);
        size(tap, 6, event.window);
      });
    } else {
      message(out, 4, (item) => {
        text(item, 1, event.id);
        number(item, 2, TYPES[event.type]);
        text(item, 3, event.name);
        time(item, 4, event.timestamp);
        text(item, 5, event.anonymous_id);
        text(item, 6, event.user_id);
        text(item, 7, event.session_id);
        text(item, 8, event.page);
        text(item, 9, event.referrer);
        const { utm } = event;
        if (utm) {
          message(item, 10, (campaign) => {
            text(campaign, 1, utm.source);
            text(campaign, 2, utm.medium);
            text(campaign, 3, utm.campaign);
          });
        }
        properties(item, 11, event.properties);
        size(item, 12, event.window);
        if (event.identity) number(item, 13, IDENTITIES[event.identity]);
      });
    }
  }
  return new Uint8Array(out);
}

/** Undefined for events that an earlier version left in the browser. */
function size(out: Bytes, field: number, value: Size | undefined): void {
  if (!value) return;
  message(out, field, (size) => {
    number(size, 1, value.width);
    number(size, 2, value.height);
  });
}

/** A google.protobuf.Struct. */
function properties(out: Bytes, field: number, values: unknown): void {
  // Through JSON, which settles what dates, NaN and undefined become.
  const entries = Object.entries(JSON.parse(JSON.stringify(values ?? {})) as Record<string, unknown>);
  message(out, field, (struct) => {
    for (const [key, value] of entries) {
      if (value === null) continue;
      message(struct, 1, (entry) => {
        text(entry, 1, key);
        message(entry, 2, (item) => {
          if (typeof value === "number") double(item, 2, value);
          else if (typeof value === "boolean") number(item, 4, Number(value));
          else bytes(item, 3, utf8.encode(typeof value === "string" ? value : JSON.stringify(value)));
        });
      });
    }
  });
}

/** A google.protobuf.Timestamp. */
function time(out: Bytes, field: number, iso: string): void {
  const ms = Date.parse(iso);
  if (!(ms >= 0)) return; // Unreadable, or a clock before 1970: the server leaves such an event out.
  message(out, field, (timestamp) => {
    number(timestamp, 1, Math.floor(ms / 1000));
    number(timestamp, 2, (ms % 1000) * 1e6);
  });
}

function text(out: Bytes, field: number, value: string | undefined): void {
  if (value) bytes(out, field, utf8.encode(value));
}

function message(out: Bytes, field: number, write: (out: Bytes) => void): void {
  const inner: Bytes = [];
  write(inner);
  bytes(out, field, inner);
}

function bytes(out: Bytes, field: number, data: ArrayLike<number>): void {
  varint(out, field * 8 + 2);
  varint(out, data.length);
  append(out, data);
}

function number(out: Bytes, field: number, value: number): void {
  varint(out, field * 8);
  varint(out, value);
}

function double(out: Bytes, field: number, value: number): void {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value, true);
  varint(out, field * 8 + 1);
  append(out, new Uint8Array(view.buffer));
}

/** Seven bits at a time, lowest first. Division, because bit operators stop at 32 bits. */
function varint(out: Bytes, value: number): void {
  for (; value > 127; value = Math.floor(value / 128)) out.push((value % 128) | 128);
  out.push(value);
}

/** Not push(...data): a long text would be more arguments than a call can take. */
function append(out: Bytes, data: ArrayLike<number>): void {
  for (let i = 0; i < data.length; i++) out.push(data[i]!);
}

import type { IncomingMessage } from "node:http";
import { isIPv6 } from "node:net";
import { same } from "./auth.ts";

/** `burst` events at once, and after that `perMinute`. */
export interface Limit {
  burst: number;
  perMinute: number;
}

/** Room for an office behind one address, and for a phone that sends 1,000 events it kept while offline. */
export const PER_ADDRESS: Limit = { burst: 1_000, perMinute: 300 };
/** Ten times that, so that one address alone cannot use up an app's allowance. */
export const PER_APP: Limit = { burst: 10_000, perMinute: 3_000 };

/** How many addresses are remembered at once: a flood from many must not fill the memory. */
const MAX_KEYS = 50_000;
const LOG_EVERY_MS = 60_000;

/** An allowance per key that fills up again steadily. */
export class Allowances {
  private readonly limit: Limit;
  private readonly maxKeys: number;
  /** The one used longest ago comes first. */
  private readonly used = new Map<string, { left: number; at: number }>();

  constructor(limit: Limit, maxKeys = MAX_KEYS) {
    this.limit = limit;
    this.maxKeys = maxKeys;
  }

  /** Seconds until there is room for `count`, or 0 when there is now. Takes nothing. */
  wait(key: string, count: number, now = Date.now()): number {
    const missing = count - this.left(key, now);
    return missing <= 0 ? 0 : Math.ceil(missing / (this.limit.perMinute / 60));
  }

  take(key: string, count: number, now = Date.now()): void {
    const left = Math.max(0, this.left(key, now) - count);
    this.used.delete(key);
    this.used.set(key, { left, at: now });
    // Whoever has been away long enough has a full allowance again, which needs no remembering.
    const full = (this.limit.burst / this.limit.perMinute) * 60_000;
    for (const [oldest, { at }] of this.used) {
      if (now - at < full && this.used.size <= this.maxKeys) break;
      this.used.delete(oldest);
    }
  }

  get size(): number {
    return this.used.size;
  }

  private left(key: string, now: number): number {
    const entry = this.used.get(key);
    if (!entry) return this.limit.burst;
    return Math.min(this.limit.burst, entry.left + (Math.max(0, now - entry.at) / 60_000) * this.limit.perMinute);
  }
}

/**
 * How many events the collector takes from one address and for one app. Write keys are public,
 * so anyone can send events: this keeps them from sending a flood. Every way in must share one of these.
 */
export class IngestLimits {
  private readonly addresses = new Allowances(PER_ADDRESS);
  private readonly apps = new Allowances(PER_APP);
  private loggedAt = -Infinity;

  /**
   * Whether to read a request at all: seconds to wait, or 0 to go on. A request counts as one event,
   * so that nonsense and unknown keys use up the allowance too.
   */
  arrive(address: string | undefined): number {
    if (address === undefined) return 0;
    const wait = this.addresses.wait(address, 1);
    if (wait > 0) this.log("one address");
    else this.addresses.take(address, 1);
    return wait;
  }

  /** Whether to store a batch: seconds to wait, or 0 to go on. A refused batch uses up nothing more. */
  store(address: string | undefined, app: string, events: number): number {
    // The request itself already counted as the first.
    const more = events - 1;
    const addressWait = address === undefined ? 0 : this.addresses.wait(address, more);
    const appWait = this.apps.wait(app, events);
    if (addressWait > 0 || appWait > 0) {
      this.log(addressWait > 0 ? `one address, for ${app}` : `all of ${app}`);
      return Math.max(addressWait, appWait);
    }
    if (address !== undefined) this.addresses.take(address, more);
    this.apps.take(app, events);
    return 0;
  }

  /** Once a minute at most, and never the address. */
  private log(who: string): void {
    if (Date.now() - this.loggedAt < LOG_EVERY_MS) return;
    this.loggedAt = Date.now();
    console.warn(`Too many events from ${who}: refusing some`);
  }
}

/**
 * The visitor's address, only ever to count with. A header can say anything, so the proxy's is
 * believed only with the key it shares with Lupa. Undefined without such a key: then a proxy
 * may stand in front unnoticed, and its address would stand for everyone.
 */
export function visitorAddress(req: IncomingMessage, proxyKey: string | undefined): string | undefined {
  if (!proxyKey) return undefined;
  const given = req.headers["x-proxy-key"];
  const visitor = req.headers["x-visitor-address"];
  if (typeof given === "string" && typeof visitor === "string" && visitor && same(given, proxyKey)) return network(visitor);
  // Straight to Cloud Run, which adds the caller's address at the end of whatever the caller sent.
  const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim();
  return network(forwarded || req.socket.remoteAddress || "");
}

/** An IPv6 connection has 2^64 addresses to pick from, so those count as one. */
function network(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1]!;
  if (!isIPv6(address)) return address;
  const [start = "", end] = address.split("%")[0]!.split("::");
  const head = start ? start.split(":") : [];
  const tail = end ? end.split(":") : [];
  // The last part may be written as an IPv4 address, which stands for two.
  const written = head.length + tail.length + (address.includes(".") ? 1 : 0);
  const groups = end === undefined ? head : [...head, ...Array<string>(Math.max(0, 8 - written)).fill("0"), ...tail];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}

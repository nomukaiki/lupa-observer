import { mustAsk } from "./region.ts";
import { Store } from "./store.ts";
import { VERSION } from "./version.ts";
import { encodeBatch } from "./wire.ts";

export type Properties = Record<string, string | number | boolean | null | undefined>;

export interface Options {
  /** Says which app the events belong to. Not a secret. */
  writeKey: string;
  /** Where Lupa runs, e.g. "https://lupa.observer", or a path on your own site that forwards there. */
  endpoint: string;
  appVersion?: string;
  /** Send a page view on load and whenever the path changes. Default true. */
  autoPageViews?: boolean;
  /**
   * "local" keeps a random id in localStorage, so a returning visitor counts
   * once. "memory" keeps nothing on the device: every page load is a new visitor.
   * "region" is "memory" in Europe outside the UK, where consent comes first, and
   * "local" elsewhere: see shouldAsk. The visitor's own answer, given with remember() or forget(), comes first.
   */
  persistence?: "local" | "memory" | "region";
  /** Store and send nothing until optIn() is called. Default false. */
  requireConsent?: boolean;
  /** Record where on the page people click, for the heatmaps. Never what is there or who clicked. Default false. */
  clicks?: boolean;
}

/** A click, as parts of the page's width and height. It names no visitor and no session. */
export interface Tap {
  id: string;
  type: "tap";
  timestamp: string;
  page: string;
  x: number;
  y: number;
  window?: Size;
}

/** Of the window, in CSS pixels. */
export interface Size {
  width: number;
  height: number;
}

export interface Event {
  id: string;
  type: "track" | "page" | "identify";
  name: string;
  timestamp: string;
  anonymous_id: string;
  user_id?: string;
  session_id: string;
  page: string;
  referrer?: string;
  utm?: { source?: string; medium?: string; campaign?: string };
  window?: Size;
  /** "kept" when the next page load has the same anonymous_id, "page" when not. */
  identity?: "kept" | "page";
  properties?: Properties;
}

const FLUSH_MS = 3_000;
const BATCH = 20;
const MAX_QUEUE = 500;
const MAX_RETRY_MS = 60_000;
const SESSION_MS = 30 * 60_000;
/** A kept id is replaced after 13 months, however often someone comes back. */
const MAX_ID_MS = 395 * 24 * 3600_000;
/** Browsers refuse a keepalive request with a body over 64 KiB. */
const MAX_KEEPALIVE = 60_000;

export class Lupa {
  private readonly options: Options;
  private readonly url: string;
  /** What visitors may refuse: ids and unsent events. */
  private store: Store;
  /** The visitor's own yes or no, which has to be remembered either way. */
  private readonly choice = new Store(true);
  private queue: (Event | Tap)[] = [];
  private sending = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private path: string | null = null;

  constructor(options: Options) {
    if (!options.writeKey) throw new Error("Lupa needs a writeKey");
    if (!options.endpoint) throw new Error("Lupa needs an endpoint");
    this.options = options;
    this.url = `${options.endpoint.replace(/\/+$/, "")}/lupa.v1.CollectorService/Collect`;
    this.store = new Store(this.remembered ?? !(options.persistence === "memory" || (options.persistence === "region" && mustAsk())));
    if (this.enabled) this.restoreQueue();
    this.listen();
    if (options.autoPageViews !== false) this.watchPages();
    if (options.clicks) this.watchClicks();
  }

  track(name: string, properties?: Properties): void {
    this.add("track", name, { properties });
  }

  /** Counts a page view. Only needed with autoPageViews off, or to name a page yourself. */
  page(path: string = location.pathname, properties?: Properties): void {
    const first = this.path === null;
    this.path = path;
    this.add("page", "page_view", { page: path, ...(first ? { referrer: referrer() } : {}), utm: utm(), window: windowSize(), properties });
  }

  /**
   * Ties this device to a signed-in person, so web and app use count as one.
   * Give an internal id, never an email address or a name.
   */
  identify(userId: string): void {
    if (!userId || !this.enabled) return;
    this.store.set("user", userId);
    this.add("identify", "identify");
  }

  /** What the visitor answered: undefined until remember() or forget() was called. */
  get remembered(): boolean | undefined {
    const answer = this.choice.get("remember");
    return answer === null ? undefined : answer === "yes";
  }

  /** With "region": whether this visitor still has to be asked, and answered with remember() or forget(). */
  get shouldAsk(): boolean {
    return this.options.persistence === "region" && this.enabled && this.remembered === undefined && mustAsk();
  }

  /** The visitor agrees to be recognised: keeps the random id in this browser from now on. */
  remember(): void {
    this.choice.set("remember", "yes");
    const before = this.store;
    this.store = new Store(true);
    // This visit goes on as the same visitor, unless the browser already knows them.
    if (!this.enabled || this.store.get("id")) return;
    for (const key of ["id", "user", "session"]) {
      const value = before.get(key);
      if (value) this.store.set(key, value);
    }
  }

  /** The visitor does not want to be recognised: deletes the id, and counts page loads only. */
  forget(): void {
    this.choice.set("remember", "no");
    this.reset();
    this.store.remove("queue");
    this.store = new Store(false);
  }

  /** Forgets the person and starts as a new visitor. Call it on sign-out. */
  reset(): void {
    for (const key of ["id", "since", "user", "session"]) this.store.remove(key);
  }

  /** Stops collecting, and deletes what is stored on this device. */
  optOut(): void {
    this.reset();
    this.queue = [];
    this.store.remove("queue");
    clearTimeout(this.timer);
    this.timer = undefined;
    this.choice.set("consent", "no");
  }

  optIn(): void {
    if (this.enabled) return;
    this.choice.set("consent", "yes");
    if (this.options.autoPageViews !== false) {
      this.path = null;
      this.page();
    }
  }

  /** Sends what is waiting now rather than within a few seconds. */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.sending || this.queue.length === 0) return;
    this.sending = true;
    const batch = this.queue.slice(0, BATCH);
    const done = await this.post(batch);
    this.sending = false;
    if (done) {
      this.dequeue(batch);
      this.failures = 0;
    } else {
      this.failures++;
    }
    if (this.queue.length === 0) return;
    if (this.failures > 0) this.schedule(retryDelay(this.failures));
    else if (this.queue.length >= BATCH) await this.flush();
    else this.schedule(FLUSH_MS);
  }

  private get enabled(): boolean {
    const choice = this.choice.get("consent");
    return choice === "yes" || (choice !== "no" && !this.options.requireConsent);
  }

  private add(type: Event["type"], name: string, extra: Partial<Event> = {}): void {
    if (!name || !this.enabled) return;
    this.enqueue({
      id: uuid(),
      type,
      name,
      timestamp: new Date().toISOString(),
      anonymous_id: this.anonymousId(),
      user_id: this.store.get("user") ?? undefined,
      session_id: this.sessionId(),
      page: this.path ?? location.pathname,
      identity: this.store.keeps("id") ? "kept" : "page",
      ...extra,
    });
  }

  private enqueue(event: Event | Tap): void {
    this.queue.push(event);
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
    // While sends are failing, the retry already scheduled sets the pace.
    if (this.queue.length >= BATCH && this.failures === 0) void this.flush();
    else this.schedule(FLUSH_MS);
  }

  private schedule(ms: number): void {
    if (this.sending) return; // flush() schedules what is left when it ends.
    this.timer ??= setTimeout(() => void this.flush(), ms);
  }

  /** True when the events are dealt with: stored, or refused in a way that sending again cannot change. */
  private async post(events: (Event | Tap)[]): Promise<boolean> {
    try {
      const body = encodeBatch(this.options.writeKey, this.options.appVersion, VERSION, events);
      // Without a Content-Type, which spares a CORS preflight per batch: Lupa takes that as protobuf.
      const { ok, status } = await fetch(this.url, { method: "POST", body, credentials: "omit", keepalive: body.length < MAX_KEEPALIVE });
      // 404 and 405 come from a Lupa that is older than this script, for as long as a deploy or a rollback takes.
      return ok || (status < 500 && ![404, 405, 408, 429].includes(status));
    } catch {
      return false;
    }
  }

  private dequeue(events: (Event | Tap)[]): void {
    const sent = new Set(events.map((e) => e.id));
    this.queue = this.queue.filter((e) => !sent.has(e.id));
  }

  private listen(): void {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "hidden") return;
      // This may be the last chance to send, so do not wait for a send in progress.
      for (let i = 0; i < this.queue.length; i += BATCH) {
        const batch = this.queue.slice(i, i + BATCH);
        void this.post(batch).then((done) => done && this.dequeue(batch));
      }
    });
    addEventListener("pagehide", () => {
      // The page cannot learn whether that arrived. Keep the events for the next
      // page to send again: the server recognises an event it already has.
      if (this.queue.length > 0 && this.enabled) this.store.set("queue", JSON.stringify(this.queue.slice(-100)));
    });
    addEventListener("online", () => void this.flush());
  }

  private restoreQueue(): void {
    const saved = this.store.get("queue");
    if (!saved) return;
    this.store.remove("queue");
    try {
      this.queue = JSON.parse(saved);
      this.schedule(FLUSH_MS);
    } catch {
      // Not ours, or damaged.
    }
  }

  private watchPages(): void {
    const changed = () => {
      if (location.pathname !== this.path) this.page();
    };
    for (const method of ["pushState", "replaceState"] as const) {
      const original = history[method];
      history[method] = function (this: History, ...args: Parameters<History["pushState"]>) {
        original.apply(this, args);
        changed();
      };
    }
    addEventListener("popstate", changed);
    // Back to a page the browser had kept whole: a view, without a load.
    addEventListener("pageshow", (event) => event.persisted && this.page());
    if ((document as Document & { prerendering?: boolean }).prerendering) {
      document.addEventListener("prerenderingchange", changed, { once: true });
    } else {
      changed();
    }
  }

  private watchClicks(): void {
    // Capturing, so that a page which stops the event, or moves on because of it, does not hide it.
    addEventListener("click", (event) => {
      // Before the page has a name there is nothing to say: a site that names its
      // pages itself may have something private in the address. Clicks made with
      // the keyboard or by a script have no place.
      if (!this.enabled || this.path === null || !event.isTrusted || event.detail === 0) return;
      const { scrollWidth, scrollHeight } = document.documentElement;
      const y = staysInView(event.target) ? event.clientY : event.pageY;
      this.enqueue({
        id: uuid(),
        type: "tap",
        timestamp: new Date().toISOString(),
        page: this.path,
        x: part(event.pageX, scrollWidth),
        y: part(y, scrollHeight),
        window: windowSize(),
      });
    }, true);
  }

  private anonymousId(): string {
    const now = Date.now();
    const since = Number(this.store.get("since"));
    let id = this.store.get("id");
    if (!id || (since && now - since > MAX_ID_MS)) {
      id = uuid();
      this.store.set("id", id);
      this.store.set("since", String(now));
    } else if (!since) {
      this.store.set("since", String(now)); // From a version that did not note it.
    }
    return id;
  }

  /** Shared by the site's tabs; a new one starts after half an hour without events. */
  private sessionId(): string {
    const now = Date.now();
    const [saved, last] = (this.store.get("session") ?? "").split("|");
    const id = saved && now - Number(last) < SESSION_MS ? saved : uuid();
    this.store.set("session", `${id}|${now}`);
    return id;
  }
}

function retryDelay(failures: number): number {
  return Math.min(MAX_RETRY_MS, FLUSH_MS * 2 ** failures) * (0.5 + Math.random() / 2);
}

/** The other site's host only: the full address can say too much about the visitor. */
function referrer(): string | undefined {
  try {
    const { host } = new URL(document.referrer);
    return host === location.host ? undefined : host;
  } catch {
    return undefined;
  }
}

function part(position: number, whole: number): number {
  return Math.round(Math.min(1, Math.max(0, position / whole)) * 10_000) / 10_000;
}

/** Not innerWidth, which changes as someone zooms in with two fingers. */
function windowSize(): Size {
  const { clientWidth, clientHeight } = document.documentElement;
  return { width: clientWidth, height: clientHeight };
}

/** Whether it is in a bar that stays put while the page scrolls: a picture of the page has that at the top. */
function staysInView(target: EventTarget | null): boolean {
  for (let node = target instanceof Element ? target : null; node; node = node.parentElement) {
    const { position, top } = getComputedStyle(node);
    if (position === "fixed" || (position === "sticky" && node.getBoundingClientRect().top <= parseFloat(top))) return true;
  }
  return false;
}

function utm(): Event["utm"] {
  const q = new URLSearchParams(location.search);
  const read = (name: string) => q.get(`utm_${name}`) ?? undefined;
  const found = { source: read("source"), medium: read("medium"), campaign: read("campaign") };
  return found.source || found.medium || found.campaign ? found : undefined;
}

function uuid(): string {
  // randomUUID is missing on plain http pages.
  if (crypto.randomUUID) return crypto.randomUUID();
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}

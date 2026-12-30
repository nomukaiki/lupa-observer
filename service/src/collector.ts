import type { IncomingMessage, ServerResponse } from "node:http";
import { fromBinary } from "@bufbuild/protobuf";
import type { Timestamp } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError, cors, createConnectRouter, createContextKey, createContextValues } from "@connectrpc/connect";
import { compressionGzip, rejectInvalidNodeRequest, universalRequestFromNodeRequest, universalResponseToNodeResponse } from "@connectrpc/connect-node";
import type { Apps } from "./apps.ts";
import type { Store } from "./clickhouse.ts";
import type { AppConfig, Config } from "./config.ts";
import { type CollectRequest, CollectRequestSchema, CollectorService, EventType, VisitorIdentity } from "./gen/lupa/v1/collector_pb.js";
import { HttpError, readBody, readBytes, send } from "./http.ts";
import { MAX_BODY_BYTES, MAX_EVENTS, toRows } from "./ingest.ts";
import { IngestLimits, visitorAddress } from "./limits.ts";
import { isBot } from "./useragent.ts";

type Json = Record<string, unknown>;
type Answer = { accepted: number; rejected: number };
type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

/** Where the SDKs send: the address that gRPC gives the method in proto/lupa/v1/collector.proto. */
export const COLLECT_PATH = `/${CollectorService.typeName}/${CollectorService.method.collect.name}`;

const PROTO = "application/proto";
const CODES: Record<number, Code> = {
  400: Code.InvalidArgument,
  401: Code.Unauthenticated,
  403: Code.PermissionDenied,
  429: Code.ResourceExhausted,
  503: Code.Unavailable,
};
const TYPES: Partial<Record<EventType, string>> = {
  [EventType.TRACK]: "track",
  [EventType.PAGE]: "page",
  [EventType.SCREEN]: "screen",
  [EventType.IDENTIFY]: "identify",
};

const IDENTITIES: Partial<Record<VisitorIdentity, string>> = {
  [VisitorIdentity.KEPT]: "kept",
  [VisitorIdentity.PAGE]: "page",
};

/** Whose allowance a request counts against. Undefined: only the app's. */
const ADDRESS = createContextKey<string | undefined>(undefined);

/**
 * The public way in for events. `collect` speaks the contract, over Connect or
 * gRPC-Web. `collectJson` is the older JSON, which copies of apps already on
 * people's devices keep sending. Both store the same rows.
 */
export function createCollector(config: Config, store: Store, apps: Apps): { collect: Handler; collectJson: Handler } {
  const limits = new IngestLimits();

  /** Before the body is read, so that a flood costs as little as possible. */
  function arrive(req: IncomingMessage): string | undefined {
    const address = visitorAddress(req, config.proxyKey);
    notTooMany(limits.arrive(address));
    return address;
  }

  async function appOf(key: unknown): Promise<AppConfig | undefined> {
    if (typeof key !== "string") return undefined;
    try {
      return await apps.find((app) => app.writeKey === key);
    } catch (error) {
      // After a 401 the SDKs throw the events away, and this may be the key of a new app.
      console.error("Looking up a write key failed:", error);
      throw new HttpError(503, "Not stored, send again");
    }
  }

  async function add(body: Json, address: string | undefined, header: (name: string) => string): Promise<Answer> {
    const app = await appOf(body?.write_key);
    if (!app) throw new HttpError(401, "Unknown write_key");
    const origin = header("origin");
    if (origin && app.origins.length > 0 && !app.origins.includes(origin)) {
      throw new HttpError(403, "This origin may not use this write_key");
    }
    if (!Array.isArray(body.events) || body.events.length === 0 || body.events.length > MAX_EVENTS) {
      throw new HttpError(400, `events must be a list of 1 to ${MAX_EVENTS}`);
    }
    notTooMany(limits.store(address, app.id, body.events.length));

    const userAgent = header("user-agent");
    // Only for the web: an app's user agent starts with its own name, which may say anything.
    const { platform } = (body.context ?? {}) as { platform?: unknown };
    if (platform === "web" && isBot(userAgent)) return { accepted: 0, rejected: body.events.length };
    const { rows, taps, rejected } = toRows(body, {
      workspace: config.workspace,
      app,
      receivedAt: new Date(),
      userAgent,
      country: country(header(config.countryHeader)),
    });
    try {
      await Promise.all([store.insert("events", rows), store.insert("taps", taps)]);
    } catch (error) {
      console.error("Storing events failed:", error);
      throw new HttpError(503, "Not stored, send again");
    }
    return { accepted: rows.length + taps.length, rejected };
  }

  const router = createConnectRouter({ readMaxBytes: MAX_BODY_BYTES, acceptCompression: [compressionGzip] });
  router.service(CollectorService, {
    async collect(request, { requestHeader, values }) {
      try {
        return await add(toBody(request), values.get(ADDRESS), (name) => requestHeader.get(name) ?? "");
      } catch (error) {
        if (error instanceof HttpError) {
          const headers = error.retryAfter ? { "Retry-After": String(error.retryAfter) } : undefined;
          throw new ConnectError(error.message, CODES[error.status] ?? Code.Unknown, headers);
        }
        console.error("Collecting events failed:", error);
        throw error;
      }
    },
  });
  const rpc = router.handlers[0]!;

  return {
    async collect(req, res) {
      if (preflight(req, res, cors.allowedHeaders)) return;
      const address = arrive(req);
      if (rejectInvalidNodeRequest(req)) throw new HttpError(400, "The Host header is not valid");
      res.setHeader("Access-Control-Expose-Headers", cors.exposedHeaders.join(", "));
      // The web SDK leaves the type out, because naming it would cost a CORS preflight before each batch.
      const type = (req.headers["content-type"] ??= PROTO);
      const request = universalRequestFromNodeRequest(req, res, undefined, createContextValues().set(ADDRESS, address));
      // Two answers of our own. Connect would call these a bad moment (429 and 500), and an SDK
      // would send the same batch again for ever.
      const body = await readBytes(req, MAX_BODY_BYTES);
      if (type === PROTO && !req.headers["content-encoding"]) {
        try {
          fromBinary(CollectRequestSchema, body);
        } catch {
          throw new HttpError(400, "The body is not a lupa.v1.CollectRequest");
        }
      }
      await universalResponseToNodeResponse(await rpc({ ...request, body: once(body) }), res);
    },

    async collectJson(req, res) {
      if (preflight(req, res, ["Content-Type"])) return;
      const address = arrive(req);
      let body: Json;
      try {
        body = JSON.parse(await readBody(req, MAX_BODY_BYTES));
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(400, "The body is not JSON");
      }
      send(res, 202, await add(body, address, (name) => [req.headers[name]].flat()[0] ?? ""));
    },
  };
}

/** The SDKs keep the events after a 429 and send them again later. */
function notTooMany(wait: number): void {
  if (wait > 0) throw new HttpError(429, "Too many events, send again later", wait);
}

/** Any site may call the collector; which origins count is checked per app. True when that was all there is to answer. */
function preflight(req: IncomingMessage, res: ServerResponse, allowedHeaders: readonly string[]): boolean {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Methods": "POST",
      "Access-Control-Allow-Headers": allowedHeaders.join(", "),
      "Access-Control-Max-Age": "86400",
    });
    res.end();
    return true;
  }
  if (req.method !== "POST") throw new HttpError(405, "Use POST");
  return false;
}

async function* once(body: Uint8Array): AsyncGenerator<Uint8Array> {
  yield body;
}

/** The same batch as the older JSON says it, so that one set of rules checks both. */
function toBody(request: CollectRequest): Json {
  const { context } = request;
  return {
    write_key: request.writeKey,
    sent_at: iso(request.sentAt),
    context: context && {
      platform: context.platform,
      app_version: context.appVersion,
      os: context.os,
      os_version: context.osVersion,
      device: context.device,
      locale: context.locale,
      sdk_name: context.sdkName,
      sdk_version: context.sdkVersion,
    },
    events: [
      ...request.events.map((event) => ({
        id: event.id,
        type: TYPES[event.type],
        name: event.name,
        timestamp: iso(event.timestamp),
        anonymous_id: event.anonymousId,
        user_id: event.userId,
        session_id: event.sessionId,
        page: event.page,
        referrer: event.referrer,
        utm: event.utm,
        window: event.window,
        identity: IDENTITIES[event.identity],
        properties: event.properties,
      })),
      ...request.taps.map((tap) => ({ id: tap.id, type: "tap", timestamp: iso(tap.timestamp), page: tap.page, x: tap.x, y: tap.y, window: tap.window })),
    ],
  };
}

/** Undefined for a time that is missing or that no Date can hold. */
function iso(time: Timestamp | undefined): string | undefined {
  const date = new Date(time ? Number(time.seconds) * 1000 + time.nanos / 1e6 : NaN);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** Two letters or nothing: Cloudflare says XX for unknown and T1 for Tor. */
function country(header: string): string {
  return /^[A-Z]{2}$/.test(header) && header !== "XX" ? header : "";
}

import type { AppConfig } from "./config.ts";
import { layoutOf } from "./layouts.ts";
import { parseUserAgent } from "./useragent.ts";

export const MAX_BODY_BYTES = 512 * 1024;
export const MAX_EVENTS = 100;

const MAX_PROPERTIES = 50;
const MAX_AGE_MS = 30 * 24 * 3600_000;
/** A device clock closer than this to ours is taken as right. */
const CLOCK_TOLERANCE_MS = 5 * 60_000;
const EVENT_TYPES = new Set(["track", "page", "screen", "identify"]);

/** One row of the `events` table. */
export interface EventRow {
  workspace_id: string;
  app_id: string;
  source: string;
  platform: string;
  event_id: string;
  event_type: string;
  event_name: string;
  event_time: string;
  received_at: string;
  anonymous_id: string;
  user_id: string;
  session_id: string;
  page: string;
  referrer: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  country: string;
  app_version: string;
  os: string;
  os_version: string;
  browser: string;
  device: string;
  locale: string;
  sdk_name: string;
  sdk_version: string;
  window_width: number;
  window_height: number;
  identity: string;
  properties: Record<string, string>;
}

/** One row of the `taps` table: where, but not who, and only roughly when. */
export interface TapRow {
  workspace_id: string;
  app_id: string;
  platform: string;
  layout: string;
  page: string;
  hour: string;
  x: number;
  y: number;
  window_width: number;
  window_height: number;
  event_id: string;
}

export interface RequestInfo {
  workspace: string;
  app: AppConfig;
  receivedAt: Date;
  userAgent: string;
  country: string;
}

type Json = Record<string, unknown>;

/**
 * Turns a request body into rows. A malformed event is left out and counted,
 * so that one bad event never costs the rest of its batch.
 */
export function toRows(body: Json, info: RequestInfo): { rows: EventRow[]; taps: TapRow[]; rejected: number } {
  const events = Array.isArray(body.events) ? body.events : [];
  const context = object(body.context);
  const offset = clockOffset(body.sent_at, info.receivedAt);
  const rows: EventRow[] = [];
  const taps: TapRow[] = [];
  for (const item of events) {
    const event = object(item);
    if (event.type === "tap") {
      const tap = toTap(event, context, offset, info);
      if (tap) taps.push(tap);
    } else {
      const row = toRow(event, context, offset, info);
      if (row) rows.push(row);
    }
  }
  return { rows, taps, rejected: events.length - rows.length - taps.length };
}

function toTap(event: Json, context: Json, offset: number, info: RequestInfo): TapRow | null {
  const id = text(event.id, 64);
  const page = text(event.page, 512);
  const { x, y } = event;
  const time = eventTime(event.timestamp, offset, info.receivedAt);
  if (!id || !page || !isPart(x) || !isPart(y) || !time) return null;
  const platform = text(context.platform, 32) || "unknown";
  const device = platform === "web" ? parseUserAgent(info.userAgent).device : text(context.device, 64);
  const window = windowSize(event.window);
  time.setUTCMinutes(0, 0, 0);
  return {
    workspace_id: info.workspace,
    app_id: info.app.id,
    platform,
    layout: layoutOf(platform, device, window.window_width),
    page,
    hour: time.toISOString().slice(0, 19).replace("T", " "),
    x,
    y,
    ...window,
    event_id: id,
  };
}

function isPart(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

/** Zeros when it is missing or makes no sense: older SDKs do not send it, and the event still counts. */
function windowSize(value: unknown): { window_width: number; window_height: number } {
  const { width, height } = object(value);
  const isSize = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0 && (n as number) <= 0xffff;
  return isSize(width) && isSize(height) ? { window_width: width, window_height: height } : { window_width: 0, window_height: 0 };
}

/** When it happened by our clock, or null when that is unknown or too long ago. */
function eventTime(timestamp: unknown, offset: number, receivedAt: Date): Date | null {
  const sent = typeof timestamp === "string" ? Date.parse(timestamp) : NaN;
  const received = receivedAt.getTime();
  const time = Math.min(sent + offset, received);
  return Number.isNaN(time) || received - time > MAX_AGE_MS ? null : new Date(time);
}

function toRow(event: Json, context: Json, offset: number, info: RequestInfo): EventRow | null {
  const id = text(event.id, 64);
  const type = text(event.type, 16);
  const name = text(event.name, 128);
  const anonymousId = text(event.anonymous_id, 64);
  const userId = text(event.user_id, 128);
  const time = eventTime(event.timestamp, offset, info.receivedAt);
  if (!id || !EVENT_TYPES.has(type) || !name || (!anonymousId && !userId) || !time) return null;

  const web = context.platform === "web" ? parseUserAgent(info.userAgent) : null;
  const utm = object(event.utm);
  return {
    workspace_id: info.workspace,
    app_id: info.app.id,
    source: "lupa_sdk",
    platform: text(context.platform, 32) || "unknown",
    event_id: id,
    event_type: type,
    event_name: name,
    event_time: clickhouseTime(time),
    received_at: clickhouseTime(info.receivedAt),
    anonymous_id: anonymousId,
    user_id: userId,
    session_id: text(event.session_id, 64),
    page: text(event.page, 512),
    referrer: text(event.referrer, 255),
    utm_source: text(utm.source, 128),
    utm_medium: text(utm.medium, 128),
    utm_campaign: text(utm.campaign, 128),
    country: info.country,
    app_version: text(context.app_version, 32),
    os: web?.os ?? text(context.os, 32),
    os_version: text(context.os_version, 32),
    browser: web?.browser ?? "",
    device: web?.device ?? text(context.device, 64),
    locale: text(context.locale, 35),
    sdk_name: text(context.sdk_name, 32),
    sdk_version: text(context.sdk_version, 32),
    ...windowSize(event.window),
    identity: event.identity === "kept" || event.identity === "page" ? event.identity : "",
    properties: properties(event.properties),
  };
}

/**
 * How far the device clock is from ours, or 0 when it is close enough. Rounded
 * to a minute so that a batch sent twice gets the same times twice: event_time
 * is part of what makes the copies collapse into one row.
 */
function clockOffset(sentAt: unknown, receivedAt: Date): number {
  const sent = typeof sentAt === "string" ? Date.parse(sentAt) : NaN;
  if (Number.isNaN(sent)) return 0;
  const offset = receivedAt.getTime() - sent;
  return Math.abs(offset) <= CLOCK_TOLERANCE_MS ? 0 : Math.round(offset / 60_000) * 60_000;
}

function properties(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, v] of Object.entries(object(value)).slice(0, MAX_PROPERTIES)) {
    if (v === null || v === undefined) continue;
    out[key.slice(0, 64)] = (typeof v === "string" ? v : JSON.stringify(v)).slice(0, 1024);
  }
  return out;
}

function object(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function clickhouseTime(date: Date): string {
  return date.toISOString().replace("T", " ").replace("Z", "");
}

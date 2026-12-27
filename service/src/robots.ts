// robots.txt as crawlers read it: RFC 9309, with Google's notes on it.
// https://developers.google.com/crawling/docs/robots-txt/robots-txt-spec

interface Rule {
  allow: boolean;
  path: string;
}

export interface Robots {
  /** Lowercase crawler name, or "*", to its rules. */
  groups: Map<string, Rule[]>;
  sitemaps: string[];
  /** Lines that no crawler understands, as written. */
  unknown: string[];
}

/** Lines that are no rules for crawling but that somebody reads. */
const OTHER_FIELDS = new Set(["crawl-delay", "host", "clean-param", "content-signal", "content-usage", "request-rate", "visit-time", "noindex"]);

export const NO_ROBOTS: Robots = { groups: new Map(), sitemaps: [], unknown: [] };

export function parseRobots(text: string): Robots {
  const robots: Robots = { groups: new Map(), sitemaps: [], unknown: [] };
  let current: Rule[][] = [];
  let naming = false;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    const field = line.slice(0, Math.max(colon, 0)).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === "user-agent") {
      // Names on consecutive lines share the rules that follow.
      if (!naming) current = [];
      naming = true;
      const name = value === "*" ? "*" : (/^[\w-]+/.exec(value)?.[0] ?? "").toLowerCase();
      if (!name) continue;
      const rules = robots.groups.get(name) ?? [];
      robots.groups.set(name, rules);
      current.push(rules);
    } else if (field === "allow" || field === "disallow") {
      naming = false;
      // An empty path is no rule: "Disallow:" allows everything.
      if (value) for (const rules of current) rules.push({ allow: field === "allow", path: value });
    } else if (field === "sitemap") {
      robots.sitemaps.push(value);
    } else if (!OTHER_FIELDS.has(field)) {
      robots.unknown.push(raw.trim());
    }
  }
  return robots;
}

/** Whether a crawler may fetch a path. `names`: its own name, then those whose rules it follows when it has none. */
export function isAllowed(robots: Robots, names: readonly string[], path: string): boolean {
  const name = [...names.map((n) => n.toLowerCase()), "*"].find((n) => robots.groups.has(n));
  if (!name || path === "/robots.txt") return true;
  const target = normalize(path);
  let best: Rule | undefined;
  for (const rule of robots.groups.get(name)!) {
    if (!matches(normalize(rule.path), target)) continue;
    // The longest path wins, and allowing wins a tie.
    if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
  }
  return best?.allow ?? true;
}

/** One spelling for characters that may be written plainly or percent-encoded. */
function normalize(path: string): string {
  return path
    .replace(/[^\x21-\x7e]+/g, (s) => encodeURIComponent(s.toWellFormed()))
    .replace(/%([0-9a-f]{2})/gi, (code, hex: string) => {
      const char = String.fromCharCode(parseInt(hex, 16));
      return /[\w.~-]/.test(char) ? char : code.toUpperCase();
    });
}

/** `*` stands for any text and a final `$` for the end. Written without a regular expression, which a hostile file could make very slow. */
function matches(pattern: string, path: string): boolean {
  const toEnd = pattern.endsWith("$");
  const parts = (toEnd ? pattern.slice(0, -1) : pattern).split("*");
  const first = parts.shift()!;
  if (!path.startsWith(first)) return false;
  let at = first.length;
  const last = toEnd ? parts.pop() : undefined;
  for (const part of parts) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  if (!toEnd) return true;
  return last === undefined ? at === path.length : path.length - last.length >= at && path.endsWith(last);
}

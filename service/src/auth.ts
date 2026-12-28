import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const COOKIE = "lupa_session";
const SESSION_SECONDS = 30 * 24 * 3600;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 60_000;

/** Signed, expiring cookies that say who is signed in. Nothing is kept on the server. */
export class Sessions {
  private readonly key: string;
  private readonly mayEnter: (who: string) => boolean;

  /**
   * `signedWith` is mixed into the key, so changing it signs everyone out.
   * `mayEnter` is asked on every request, so someone taken off the list is out at once.
   */
  constructor(sessionKey: string, signedWith: string, mayEnter: (who: string) => boolean = () => true) {
    this.key = createHmac("sha256", sessionKey).update(signedWith).digest("hex");
    this.mayEnter = mayEnter;
  }

  start(who: string, secure: boolean, now = Date.now()): string {
    const value = `${Buffer.from(who).toString("base64url")}.${Math.floor(now / 1000) + SESSION_SECONDS}`;
    return setCookie(COOKIE, `${value}.${this.sign(value)}`, { path: "/", maxAge: SESSION_SECONDS, secure });
  }

  isSignedIn(cookieHeader: string | undefined, now = Date.now()): boolean {
    const [who = "", expires = "", signature = ""] = readCookie(cookieHeader, COOKIE)?.split(".") ?? [];
    return same(signature, this.sign(`${who}.${expires}`))
      && Number(expires) * 1000 > now
      && this.mayEnter(Buffer.from(who, "base64url").toString());
  }

  private sign(value: string): string {
    return createHmac("sha256", this.key).update(value).digest("hex");
  }
}

/**
 * What an app's project needs to send Lupa pictures of its screens. The write key will not do:
 * it is in every page and app, so anyone could replace the pictures. Made from the session key,
 * so there is nothing more to set up or store, and a new session key replaces it.
 */
export function pictureKey(sessionKey: string, app: { id: string; writeKey: string }): string {
  return `lp_${createHmac("sha256", sessionKey).update(`pictures ${app.id} ${app.writeKey}`).digest("hex").slice(0, 48)}`;
}

/** One shared password, with a limit on wrong guesses. */
export class PasswordCheck {
  private readonly password: string;
  private failures: number[] = [];

  constructor(password: string) {
    this.password = password;
  }

  try(password: string, now = Date.now()): "ok" | "wrong" | "too_many" {
    this.failures = this.failures.filter((t) => now - t < FAILURE_WINDOW_MS);
    if (this.failures.length >= MAX_FAILURES) return "too_many";
    if (same(password, this.password)) return "ok";
    this.failures.push(now);
    return "wrong";
  }
}

export function setCookie(name: string, value: string, { path, maxAge, secure }: { path: string; maxAge: number; secure: boolean }): string {
  return `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  return header
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

/** Compares without giving away, through timing, how much matched. */
export function same(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

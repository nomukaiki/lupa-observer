import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const COOKIE = "lupa_session";
const SESSION_SECONDS = 30 * 24 * 3600;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 60_000;

/** One shared password for the dashboard, exchanged for a signed, expiring cookie. */
export class Auth {
  private readonly password: string;
  private readonly key: string;
  private failures: number[] = [];

  constructor(password: string, sessionKey: string) {
    this.password = password;
    // A new password signs everyone out.
    this.key = createHmac("sha256", sessionKey).update(password).digest("hex");
  }

  /** The session cookie, or why there is none. */
  login(password: string, secure: boolean, now = Date.now()): { cookie: string } | { error: "wrong" | "too_many" } {
    this.failures = this.failures.filter((t) => now - t < FAILURE_WINDOW_MS);
    if (this.failures.length >= MAX_FAILURES) return { error: "too_many" };
    if (!same(password, this.password)) {
      this.failures.push(now);
      return { error: "wrong" };
    }
    const expires = String(Math.floor(now / 1000) + SESSION_SECONDS);
    const flags = `Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_SECONDS}${secure ? "; Secure" : ""}`;
    return { cookie: `${COOKIE}=${expires}.${this.sign(expires)}; ${flags}` };
  }

  isSignedIn(cookieHeader: string | undefined, now = Date.now()): boolean {
    const value = cookieHeader
      ?.split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${COOKIE}=`))
      ?.slice(COOKIE.length + 1);
    const [expires = "", signature = ""] = value?.split(".") ?? [];
    return same(signature, this.sign(expires)) && Number(expires) * 1000 > now;
  }

  private sign(value: string): string {
    return createHmac("sha256", this.key).update(value).digest("hex");
  }
}

function same(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

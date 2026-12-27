import { randomBytes } from "node:crypto";
import { readCookie, same, setCookie } from "./auth.ts";
import type { GoogleConfig } from "./config.ts";

// OpenID Connect, server flow: https://developers.google.com/identity/openid-connect/openid-connect
export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

export const CALLBACK_PATH = "/login/google/callback";
const COOKIE = "lupa_google";
const COOKIE_PATH = "/login/google";
const ATTEMPT_SECONDS = 600;
const CLOCK_SKEW_SECONDS = 60;

export type Outcome = { email: string } | { error: "cancelled" | "not_allowed" | "failed" };

/** Where to send the browser, and the cookie that ties Google's answer to this same browser. */
export function begin(google: GoogleConfig, redirectUri: string, secure: boolean): { location: string; cookie: string } {
  const state = randomBytes(24).toString("base64url");
  const nonce = randomBytes(24).toString("base64url");
  const query = new URLSearchParams({
    client_id: google.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email",
    state,
    nonce,
    // Always offer the choice, or a refused account would be picked again without asking.
    prompt: "select_account",
  });
  return {
    location: `${google.authUrl}?${query}`,
    cookie: setCookie(COOKIE, `${state}.${nonce}`, { path: COOKIE_PATH, maxAge: ATTEMPT_SECONDS, secure }),
  };
}

export function forget(secure: boolean): string {
  return setCookie(COOKIE, "", { path: COOKIE_PATH, maxAge: 0, secure });
}

/** Turns Google's answer into the email address of someone on the list. */
export async function finish(google: GoogleConfig, answer: URLSearchParams, cookieHeader: string | undefined, redirectUri: string): Promise<Outcome> {
  const [state = "", nonce = ""] = readCookie(cookieHeader, COOKIE)?.split(".") ?? [];
  if (!state || !nonce || !same(answer.get("state") ?? "", state)) return { error: "failed" };
  if (answer.get("error") === "access_denied") return { error: "cancelled" };
  const code = answer.get("code");
  if (!code) return { error: "failed" };

  let claims: Record<string, unknown>;
  try {
    claims = await exchange(google, code, redirectUri);
  } catch (error) {
    console.error("Google sign-in failed:", error);
    return { error: "failed" };
  }
  const valid = ISSUERS.includes(String(claims.iss))
    && claims.aud === google.clientId
    && claims.nonce === nonce
    && Number(claims.exp) + CLOCK_SKEW_SECONDS > Date.now() / 1000;
  if (!valid) {
    console.error("Google sign-in failed: the ID token is not for this sign-in");
    return { error: "failed" };
  }
  const email = ownedEmail(claims);
  return email && google.allowedEmails.includes(email) ? { email } : { error: "not_allowed" };
}

/** The ID token's claims. It comes straight from Google over TLS, so its signature needs no check. */
async function exchange(google: GoogleConfig, code: string, redirectUri: string): Promise<Record<string, unknown>> {
  const response = await fetch(google.tokenUrl, {
    method: "POST",
    body: new URLSearchParams({
      code,
      client_id: google.clientId,
      client_secret: google.clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await response.json()) as { id_token?: string; error?: string; error_description?: string };
  if (!response.ok || !body.id_token) throw new Error(`${response.status} ${body.error ?? ""} ${body.error_description ?? ""}`.trim());
  return JSON.parse(Buffer.from(body.id_token.split(".")[1] ?? "", "base64url").toString());
}

/**
 * Only addresses Google itself vouches for: Gmail and Google Workspace. A Google account can
 * also carry an address from elsewhere, checked once and perhaps someone else's since.
 */
function ownedEmail(claims: Record<string, unknown>): string | undefined {
  if (typeof claims.email !== "string" || claims.email_verified !== true) return undefined;
  const email = claims.email.toLowerCase();
  return email.endsWith("@gmail.com") || (typeof claims.hd === "string" && claims.hd) ? email : undefined;
}

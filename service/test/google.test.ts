import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { parseSignIn } from "../src/config.ts";
import { batch, event, PASSWORD, post, serve, testConfig } from "./helpers.ts";

const CLIENT_ID = "client.apps.googleusercontent.com";
const store = { insert: async () => {}, query: async () => [] };

/** Stands in for Google's token endpoint and answers with these claims. */
async function fakeGoogle(t: TestContext, claims: Record<string, unknown>, status = 200) {
  const seen: { form?: URLSearchParams; nonce: string } = { nonce: "" };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.form = new URLSearchParams(body);
    const payload = {
      iss: "https://accounts.google.com", aud: CLIENT_ID, exp: Date.now() / 1000 + 3600,
      nonce: seen.nonce, email: "ana@gmail.com", email_verified: true, ...claims,
    };
    const token = ["e30", Buffer.from(JSON.stringify(payload)).toString("base64url"), "sig"].join(".");
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(status === 200 ? { id_token: token } : { error: "invalid_grant" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { seen, tokenUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/token` };
}

function config(tokenUrl: string, allowedEmails = ["ana@gmail.com", "bo@company.example"]) {
  return testConfig({
    signIn: { google: { clientId: CLIENT_ID, clientSecret: "shh", allowedEmails, authUrl: "https://google.test/auth", tokenUrl } },
  });
}

const get = (url: string, headers: Record<string, string> = {}) => fetch(url, { headers, redirect: "manual" });
const cookieFrom = (response: Response, name: string) =>
  response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(";")[0];

/** The whole way there and back; `answer` can change what comes back in the address. */
async function signIn(t: TestContext, claims: Record<string, unknown> = {}, { status = 200, answer = {} as Record<string, string> } = {}) {
  const google = await fakeGoogle(t, claims, status);
  const base = await serve(t, store, config(google.tokenUrl));
  const start = await get(`${base}/login/google`);
  const asked = new URL(start.headers.get("location")!).searchParams;
  google.seen.nonce = asked.get("nonce")!;
  const back = new URLSearchParams({ code: "abc", state: asked.get("state")!, ...answer });
  const response = await get(`${base}/login/google/callback?${back}`, { Cookie: cookieFrom(start, "lupa_google")! });
  return { base, asked, google, response, session: cookieFrom(response, "lupa_session") };
}

test("an account on the list gets in", async (t) => {
  const { base, asked, google, response, session } = await signIn(t, { email: "Ana@Gmail.com" });
  const callback = `${base}/login/google/callback`;
  assert.equal(asked.get("redirect_uri"), callback);
  assert.equal(asked.get("scope"), "openid email");
  assert.equal(google.seen.form!.get("redirect_uri"), callback);
  assert.equal(google.seen.form!.get("client_secret"), "shh");
  assert.equal(response.headers.get("location"), "/");
  assert.equal((await get(`${base}/api/apps`, { Cookie: session! })).status, 200);
  assert.equal((await get(base, { Cookie: session! })).status, 200);
});

test("a Google Workspace account on the list gets in", async (t) => {
  assert.ok((await signIn(t, { email: "bo@company.example", hd: "company.example" })).session);
});

test("everyone else stays out", async (t) => {
  t.mock.method(console, "error", () => {});
  const refused: [string, Record<string, unknown>, string][] = [
    ["not on the list", { email: "eve@gmail.com" }, "not_allowed"],
    ["unverified address", { email_verified: false }, "not_allowed"],
    ["an address Google does not vouch for", { email: "bo@company.example" }, "not_allowed"],
    ["no address", { email: undefined }, "not_allowed"],
    ["a token for another app", { aud: "other" }, "failed"],
    ["another issuer", { iss: "https://evil.example" }, "failed"],
    ["an old token", { exp: Date.now() / 1000 - 3600 }, "failed"],
    ["no expiry", { exp: undefined }, "failed"],
    ["another sign-in's token", { nonce: "other" }, "failed"],
  ];
  for (const [why, claims, error] of refused) {
    const { response, session } = await signIn(t, claims);
    assert.equal(response.headers.get("location"), `/login?error=${error}`, why);
    assert.equal(session, undefined, why);
  }
});

test("Google's answer counts only in the browser that asked, and only when it is a yes", async (t) => {
  t.mock.method(console, "error", () => {});
  const location = async (options: Parameters<typeof signIn>[2]) => (await signIn(t, {}, options)).response.headers.get("location");
  assert.equal(await location({ answer: { state: "forged" } }), "/login?error=failed");
  assert.equal(await location({ answer: { error: "access_denied" } }), "/login?error=cancelled");
  assert.equal(await location({ status: 400 }), "/login?error=failed");

  const { base, asked } = await signIn(t);
  const elsewhere = await get(`${base}/login/google/callback?code=abc&state=${asked.get("state")}`);
  assert.equal(elsewhere.headers.get("location"), "/login?error=failed");
  const empty = await get(`${base}/login/google/callback?code=abc&state=`, { Cookie: "lupa_google=." });
  assert.equal(empty.headers.get("location"), "/login?error=failed");
});

test("taking someone off the list signs them out", async (t) => {
  const { session } = await signIn(t);
  const same = await serve(t, store, config("http://unused"));
  const without = await serve(t, store, config("http://unused", ["bo@company.example"]));
  assert.equal((await get(`${same}/api/apps`, { Cookie: session! })).status, 200);
  assert.equal((await get(`${without}/api/apps`, { Cookie: session! })).status, 401);
});

test("behind HTTPS, the address and cookies say so", async (t) => {
  const base = await serve(t, store, config("http://unused"));
  const start = await get(`${base}/login/google`, { "X-Forwarded-Proto": "https" });
  assert.match(new URL(start.headers.get("location")!).searchParams.get("redirect_uri")!, /^https:/);
  assert.match(start.headers.get("set-cookie")!, /; Secure/);
});

test("behind a proxy on another domain, Google sends people back to that domain", async (t) => {
  const google = await fakeGoogle(t, {});
  const base = await serve(t, store, config(google.tokenUrl));
  const proxied = { "X-Forwarded-Proto": "https", "X-Forwarded-Host": "lupa.example" };
  const callback = "https://lupa.example/login/google/callback";
  const start = await get(`${base}/login/google`, proxied);
  const asked = new URL(start.headers.get("location")!).searchParams;
  assert.equal(asked.get("redirect_uri"), callback);
  google.seen.nonce = asked.get("nonce")!;
  const back = new URLSearchParams({ code: "abc", state: asked.get("state")! });
  const response = await get(`${base}/login/google/callback?${back}`, { ...proxied, Cookie: cookieFrom(start, "lupa_google")! });
  assert.equal(google.seen.form!.get("redirect_uri"), callback);
  assert.ok(cookieFrom(response, "lupa_session"));
});

test("Google replaces the password, and events still need no sign-in", async (t) => {
  const base = await serve(t, store, config("http://unused"));
  assert.match(await (await get(`${base}/login`)).text(), /Sign in with Google/);
  const attempt = await fetch(`${base}/login`, { method: "POST", body: new URLSearchParams({ password: PASSWORD }), redirect: "manual" });
  assert.equal(attempt.status, 404);
  assert.equal(attempt.headers.get("set-cookie"), null);
  assert.equal((await get(`${base}/api/apps`)).status, 401);
  assert.equal((await post(base, batch([event()]))).status, 202);
});

test("half a Google setup stops the start", () => {
  const all = { GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s", LUPA_ALLOWED_EMAILS: " Ana@gmail.com, bo@company.example " };
  const signIn = parseSignIn(all);
  assert.deepEqual("google" in signIn && signIn.google.allowedEmails, ["ana@gmail.com", "bo@company.example"]);
  for (const name of Object.keys(all)) {
    assert.throws(() => parseSignIn({ ...all, [name]: "", DASHBOARD_PASSWORD: PASSWORD }), /needs all of/);
  }
  assert.throws(() => parseSignIn({ ...all, LUPA_ALLOWED_EMAILS: "*@gmail.com" }), /not an email address/);
  assert.throws(() => parseSignIn({}), /DASHBOARD_PASSWORD/);
  assert.deepEqual(parseSignIn({ DASHBOARD_PASSWORD: PASSWORD }), { password: PASSWORD });
});

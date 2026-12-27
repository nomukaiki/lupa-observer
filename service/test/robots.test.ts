import assert from "node:assert/strict";
import { test } from "node:test";
import { isAllowed, parseRobots } from "../src/robots.ts";

const may = (text: string, name: string, path: string) => isAllowed(parseRobots(text), [name], path);

test("a crawler follows its own rules, or else everyone's", () => {
  const text = "User-agent: *\nDisallow: /\n\nUser-agent: googlebot/2.1\nuser-agent: Bingbot\nDisallow: /private\n";
  assert.equal(may(text, "Googlebot", "/"), true);
  assert.equal(may(text, "bingbot", "/private/x"), false);
  assert.equal(may(text, "GPTBot", "/"), false);
  assert.equal(may(text, "GPTBot", "/robots.txt"), true);
  assert.equal(isAllowed(parseRobots(text), ["Applebot", "Googlebot"], "/"), true, "Applebot follows Googlebot's rules");
});

test("groups with the same name add up, and other lines do not end a group", () => {
  const text = "User-agent: a\nSitemap: https://x.example/s.xml\nDisallow: /one\nUser-agent: a\nDisallow: /two";
  assert.equal(may(text, "a", "/one"), false);
  assert.equal(may(text, "a", "/two"), false);
  assert.deepEqual(parseRobots(text).sitemaps, ["https://x.example/s.xml"]);
});

test("the longest path wins, and allowing wins a tie", () => {
  assert.equal(may("User-agent: *\nDisallow: /shop\nAllow: /shop/open", "a", "/shop/open/1"), true);
  assert.equal(may("User-agent: *\nDisallow: /page\nAllow: /page", "a", "/page"), true);
  assert.equal(may("User-agent: *\nDisallow:", "a", "/"), true);
});

test("wildcards, ends and spellings", () => {
  const rule = (path: string, target: string) => !may(`User-agent: *\nDisallow: ${path}`, "a", target);
  assert.equal(rule("/*.pdf$", "/files/a.pdf"), true);
  assert.equal(rule("/*.pdf$", "/files/a.pdf?x=1"), false);
  assert.equal(rule("/fish*", "/fish/salmon"), true);
  assert.equal(rule("/a$", "/a"), true);
  assert.equal(rule("/a$", "/ab"), false);
  assert.equal(rule("/a*b*c$", "/a-b-c-c"), true);
  assert.equal(rule("/ab*b$", "/ab"), false);
  assert.equal(rule("/olá", "/ol%C3%A1"), true);
  assert.equal(rule("/%7Ejo", "/~jo"), true);
  assert.equal(rule("/A", "/a"), false);
});

test("lines no crawler understands are reported", () => {
  assert.deepEqual(parseRobots("User-agent: *\nDissalow: /x\nContent-Signal: search=yes\nhello # there").unknown, ["Dissalow: /x", "hello # there"]);
});

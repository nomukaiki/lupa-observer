import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { Camera, Refused, samePage } from "../src/camera.ts";

const camera = new Camera(process.env.CHROMIUM_PATH);
const sent: string[] = [];
let base = "";

// Sticky, smoothly scrolling and as tall as the path says; it counts its visit as a page with lupa.js does.
const html = (height: number) => `<!doctype html><meta name="viewport" content="width=device-width">
  <style>html { scroll-behavior: smooth } body { margin: 0; height: ${height}px } header { position: sticky; top: 0; height: 60px; background: red }</style>
  <header></header><script>
    const send = () => { for (const path of ["/v1/events", "/lupa.v1.CollectorService/Collect"]) fetch(path, { method: "POST", keepalive: true }).catch(() => {}); };
    send();
    document.addEventListener("visibilitychange", send);
    addEventListener("pagehide", send);
  </script>`;

const server = createServer((req, res) => {
  sent.push(`${req.method} ${req.url}`);
  if (req.url === "/account") return res.writeHead(302, { Location: "/signin" }).end();
  if (req.url === "/gone") return res.writeHead(404).end("Not here");
  res.writeHead(200, { "Content-Type": "text/html" }).end(html(Number(req.url!.slice(1)) || 500));
});

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await camera.close();
  server.close();
});

/** Width and height, from the JPEG's frame header. */
function size(image: Buffer): [number, number] {
  let at = 2;
  while (image[at + 1]! < 0xc0 || image[at + 1]! > 0xc2) at += 2 + image.readUInt16BE(at + 2);
  return [image.readUInt16BE(at + 7), image.readUInt16BE(at + 5)];
}

test("pictures the whole page for each kind of device, within the size the dashboard keeps", async () => {
  const [phone, tablet, desktop, long] = await Promise.all([
    camera.take(`${base}/2000`, "phone"),
    camera.take(`${base}/2000`, "tablet"),
    camera.take(`${base}/2000`, "desktop"),
    camera.take(`${base}/20000`, "phone"),
  ]);
  assert.deepEqual(size(phone), [1179, 6000]);
  assert.equal(size(tablet)[0], 1280);
  assert.deepEqual(size(desktop), [1280, 2000]);
  assert.equal(size(long)[1], 10_000);
});

test("its own visits are not counted, nor what a page sends as it closes", async () => {
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(sent.includes("GET /2000"));
  assert.deepEqual(sent.filter((request) => request.startsWith("POST")), []);
});

test("does not pass another page off as the one asked for", async () => {
  await assert.rejects(camera.take(`${base}/account`, "phone"), Refused);
  await assert.rejects(camera.take(`${base}/gone`, "phone"), /answered 404/);
  assert.ok(samePage("https://www.site.example/about/", "https://site.example/about"));
  assert.ok(!samePage("https://site.example/signin", "https://site.example/account"));
});

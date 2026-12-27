import type { AppConfig, CameraConfig } from "./config.ts";

/** Longer than the camera waits for a page, shorter than Cloud Run waits for us. */
const TIMEOUT_MS = 55_000;

/** The page cannot be pictured, and trying again would not help. */
export class NoPicture extends Error {}

/**
 * Where a page of an app's website is. Undefined for what is no address on it: a
 * native screen, or a name that stands for many addresses, such as "/invite/:token".
 * Page names come in with events, so anyone can make one up: it never leaves the site.
 */
export function pageAddress(app: AppConfig, platform: string, page: string): string | undefined {
  if (!app.site || platform !== "web" || !page.startsWith("/") || page.includes("/:")) return undefined;
  const address = app.site + page;
  return URL.canParse(address) && new URL(address).origin === app.site ? address : undefined;
}

export async function takePicture(camera: CameraConfig, url: string, layout: string): Promise<Buffer> {
  const response = await fetch(camera.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await authorization(camera)) },
    body: JSON.stringify({ url, layout }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.ok) return Buffer.from(await response.arrayBuffer());
  const text = await response.text();
  if (response.status === 422) throw new NoPicture((JSON.parse(text) as { error: string }).error);
  throw new Error(`The camera answered ${response.status}: ${text.slice(0, 200)}`);
}

/** On Cloud Run only this service's account may call the camera, and proves who it is with a token from Google. */
async function authorization({ url, metadataUrl }: CameraConfig): Promise<Record<string, string>> {
  if (!metadataUrl) return {};
  const response = await fetch(`${metadataUrl}/identity?audience=${encodeURIComponent(url)}`, {
    headers: { "Metadata-Flavor": "Google" },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`No Google identity here (${response.status})`);
  return { Authorization: `Bearer ${await response.text()}` };
}

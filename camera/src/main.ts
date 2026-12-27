// Takes pictures of web pages for the dashboard: POST / with {"url", "layout"} answers with a JPEG.
// It runs apart from Lupa, with no access to its data, because a browser opens whatever a page asks for.
// Who may call it is up to Cloud Run (infra/camera.tf).
import { createServer } from "node:http";
import { Camera, LAYOUTS, type Layout, Refused } from "./camera.ts";

const camera = new Camera(process.env.CHROMIUM_PATH);

const server = createServer(async (req, res) => {
  const fail = (status: number, error: string) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify({ error }));
  try {
    if (req.method !== "POST") return fail(405, "Use POST");
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 10_000) return fail(413, "The body is too large");
    }
    const { url, layout } = parse(body);
    if (!url || !layout) return fail(400, "Say which url and layout");
    const image = await camera.take(url, layout);
    res.writeHead(200, { "Content-Type": "image/jpeg" }).end(image);
  } catch (error) {
    if (error instanceof Refused) return fail(422, error.message);
    console.error("Taking a picture failed:", error);
    fail(502, "The page did not open in time");
  }
});
server.listen(Number(process.env.PORT ?? 8080), () => console.log("The camera is ready"));
process.on("SIGTERM", () => {
  server.close();
  void camera.close();
});

function parse(body: string): { url?: string; layout?: Layout } {
  try {
    const { url, layout } = JSON.parse(body) as { url?: unknown; layout?: unknown };
    return {
      ...(typeof url === "string" && /^https?:/.test(url) && URL.canParse(url) && { url }),
      ...(typeof layout === "string" && Object.hasOwn(LAYOUTS, layout) && { layout: layout as Layout }),
    };
  } catch {
    return {};
  }
}

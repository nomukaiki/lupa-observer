import type { Store } from "./clickhouse.ts";

/** What a dashboard sends is far below this: it shrinks pictures first. */
export const MAX_PICTURE_BYTES = 1024 * 1024;

/** One screen of one app on one platform: the same name looks different on a phone and a watch. */
export interface PictureKey {
  workspace: string;
  app: string;
  platform: string;
  page: string;
}

const WHERE_APP = "workspace_id = {workspace:String} AND app_id = {app:String}";

export function isJpeg(image: Buffer): boolean {
  return image.length > 3 && image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
}

/** Stores a screen's picture, replacing the one before. An empty image removes it. */
export async function savePicture(store: Store, key: PictureKey, image: Buffer): Promise<void> {
  await store.insert("pictures", [{
    workspace_id: key.workspace,
    app_id: key.app,
    platform: key.platform,
    page: key.page,
    image: image.toString("base64"),
    bytes: image.length,
    updated_at: new Date().toISOString().replace("T", " ").replace("Z", ""),
  }]);
}

export async function readPicture(store: Store, key: PictureKey): Promise<Buffer | null> {
  const [row] = await store.query<{ image: string }>(
    `SELECT image FROM pictures FINAL WHERE ${WHERE_APP} AND platform = {platform:String} AND page = {page:String}`,
    { ...key },
  );
  return row?.image ? Buffer.from(row.image, "base64") : null;
}

/** When each of an app's pictures was stored, in unix milliseconds. */
export function listPictures(store: Store, workspace: string, app: string): Promise<{ platform: string; page: string; version: number }[]> {
  return store.query(
    `SELECT platform, page, toUnixTimestamp64Milli(updated_at) AS version
     FROM pictures FINAL WHERE ${WHERE_APP} AND bytes > 0`,
    { workspace, app },
  );
}

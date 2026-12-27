import { readFileSync } from "node:fs";

/** The project's version, from the package.json at its root. */
export const VERSION = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;

/** The commit the image was built from; empty when run from a working copy. */
export const COMMIT = process.env.LUPA_COMMIT ?? "";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

// Nothing else reads the dashboard's scripts before a browser does, and one that cannot be read leaves the page empty.
const PUBLIC = new URL("../public/", import.meta.url);
for (const file of readdirSync(PUBLIC).filter((name) => name.endsWith(".js"))) {
  test(`${file} can be read by a browser`, () => {
    const check = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: readFileSync(new URL(file, PUBLIC)), encoding: "utf8" });
    assert.equal(check.status, 0, check.stderr);
  });
}

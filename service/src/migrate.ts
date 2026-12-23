import { readdirSync, readFileSync } from "node:fs";
import type { ClickHouse } from "./clickhouse.ts";

const DIR = new URL("../migrations/", import.meta.url);

/**
 * Applies the files in migrations/ that this database has not seen, in name
 * order. One statement per file, written so that running it twice is harmless:
 * two instances can start at the same moment.
 */
export async function migrate(db: ClickHouse, database: string): Promise<string[]> {
  if (!/^\w+$/.test(database)) throw new Error("CLICKHOUSE_DATABASE must be letters, digits or underscores");
  await db.command(`CREATE DATABASE IF NOT EXISTS ${database}`, { useDatabase: false });
  await db.command(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name String, applied_at DateTime DEFAULT now()) ENGINE = MergeTree ORDER BY name",
  );
  const done = new Set((await db.query<{ name: string }>("SELECT name FROM schema_migrations")).map((r) => r.name));
  const pending = readdirSync(DIR).filter((f) => f.endsWith(".sql") && !done.has(f)).sort();
  for (const name of pending) {
    await db.command(readFileSync(new URL(name, DIR), "utf8"));
    await db.insert("schema_migrations", [{ name }]);
  }
  return pending;
}

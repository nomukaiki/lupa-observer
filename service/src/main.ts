import { createServer } from "node:http";
import { ClickHouse } from "./clickhouse.ts";
import { loadConfig } from "./config.ts";
import { migrate } from "./migrate.ts";
import { createHandler } from "./server.ts";

const config = loadConfig();
const db = new ClickHouse(config.clickhouse);
await db.ready(3 * 60_000);
const applied = await migrate(db, config.clickhouse.database);
if (applied.length > 0) console.log(`Applied migrations: ${applied.join(", ")}`);

const server = createServer(createHandler(config, db));
server.listen(config.port, () => console.log(`Lupa listens on port ${config.port}, ${config.apps.length} apps`));
process.on("SIGTERM", () => server.close());

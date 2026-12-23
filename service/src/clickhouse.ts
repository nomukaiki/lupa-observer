import type { Config } from "./config.ts";

export type Params = Record<string, string | number>;

/** The part of ClickHouse the rest of the service uses, so tests can stand in for it. */
export interface Store {
  insert(table: string, rows: object[]): Promise<void>;
  query<T>(sql: string, params?: Params): Promise<T[]>;
}

/** ClickHouse over its HTTP interface. */
export class ClickHouse implements Store {
  private readonly config: Config["clickhouse"];

  constructor(config: Config["clickhouse"]) {
    this.config = config;
  }

  /**
   * ClickHouse groups small inserts from many requests into one part. Waiting
   * for that write means a request is only acknowledged once its events are stored.
   */
  async insert(table: string, rows: object[]): Promise<void> {
    if (rows.length === 0) return;
    await this.request(
      { query: `INSERT INTO ${table} FORMAT JSONEachRow`, async_insert: "1", wait_for_async_insert: "1" },
      rows.map((row) => JSON.stringify(row)).join("\n"),
    );
  }

  /** Values go in `params` and are read in SQL as {name:Type}; never put them in the SQL text. */
  async query<T>(sql: string, params: Params = {}): Promise<T[]> {
    const search: Record<string, string> = {
      default_format: "JSON",
      output_format_json_quote_64bit_integers: "0",
      do_not_merge_across_partitions_select_final: "1",
    };
    for (const [key, value] of Object.entries(params)) search[`param_${key}`] = String(value);
    const text = await this.request(search, sql);
    return (JSON.parse(text) as { data: T[] }).data;
  }

  async command(sql: string, opts: { useDatabase?: boolean } = {}): Promise<void> {
    await this.request({}, sql, opts.useDatabase ?? true);
  }

  /** Waits for a server that is still starting, such as one whose machine has just been made. */
  async ready(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        await this.request({}, "SELECT 1", false);
        return;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        console.warn(`Waiting for ClickHouse: ${(error as Error).message}`);
        await new Promise((resolve) => setTimeout(resolve, 3_000));
      }
    }
  }

  private async request(search: Record<string, string>, body: string, useDatabase = true): Promise<string> {
    const url = new URL(this.config.url);
    for (const [key, value] of Object.entries(search)) url.searchParams.set(key, value);
    const headers: Record<string, string> = {
      "X-ClickHouse-User": this.config.user,
      "X-ClickHouse-Key": this.config.password,
    };
    if (useDatabase) headers["X-ClickHouse-Database"] = this.config.database;
    const response = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(20_000) });
    const text = await response.text();
    if (!response.ok) throw new Error(`ClickHouse answered ${response.status}: ${text.slice(0, 500)}`);
    return text;
  }
}

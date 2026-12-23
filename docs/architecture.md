# Architecture (draft)

Lupa follows the usual analytics pipeline:

```
apps / services --(SDK or HTTP)--> ingest API --> queue --> event store --> query API --> dashboard
```

## Open decisions

- Language and framework for the ingest and query APIs.
- Event store (for example ClickHouse, PostgreSQL with TimescaleDB, or DuckDB for a small first version).
- Dashboard stack.
- Hosting, and how `lupa.observer` is served (Cloudflare in front of it is the current plan).
- Privacy rules: what is collected by default, retention, and how personal data is avoided or hashed.

## Event shape (first idea)

```json
{
  "app_id": "my-app",
  "event": "button_clicked",
  "timestamp": "2026-12-23T21:00:00Z",
  "anonymous_id": "b3f1...",
  "session_id": "9c2e...",
  "properties": { "button": "signup" },
  "context": { "platform": "web", "version": "1.4.0" }
}
```

-- Apps added in the dashboard, beside those in the LUPA_APPS setting. A row never
-- changes; of two with one id, the one added first counts.
CREATE TABLE IF NOT EXISTS apps
(
    workspace_id  LowCardinality(String),
    app_id        String,
    name          String,
    write_key     String,
    site          String,
    created_at    DateTime64(3, 'UTC')
)
ENGINE = MergeTree
ORDER BY (workspace_id, created_at, app_id)

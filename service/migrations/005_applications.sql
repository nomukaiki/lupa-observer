-- What the owner of an app says about it in the dashboard: which types of
-- application it has, and which of its web pages are the public website where it
-- also has a web app. The newest row of an app is the one that counts.
CREATE TABLE IF NOT EXISTS applications
(
    workspace_id  LowCardinality(String),
    app_id        LowCardinality(String),
    types         Array(String),
    website       Array(String),
    updated_at    DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY (workspace_id, app_id)

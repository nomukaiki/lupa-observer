CREATE TABLE IF NOT EXISTS pictures
(
    workspace_id  LowCardinality(String),
    app_id        LowCardinality(String),
    platform      LowCardinality(String),
    -- phone, tablet or desktop where a page looks different on each, else empty.
    layout        LowCardinality(String),
    page          String,
    -- A JPEG in base64. Empty once the picture is removed.
    image         String CODEC(NONE),
    bytes         UInt32,
    updated_at    DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY (workspace_id, app_id, platform, layout, page)

-- Where people click and tap. On purpose without a person, a session or a time
-- finer than the hour: in order, the taps on a number pad would spell out a PIN.
CREATE TABLE IF NOT EXISTS taps
(
    workspace_id  LowCardinality(String),
    app_id        LowCardinality(String),
    platform      LowCardinality(String),
    layout        LowCardinality(String),
    page          String,
    hour          DateTime('UTC'),
    -- Parts of the width and height, from 0 to 1.
    x             Float32,
    y             Float32,
    event_id      String
)
ENGINE = ReplacingMergeTree
PARTITION BY toYYYYMM(hour)
ORDER BY (workspace_id, app_id, platform, layout, page, hour, event_id)
TTL hour + INTERVAL 100 DAY

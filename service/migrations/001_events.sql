CREATE TABLE IF NOT EXISTS events
(
    workspace_id  LowCardinality(String),
    app_id        LowCardinality(String),
    source        LowCardinality(String),
    platform      LowCardinality(String),
    event_id      String,
    event_type    LowCardinality(String),
    event_name    LowCardinality(String),
    event_time    DateTime64(3, 'UTC'),
    received_at   DateTime64(3, 'UTC'),
    anonymous_id  String,
    user_id       String,
    session_id    String,
    page          String,
    referrer      LowCardinality(String),
    utm_source    LowCardinality(String),
    utm_medium    LowCardinality(String),
    utm_campaign  LowCardinality(String),
    country       LowCardinality(String),
    app_version   LowCardinality(String),
    os            LowCardinality(String),
    os_version    LowCardinality(String),
    browser       LowCardinality(String),
    device        LowCardinality(String),
    locale        LowCardinality(String),
    sdk_name      LowCardinality(String),
    sdk_version   LowCardinality(String),
    properties    Map(LowCardinality(String), String)
)
-- An SDK that never saw our reply sends the same event again with the same
-- event_id. Those copies share the whole sorting key, so they collapse to one.
ENGINE = ReplacingMergeTree(received_at)
PARTITION BY toYYYYMM(event_time)
ORDER BY (workspace_id, app_id, toDate(event_time), event_name, event_id)

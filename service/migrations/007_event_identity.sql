-- "kept" when the device keeps the anonymous id, "page" when it lasts one page load. Empty: from an SDK that does not say.
ALTER TABLE events ADD COLUMN IF NOT EXISTS identity LowCardinality(String)

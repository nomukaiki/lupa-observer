-- As for events.
ALTER TABLE taps ADD COLUMN IF NOT EXISTS window_width UInt16, ADD COLUMN IF NOT EXISTS window_height UInt16

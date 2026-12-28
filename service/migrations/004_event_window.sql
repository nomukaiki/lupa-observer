-- The size of the window it was seen in, in CSS pixels or points. 0: from an SDK that does not say.
ALTER TABLE events ADD COLUMN IF NOT EXISTS window_width UInt16, ADD COLUMN IF NOT EXISTS window_height UInt16

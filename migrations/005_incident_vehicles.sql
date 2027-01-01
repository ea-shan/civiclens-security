ALTER TABLE incidents ADD COLUMN vehicles JSONB NOT NULL DEFAULT '[]'::jsonb;

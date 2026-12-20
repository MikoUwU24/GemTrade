-- migrate:up
-- F-31 (BR-200): sector of international basket stocks, from the seed CSVs. NULL for VN symbols
-- (their industry comes from company_profiles) and for indexes.
ALTER TABLE instruments
  ADD COLUMN sector text CHECK (sector IS NULL OR length(sector) BETWEEN 1 AND 100);

-- migrate:down
ALTER TABLE instruments DROP COLUMN sector;

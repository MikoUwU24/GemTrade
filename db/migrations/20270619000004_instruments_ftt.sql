-- migrate:up
ALTER TABLE instruments ADD COLUMN ftt boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN instruments.ftt IS 'Paris: buys pay the French financial transaction tax (E3, BR-179)';
-- migrate:down
ALTER TABLE instruments DROP COLUMN ftt;

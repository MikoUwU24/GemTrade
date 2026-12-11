-- migrate:up
ALTER TABLE chart_layouts ADD COLUMN instrument_symbol text REFERENCES instruments(symbol);
UPDATE chart_layouts SET instrument_symbol = symbol;
ALTER TABLE chart_layouts ALTER COLUMN instrument_symbol SET NOT NULL;
ALTER TABLE chart_layouts DROP CONSTRAINT chart_layouts_symbol_fkey;
ALTER TABLE chart_layouts ADD CONSTRAINT chart_layouts_symbol_matches_instrument
  CHECK (symbol = instrument_symbol OR symbol IN ('VN30F1M', 'VN30F2M'));

-- migrate:down
-- A down migration with saved alias layouts fails the restored FK without deleting user data.
ALTER TABLE chart_layouts ADD CONSTRAINT chart_layouts_symbol_fkey FOREIGN KEY (symbol) REFERENCES instruments(symbol);
ALTER TABLE chart_layouts DROP CONSTRAINT chart_layouts_symbol_matches_instrument;
ALTER TABLE chart_layouts DROP COLUMN instrument_symbol;

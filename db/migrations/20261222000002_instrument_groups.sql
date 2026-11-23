-- migrate:up
CREATE TABLE instrument_groups (
  code    text NOT NULL,
  symbol  text NOT NULL REFERENCES instruments(symbol),
  PRIMARY KEY (code, symbol)
);
CREATE INDEX instrument_groups_symbol_idx ON instrument_groups (symbol);

-- migrate:down
DROP TABLE instrument_groups;

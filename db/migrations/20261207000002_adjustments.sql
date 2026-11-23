-- migrate:up
CREATE TABLE ohlcv_1d_raw (
  symbol      text NOT NULL REFERENCES instruments(symbol),
  date        date NOT NULL,
  open        bigint NOT NULL,
  high        bigint NOT NULL,
  low         bigint NOT NULL,
  close       bigint NOT NULL,
  volume      bigint NOT NULL,
  source      text NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (symbol, date)
);

CREATE TABLE adjustment_events (
  symbol      text NOT NULL REFERENCES instruments(symbol),
  detected_on date NOT NULL,
  ref_date    date NOT NULL,
  old_close   bigint NOT NULL,
  new_close   bigint NOT NULL,
  factor      numeric(20,12) NOT NULL,
  source      text NOT NULL,
  PRIMARY KEY (symbol, detected_on)
);

-- migrate:down
DROP TABLE adjustment_events;
DROP TABLE ohlcv_1d_raw;

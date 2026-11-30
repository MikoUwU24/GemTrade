-- migrate:up
CREATE INDEX orders_open_liquidation_by_account
  ON orders (account_id)
  WHERE origin = 'liquidation' AND status IN ('open', 'partially_filled');

-- migrate:down
DROP INDEX IF EXISTS orders_open_liquidation_by_account;

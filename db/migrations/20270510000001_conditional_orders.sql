-- migrate:up
CREATE TABLE conditional_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  client_request_id text NOT NULL CHECK (client_request_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  symbol text NOT NULL REFERENCES instruments(symbol),
  side text NOT NULL DEFAULT 'sell' CHECK (side = 'sell'),
  kind text NOT NULL CHECK (kind IN ('stop_loss', 'take_profit')),
  trigger_price bigint NOT NULL CHECK (trigger_price > 0),
  order_type text NOT NULL CHECK (order_type IN ('LO', 'MKT')),
  limit_price bigint NULL CHECK (limit_price > 0),
  qty integer NOT NULL CHECK (qty > 0),
  oco_group_id uuid NULL,
  parent_order_id uuid NULL REFERENCES orders(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'triggered', 'rejected', 'cancelled', 'expired')),
  reject_code text NULL,
  reject_detail text NULL,
  cancel_reason text NULL
    CHECK (cancel_reason IN ('user', 'oco_sibling', 'parent_unfilled', 'account_reset')),
  triggered_order_id uuid NULL REFERENCES orders(id),
  triggered_bar_ts timestamptz NULL,
  created_at timestamptz NOT NULL,
  eligible_from timestamptz NOT NULL,
  expires_on date NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, client_request_id, kind),
  CHECK ((order_type = 'LO') = (limit_price IS NOT NULL)),
  CHECK ((status = 'triggered') = (triggered_order_id IS NOT NULL)),
  CHECK ((status = 'rejected') = (reject_code IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL))
);

CREATE INDEX conditional_orders_active_by_symbol ON conditional_orders (symbol) WHERE status = 'active';
CREATE INDEX conditional_orders_by_account ON conditional_orders (account_id, created_at DESC);
CREATE INDEX conditional_orders_active_by_parent ON conditional_orders (parent_order_id) WHERE status = 'active';
CREATE UNIQUE INDEX conditional_orders_oco_kind ON conditional_orders (oco_group_id, kind) WHERE oco_group_id IS NOT NULL;

ALTER TABLE orders
  DROP CONSTRAINT orders_origin_check,
  ADD CONSTRAINT orders_origin_check CHECK (origin IN ('user', 'liquidation', 'conditional'));

-- migrate:down
DROP TABLE conditional_orders;

-- Fails loudly if conditional-origin orders exist; they are real trading history, never deleted here.
ALTER TABLE orders
  DROP CONSTRAINT orders_origin_check,
  ADD CONSTRAINT orders_origin_check CHECK (origin IN ('user', 'liquidation'));

-- migrate:up
ALTER TABLE conditional_orders DROP CONSTRAINT conditional_orders_side_check;
ALTER TABLE conditional_orders ADD CONSTRAINT conditional_orders_side_check CHECK (side IN ('buy', 'sell'));

-- migrate:down
DELETE FROM conditional_orders WHERE side = 'buy';
ALTER TABLE conditional_orders DROP CONSTRAINT conditional_orders_side_check;
ALTER TABLE conditional_orders ADD CONSTRAINT conditional_orders_side_check CHECK (side = 'sell');

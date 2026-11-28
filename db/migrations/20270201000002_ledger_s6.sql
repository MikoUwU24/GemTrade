-- migrate:up
ALTER TABLE ledger_postings DROP CONSTRAINT ledger_postings_bucket_check,
  ADD CONSTRAINT ledger_postings_bucket_check CHECK (
    bucket IN (
      'cash.available', 'cash.held', 'sec.available', 'sec.held', 'sec.pending',
      'fut.cash', 'fut.position',
      'sys.capital', 'sys.market', 'sys.fees', 'sys.tax', 'sys.mtm', 'sys.corporate'
    )
  ),
  ADD CONSTRAINT ledger_postings_fut_cash_unit CHECK (bucket <> 'fut.cash' OR unit = 'VND'),
  ADD CONSTRAINT ledger_postings_fut_position_unit CHECK (bucket <> 'fut.position' OR unit <> 'VND');

ALTER TABLE ledger_journals DROP CONSTRAINT ledger_journals_kind_check,
  ADD CONSTRAINT ledger_journals_kind_check CHECK (
    kind IN ('account_open', 'order_hold', 'order_fill', 'order_release', 'settlement', 'corporate_action', 'instrument_expiry')
  ),
  DROP CONSTRAINT ledger_journals_ref_type_check,
  ADD CONSTRAINT ledger_journals_ref_type_check CHECK (
    ref_type IN ('account', 'order', 'corporate_action', 'instrument')
  );

CREATE INDEX ledger_postings_sec_unit
  ON ledger_postings (unit, account_id)
  WHERE bucket IN ('sec.available', 'sec.held', 'sec.pending');

ALTER TABLE paper_accounts
  ADD COLUMN closed_at timestamptz NULL,
  ADD CONSTRAINT paper_accounts_closed_at_check CHECK ((status = 'closed') = (closed_at IS NOT NULL));

-- migrate:down
-- Note: fails if rows use S6 buckets/kinds/ref_types or closed accounts.
ALTER TABLE paper_accounts
  DROP CONSTRAINT paper_accounts_closed_at_check,
  DROP COLUMN closed_at;

DROP INDEX ledger_postings_sec_unit;

ALTER TABLE ledger_journals DROP CONSTRAINT ledger_journals_ref_type_check,
  ADD CONSTRAINT ledger_journals_ref_type_check CHECK (ref_type IN ('account', 'order')),
  DROP CONSTRAINT ledger_journals_kind_check,
  ADD CONSTRAINT ledger_journals_kind_check CHECK (
    kind IN ('account_open', 'order_hold', 'order_fill', 'order_release', 'settlement')
  );

ALTER TABLE ledger_postings
  DROP CONSTRAINT ledger_postings_fut_position_unit,
  DROP CONSTRAINT ledger_postings_fut_cash_unit,
  DROP CONSTRAINT ledger_postings_bucket_check,
  ADD CONSTRAINT ledger_postings_bucket_check CHECK (
    bucket IN (
      'cash.available', 'cash.held', 'sec.available', 'sec.held', 'sec.pending',
      'sys.capital', 'sys.market', 'sys.fees', 'sys.tax'
    )
  );

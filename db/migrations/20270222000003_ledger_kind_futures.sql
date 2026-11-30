-- migrate:up
ALTER TABLE ledger_journals DROP CONSTRAINT ledger_journals_kind_check,
  ADD CONSTRAINT ledger_journals_kind_check CHECK (
    kind IN (
      'account_open', 'order_hold', 'order_fill', 'order_release',
      'settlement', 'corporate_action', 'instrument_expiry',
      'futures_mtm', 'futures_settlement'
    )
  );

-- Daily MTM with zero P&L still writes a marker journal so reruns remain idempotent
-- without violating ledger_postings.amount <> 0.
CREATE OR REPLACE FUNCTION ledger_assert_journal_has_postings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind = 'futures_mtm' THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ledger_postings WHERE journal_id = NEW.id) THEN
    RAISE EXCEPTION 'ledger journal % (%) has no postings', NEW.id, NEW.idempotency_key USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

-- migrate:down
-- Note: fails if rows use futures_mtm or futures_settlement kinds.
CREATE OR REPLACE FUNCTION ledger_assert_journal_has_postings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ledger_postings WHERE journal_id = NEW.id) THEN
    RAISE EXCEPTION 'ledger journal % (%) has no postings', NEW.id, NEW.idempotency_key USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

ALTER TABLE ledger_journals DROP CONSTRAINT ledger_journals_kind_check,
  ADD CONSTRAINT ledger_journals_kind_check CHECK (
    kind IN (
      'account_open', 'order_hold', 'order_fill', 'order_release',
      'settlement', 'corporate_action', 'instrument_expiry'
    )
  );

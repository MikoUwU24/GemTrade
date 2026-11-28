-- migrate:up
CREATE TABLE ledger_journals (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('account_open', 'order_hold', 'order_fill', 'order_release', 'settlement')),
  ref_type text NOT NULL CHECK (ref_type IN ('account', 'order')),
  ref_id text NOT NULL,
  trading_date date NOT NULL,
  occurred_at timestamptz NOT NULL,
  idempotency_key text NOT NULL UNIQUE
);

CREATE TABLE ledger_postings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  journal_id bigint NOT NULL REFERENCES ledger_journals(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  bucket text NOT NULL CHECK (bucket IN (
    'cash.available', 'cash.held', 'sec.available', 'sec.held', 'sec.pending',
    'sys.capital', 'sys.market', 'sys.fees', 'sys.tax'
  )),
  unit text NOT NULL,
  amount bigint NOT NULL CHECK (amount <> 0),
  available_on date NULL,
  CHECK ((account_id = '00000000-0000-0000-0000-000000000000') = (bucket LIKE 'sys.%')),
  CHECK ((bucket = 'sec.pending') = (available_on IS NOT NULL)),
  CHECK (bucket NOT LIKE 'cash.%' OR unit = 'VND'),
  CHECK (bucket NOT IN ('sec.available', 'sec.held', 'sec.pending') OR unit <> 'VND')
);

CREATE INDEX ledger_postings_journal ON ledger_postings (journal_id);
CREATE INDEX ledger_postings_account_unit ON ledger_postings (account_id, unit);
CREATE INDEX ledger_postings_pending
  ON ledger_postings (account_id, unit, available_on)
  WHERE bucket = 'sec.pending';

CREATE FUNCTION ledger_assert_journal_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE offending record;
BEGIN
  SELECT unit, sum(amount) AS total INTO offending FROM ledger_postings
   WHERE journal_id = NEW.journal_id GROUP BY unit HAVING sum(amount) <> 0 LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'ledger journal % is unbalanced for unit %: postings sum to %',
      NEW.journal_id, offending.unit, offending.total USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER ledger_postings_balanced
  AFTER INSERT ON ledger_postings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_journal_balanced();

CREATE FUNCTION ledger_assert_journal_has_postings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ledger_postings WHERE journal_id = NEW.id) THEN
    RAISE EXCEPTION 'ledger journal % (%) has no postings', NEW.id, NEW.idempotency_key USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER ledger_journals_not_empty
  AFTER INSERT ON ledger_journals
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_journal_has_postings();

CREATE FUNCTION ledger_forbid_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('gemtrade.allow_ledger_delete', true) = 'on' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'ledger is append-only (% on %); post a reversing journal instead', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$;

CREATE TRIGGER ledger_journals_append_only
  BEFORE UPDATE OR DELETE ON ledger_journals
  FOR EACH ROW EXECUTE FUNCTION ledger_forbid_rewrite();

CREATE TRIGGER ledger_postings_append_only
  BEFORE UPDATE OR DELETE ON ledger_postings
  FOR EACH ROW EXECUTE FUNCTION ledger_forbid_rewrite();

-- migrate:down
DROP TRIGGER ledger_postings_append_only ON ledger_postings;
DROP TRIGGER ledger_journals_append_only ON ledger_journals;
DROP FUNCTION ledger_forbid_rewrite();
DROP TRIGGER ledger_journals_not_empty ON ledger_journals;
DROP FUNCTION ledger_assert_journal_has_postings();
DROP TRIGGER ledger_postings_balanced ON ledger_postings;
DROP FUNCTION ledger_assert_journal_balanced();
DROP TABLE ledger_postings;
DROP TABLE ledger_journals;

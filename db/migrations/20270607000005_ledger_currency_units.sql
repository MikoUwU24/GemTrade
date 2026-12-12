-- migrate:up
ALTER TABLE ledger_postings
  DROP CONSTRAINT ledger_postings_check2,
  DROP CONSTRAINT ledger_postings_check3;

CREATE FUNCTION ledger_assert_posting_unit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE acct_kind text;
BEGIN
  IF NEW.bucket LIKE 'sys.%' THEN
    RETURN NEW;
  END IF;
  SELECT kind INTO acct_kind FROM paper_accounts WHERE id = NEW.account_id;
  IF NEW.bucket LIKE 'cash.%' THEN
    IF acct_kind = 'international' AND NEW.unit NOT IN ('USD', 'EUR', 'GBP', 'JPY') THEN
      RAISE EXCEPTION 'cash unit % is not a wallet currency (account %)', NEW.unit, NEW.account_id
        USING ERRCODE = 'check_violation';
    END IF;
    IF acct_kind IS DISTINCT FROM 'international' AND NEW.unit <> 'VND' THEN
      RAISE EXCEPTION 'cash unit % is only valid on international accounts (account % is %)',
        NEW.unit, NEW.account_id, acct_kind USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.bucket IN ('sec.available', 'sec.held', 'sec.pending')
     AND NEW.unit IN ('VND', 'USD', 'EUR', 'GBP', 'JPY') THEN
    RAISE EXCEPTION 'security bucket % cannot hold currency unit %', NEW.bucket, NEW.unit
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER ledger_postings_unit_guard
  BEFORE INSERT ON ledger_postings
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_posting_unit();

CREATE OR REPLACE FUNCTION ledger_assert_posting_account_kind() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE acct_kind text;
BEGIN
  IF NEW.bucket LIKE 'sys.%' THEN
    RETURN NEW;
  END IF;
  SELECT kind INTO acct_kind FROM paper_accounts WHERE id = NEW.account_id;
  IF NEW.bucket LIKE 'fut.%' AND acct_kind IS DISTINCT FROM 'derivatives' THEN
    RAISE EXCEPTION 'bucket % is only valid on derivatives accounts (account % is %)',
      NEW.bucket, NEW.account_id, acct_kind USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.bucket IN ('cash.available', 'cash.held', 'sec.available', 'sec.held', 'sec.pending')
     AND (acct_kind IS NULL OR acct_kind NOT IN ('base', 'international')) THEN
    RAISE EXCEPTION 'bucket % is only valid on base accounts or international accounts (account % is %)',
      NEW.bucket, NEW.account_id, acct_kind USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE ledger_journals
  DROP CONSTRAINT ledger_journals_kind_check,
  ADD CONSTRAINT ledger_journals_kind_check CHECK (
    kind IN (
      'account_open', 'order_hold', 'order_fill', 'order_release',
      'settlement', 'corporate_action', 'instrument_expiry',
      'futures_mtm', 'futures_settlement',
      'fx_hold', 'fx_fill', 'fx_release'
    )
  ),
  DROP CONSTRAINT ledger_journals_ref_type_check,
  ADD CONSTRAINT ledger_journals_ref_type_check CHECK (
    ref_type IN ('account', 'order', 'corporate_action', 'instrument', 'fx_order')
  );

-- migrate:down
-- Note: fails if fx_* journals or non-VND cash postings exist.
ALTER TABLE ledger_journals
  DROP CONSTRAINT ledger_journals_ref_type_check,
  ADD CONSTRAINT ledger_journals_ref_type_check CHECK (
    ref_type IN ('account', 'order', 'corporate_action', 'instrument')
  ),
  DROP CONSTRAINT ledger_journals_kind_check,
  ADD CONSTRAINT ledger_journals_kind_check CHECK (
    kind IN (
      'account_open', 'order_hold', 'order_fill', 'order_release',
      'settlement', 'corporate_action', 'instrument_expiry',
      'futures_mtm', 'futures_settlement'
    )
  );

CREATE OR REPLACE FUNCTION ledger_assert_posting_account_kind() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE acct_kind text;
BEGIN
  IF NEW.bucket LIKE 'sys.%' THEN
    RETURN NEW;
  END IF;
  SELECT kind INTO acct_kind FROM paper_accounts WHERE id = NEW.account_id;
  IF NEW.bucket LIKE 'fut.%' AND acct_kind IS DISTINCT FROM 'derivatives' THEN
    RAISE EXCEPTION 'bucket % is only valid on derivatives accounts (account % is %)',
      NEW.bucket, NEW.account_id, acct_kind USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.bucket IN ('cash.available', 'cash.held', 'sec.available', 'sec.held', 'sec.pending')
     AND acct_kind IS DISTINCT FROM 'base' THEN
    RAISE EXCEPTION 'bucket % is only valid on base accounts (account % is %)',
      NEW.bucket, NEW.account_id, acct_kind USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS ledger_postings_unit_guard ON ledger_postings;
DROP FUNCTION IF EXISTS ledger_assert_posting_unit();

ALTER TABLE ledger_postings
  ADD CONSTRAINT ledger_postings_check2 CHECK (bucket NOT LIKE 'cash.%' OR unit = 'VND'),
  ADD CONSTRAINT ledger_postings_check3 CHECK (
    bucket NOT IN ('sec.available', 'sec.held', 'sec.pending') OR unit <> 'VND'
  );

-- migrate:up
CREATE FUNCTION ledger_assert_posting_account_kind() RETURNS trigger LANGUAGE plpgsql AS $$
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

CREATE TRIGGER ledger_postings_account_kind_guard
  BEFORE INSERT ON ledger_postings
  FOR EACH ROW EXECUTE FUNCTION ledger_assert_posting_account_kind();

-- migrate:down
DROP TRIGGER IF EXISTS ledger_postings_account_kind_guard ON ledger_postings;
DROP FUNCTION IF EXISTS ledger_assert_posting_account_kind();

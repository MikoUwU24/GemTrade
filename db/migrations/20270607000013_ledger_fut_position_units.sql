-- migrate:up
-- A-M2 (F-31, BR-191): the S6 CHECK on `fut.position` only rejects 'VND', which meant "no
-- currency" before S15. Reject the wallet currencies there too, like the `sec.*` buckets.
CREATE OR REPLACE FUNCTION ledger_assert_posting_unit() RETURNS trigger LANGUAGE plpgsql AS $$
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
  -- 'VND' stays with the S6 CHECK ledger_postings_fut_position_unit (its error is asserted by
  -- the S6 schema test); the trigger adds the wallet currencies.
  IF NEW.bucket = 'fut.position' AND NEW.unit IN ('USD', 'EUR', 'GBP', 'JPY') THEN
    RAISE EXCEPTION 'futures bucket % cannot hold currency unit %', NEW.bucket, NEW.unit
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- migrate:down
CREATE OR REPLACE FUNCTION ledger_assert_posting_unit() RETURNS trigger LANGUAGE plpgsql AS $$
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

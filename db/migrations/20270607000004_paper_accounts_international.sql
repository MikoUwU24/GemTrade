-- migrate:up
ALTER TABLE paper_accounts
  DROP CONSTRAINT paper_accounts_kind_check,
  ADD CONSTRAINT paper_accounts_kind_check CHECK (
    kind IN ('system', 'base', 'derivatives', 'international')
  );

-- migrate:down
-- Note: fails if international accounts exist.
ALTER TABLE paper_accounts
  DROP CONSTRAINT paper_accounts_kind_check,
  ADD CONSTRAINT paper_accounts_kind_check CHECK (
    kind IN ('system', 'base', 'derivatives')
  );

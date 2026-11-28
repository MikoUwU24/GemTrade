-- migrate:up
-- The paper_accounts → ledger_journals FK cascade on user purge (BR-05) and
-- per-account journal queries scan the table without this index.
CREATE INDEX ledger_journals_account ON ledger_journals (account_id);

-- migrate:down
DROP INDEX IF EXISTS ledger_journals_account;

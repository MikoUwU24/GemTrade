-- migrate:up
-- Corporate-action sync checks whether any ledger_journals row already exists for
-- (ref_type = 'corporate_action', ref_id = action.id::text) even if applied_at is NULL.
CREATE INDEX ledger_journals_ref ON ledger_journals (ref_type, ref_id);

-- migrate:down
DROP INDEX IF EXISTS ledger_journals_ref;

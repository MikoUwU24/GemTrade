-- migrate:up
CREATE TABLE order_journal_notes (
  order_id uuid PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 2000),
  exit_plan text NOT NULL DEFAULT '' CHECK (length(exit_plan) <= 2000),
  tag text NULL CHECK (tag IS NULL OR length(tag) BETWEEN 1 AND 40),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX order_journal_notes_account ON order_journal_notes (account_id);

-- migrate:down
DROP TABLE order_journal_notes;

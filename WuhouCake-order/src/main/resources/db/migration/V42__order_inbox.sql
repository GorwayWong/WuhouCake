CREATE TABLE order_inbox (
    account_id uuid NOT NULL,
    category text NOT NULL CHECK (category IN ('CREATED', 'STATUS')),
    order_id uuid NOT NULL REFERENCES cake_order(id) ON DELETE CASCADE,
    order_no text NOT NULL,
    change_type text NOT NULL,
    version bigint NOT NULL,
    received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    written_by xid8 NOT NULL DEFAULT pg_current_xact_id(),
    PRIMARY KEY (account_id, category, order_id)
);
CREATE INDEX order_inbox_recent ON order_inbox(account_id, category, received_at DESC, order_id);

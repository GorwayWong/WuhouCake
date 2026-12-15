CREATE INDEX order_inbox_expiry ON order_inbox(received_at, account_id, category, order_id);

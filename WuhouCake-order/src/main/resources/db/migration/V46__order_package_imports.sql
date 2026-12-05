CREATE TABLE cake_package_snapshot (
    package_id uuid NOT NULL,
    version bigint NOT NULL,
    name text NOT NULL,
    items jsonb NOT NULL,
    original_amount_cents bigint,
    member_amount_cents bigint,
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (package_id, version)
);

CREATE TABLE cake_package_snapshot_image (
    package_id uuid NOT NULL,
    version bigint NOT NULL,
    item_id uuid NOT NULL,
    image_id uuid NOT NULL,
    filename text NOT NULL,
    content_type text NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    content bytea NOT NULL,
    PRIMARY KEY (package_id, version, item_id, image_id),
    FOREIGN KEY (package_id, version) REFERENCES cake_package_snapshot
);

CREATE TABLE cake_order_package_import (
    actor_id uuid NOT NULL,
    import_id uuid NOT NULL,
    draft_id uuid NOT NULL,
    package_id uuid NOT NULL,
    version bigint NOT NULL,
    PRIMARY KEY (actor_id, import_id),
    FOREIGN KEY (package_id, version) REFERENCES cake_package_snapshot
);
CREATE INDEX cake_package_import_draft ON cake_order_package_import (actor_id, draft_id, package_id);
ALTER TABLE cake_order_package ADD COLUMN last_actor_name text;

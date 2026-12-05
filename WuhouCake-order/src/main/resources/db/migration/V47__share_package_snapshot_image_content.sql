-- 按实际保存的字节计算，文件名和上传前的原图均不参与去重。
ALTER TABLE cake_order_package_image
    ADD COLUMN content_hash bytea GENERATED ALWAYS AS (sha256(content)) STORED;

CREATE TABLE cake_package_snapshot_blob (
    content_hash bytea PRIMARY KEY,
    content bytea NOT NULL
);

ALTER TABLE cake_package_snapshot_image ADD COLUMN content_hash bytea;
ALTER TABLE cake_package_snapshot_image ALTER COLUMN content DROP NOT NULL;
INSERT INTO cake_package_snapshot_blob(content_hash, content)
SELECT DISTINCT ON (sha256(content)) sha256(content), content
FROM cake_package_snapshot_image ORDER BY sha256(content);
-- 解除旧行对大字段的引用，使 PostgreSQL 能在迁移提交后回收重复字节。
UPDATE cake_package_snapshot_image SET content_hash = sha256(content), content = NULL;
ALTER TABLE cake_package_snapshot_image
    ALTER COLUMN content_hash SET NOT NULL,
    ADD FOREIGN KEY (content_hash) REFERENCES cake_package_snapshot_blob(content_hash),
    DROP COLUMN content;

CREATE VIEW cake_package_snapshot_image_data AS
SELECT i.package_id, i.version, i.item_id, i.image_id, i.filename,
       i.content_type, i.width, i.height, b.content
FROM cake_package_snapshot_image i JOIN cake_package_snapshot_blob b USING (content_hash);

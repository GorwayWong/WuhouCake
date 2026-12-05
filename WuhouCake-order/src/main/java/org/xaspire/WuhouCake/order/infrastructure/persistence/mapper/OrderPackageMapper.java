package org.xaspire.WuhouCake.order.infrastructure.persistence.mapper;

import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.*;

public interface OrderPackageMapper {
    String COLUMNS = "id::text, name, items::text, original_amount_cents, member_amount_cents, version, updated_at, deleted_at";
    record Row(String id, String name, String items, Long originalAmountCents, Long memberAmountCents, long version, Instant updatedAt, Instant deletedAt) { }
    @Select("SELECT " + COLUMNS + " FROM cake_order_package WHERE deleted_at IS NULL AND strpos(name, #{keyword}) > 0 ORDER BY updated_at DESC, id LIMIT #{limit} OFFSET #{offset}")
    List<Row> list(@Param("keyword") String keyword, @Param("limit") int limit, @Param("offset") long offset);
    @Select("SELECT count(*) FROM cake_order_package WHERE deleted_at IS NULL AND strpos(name, #{keyword}) > 0")
    long count(@Param("keyword") String keyword);
    @Select("SELECT " + COLUMNS + " FROM cake_order_package WHERE id=CAST(#{id} AS uuid)")
    Row find(@Param("id") String id);
    @Select("SELECT " + COLUMNS + " FROM cake_order_package WHERE creation_key=CAST(#{key} AS uuid)")
    Row findCreation(@Param("key") String key);
    // 同一条语句读取套餐与图片。并发编辑时，二者来自同一个已提交版本。
    @Insert("""
            WITH source AS MATERIALIZED (
                SELECT * FROM cake_order_package WHERE id=CAST(#{id} AS uuid) AND version=#{version} AND deleted_at IS NULL
            ), saved AS (
                INSERT INTO cake_package_snapshot(package_id,version,name,items,original_amount_cents,member_amount_cents,updated_at)
                SELECT id,version,name,items,original_amount_cents,member_amount_cents,updated_at FROM source
                ON CONFLICT DO NOTHING RETURNING package_id,version
            ), blobs AS (
                INSERT INTO cake_package_snapshot_blob(content_hash,content)
                SELECT i.content_hash,i.content FROM saved s JOIN cake_order_package_image i ON i.package_id=s.package_id
                WHERE NOT EXISTS (SELECT FROM cake_package_snapshot_blob b WHERE b.content_hash=i.content_hash)
                ORDER BY i.content_hash ON CONFLICT DO NOTHING
            ), images AS (
                INSERT INTO cake_package_snapshot_image(package_id,version,item_id,image_id,filename,content_type,width,height,content_hash)
                SELECT s.package_id,s.version,i.item_id,i.image_id,i.filename,i.content_type,i.width,i.height,i.content_hash
                FROM saved s JOIN cake_order_package_image i ON i.package_id=s.package_id
            )
            INSERT INTO cake_order_package_import(actor_id,draft_id,import_id,package_id,version)
            SELECT CAST(#{actor} AS uuid),CAST(#{draft} AS uuid),CAST(#{key} AS uuid),id,version FROM source ON CONFLICT DO NOTHING
            """)
    void saveImport(String actor, String draft, String key, String id, long version);
    @Select("""
            SELECT s.package_id::text AS id,s.name,s.items::text,s.original_amount_cents,s.member_amount_cents,
                   s.version,s.updated_at,NULL::timestamptz AS deleted_at
            FROM cake_order_package_import r JOIN cake_package_snapshot s USING (package_id, version)
            WHERE r.actor_id=CAST(#{actor} AS uuid) AND r.draft_id=CAST(#{draft} AS uuid) AND r.import_id=CAST(#{key} AS uuid)
            """)
    Row imported(String actor, String draft, String key);
    @Select("""
            SELECT i.filename,i.content_type,i.content,NULL::text AS fingerprint,i.width,i.height
            FROM cake_order_package_import r JOIN cake_package_snapshot_image_data i USING (package_id,version)
            WHERE r.actor_id=CAST(#{actor} AS uuid) AND r.import_id=CAST(#{key} AS uuid) AND i.package_id=CAST(#{id} AS uuid) AND i.item_id=CAST(#{item} AS uuid) AND i.image_id=CAST(#{image} AS uuid)
            """)
    org.xaspire.WuhouCake.order.domain.port.OrderPackages.Image importedImage(String actor, String key,
            String id, String item, String image);
    @Select("""
            <script>SELECT count(*) FROM cake_order_package_import WHERE actor_id=CAST(#{actor} AS uuid)
            AND import_id IN <foreach collection="keys" item="key" open="(" separator="," close=")">CAST(#{key} AS uuid)</foreach></script>
            """)
    int countImports(String actor, List<String> keys);
    record ChangeRow(String packageId, long version, Instant updatedAt, String actorName, boolean deleted) { }
    @Select("""
            SELECT p.id::text AS package_id,p.version,p.updated_at,p.last_actor_name AS actor_name,p.deleted_at IS NOT NULL AS deleted
            FROM cake_order_package p WHERE EXISTS (
                SELECT FROM cake_order_package_import r WHERE r.actor_id=CAST(#{actor} AS uuid) AND r.draft_id=CAST(#{draft} AS uuid)
                AND r.package_id=p.id AND r.version<p.version)
            ORDER BY p.updated_at DESC,p.id
            """)
    List<ChangeRow> importChanges(String actor, String draft);
    @Select("SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('order-package:' || #{key}, 0))")
    int lockCreation(@Param("key") String key);
    @Insert("INSERT INTO cake_order_package(id,name,items,original_amount_cents,member_amount_cents,creation_key,created_at,updated_at) VALUES(CAST(#{id} AS uuid),#{name},CAST(#{items} AS jsonb),#{original},#{member},CAST(#{key} AS uuid),#{now},#{now}) ON CONFLICT (creation_key) DO NOTHING")
    int create(@Param("id") String id, @Param("name") String name, @Param("items") String items, @Param("original") Long original, @Param("member") Long member, @Param("key") String key, @Param("now") Instant now);
    @Update("UPDATE cake_order_package SET name=#{name},items=CAST(#{items} AS jsonb),original_amount_cents=#{original},member_amount_cents=#{member},version=version+1,updated_at=#{now},last_actor_name=#{actorName} WHERE id=CAST(#{id} AS uuid) AND version=#{version} AND deleted_at IS NULL")
    int update(@Param("id") String id, @Param("name") String name, @Param("items") String items, @Param("original") Long original, @Param("member") Long member, @Param("version") long version, @Param("now") Instant now, @Param("actorName") String actorName);
    @Update("UPDATE cake_order_package SET deleted_at=#{now},updated_at=#{now},version=version+1,last_actor_name=#{actorName} WHERE id=CAST(#{id} AS uuid) AND version=#{version} AND deleted_at IS NULL")
    int delete(@Param("id") String id, @Param("version") long version, @Param("now") Instant now, @Param("actorName") String actorName);
    @Select("SELECT i.filename,i.content_type,i.content,i.fingerprint,i.width,i.height FROM cake_order_package_image i JOIN cake_order_package p ON p.id=i.package_id WHERE p.deleted_at IS NULL AND COALESCE(CAST(#{version} AS bigint), p.version) BETWEEN i.introduced_version AND p.version AND octet_length(i.content) BETWEEN 1 AND 5242880 AND i.package_id=CAST(#{p} AS uuid) AND i.item_id=CAST(#{item} AS uuid) AND i.image_id=CAST(#{image} AS uuid)")
    org.xaspire.WuhouCake.order.domain.port.OrderPackages.Image image(@Param("p") String packageId, @Param("item") String itemId, @Param("image") String imageId, @Param("version") Long selectedVersion);
    @Select("SELECT i.filename,i.content_type,i.fingerprint FROM cake_order_package_image i JOIN cake_order_package p ON p.id=i.package_id WHERE p.deleted_at IS NULL AND i.package_id=CAST(#{p} AS uuid) AND i.item_id=CAST(#{item} AS uuid) AND i.image_id=CAST(#{image} AS uuid)")
    org.xaspire.WuhouCake.order.domain.port.OrderPackages.ImageMetadata imageMetadata(@Param("p") String packageId, @Param("item") String itemId, @Param("image") String imageId);
    @Insert("INSERT INTO cake_order_package_image(package_id,item_id,image_id,filename,content_type,content,fingerprint,width,height,introduced_version) VALUES(CAST(#{p} AS uuid),CAST(#{item} AS uuid),CAST(#{id} AS uuid),#{image.filename},#{image.contentType},#{image.content},#{image.fingerprint},#{image.width},#{image.height},(SELECT version FROM cake_order_package WHERE id=CAST(#{p} AS uuid)))")
    void insertImage(@Param("p") String packageId, @Param("item") String itemId, @Param("id") String imageId, @Param("image") org.xaspire.WuhouCake.order.domain.port.OrderPackages.Image image);
    @Delete("DELETE FROM cake_order_package_image i USING cake_order_package p WHERE p.id=CAST(#{p} AS uuid) AND i.package_id=p.id AND (p.deleted_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p.items) entry WHERE entry->>'itemId'=i.item_id::text AND entry->>'imageId'=i.image_id::text))")
    void cleanImages(@Param("p") String packageId);
    @Insert("INSERT INTO cake_order_package_change(id,package_id,actor_id,occurred_at,before_content,after_content) VALUES(CAST(#{id} AS uuid),CAST(#{packageId} AS uuid),CAST(#{actorId} AS uuid),#{now},CAST(#{before} AS jsonb),CAST(#{after} AS jsonb))")
    void recordChange(@Param("id") String id, @Param("packageId") String packageId, @Param("actorId") String actorId,
            @Param("now") Instant now, @Param("before") String before, @Param("after") String after);
}

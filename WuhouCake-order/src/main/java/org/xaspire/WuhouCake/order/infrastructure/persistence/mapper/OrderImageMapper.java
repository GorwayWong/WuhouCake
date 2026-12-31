package org.xaspire.WuhouCake.order.infrastructure.persistence.mapper;

import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.*;

public interface OrderImageMapper {
    record Row(String imageId, String orderId, String itemId, String contentType, String filename, long size,
            int width, int height, String uploadedBy, String uploaderNameSnapshot, Instant uploadedAt, int processingVersion) { }
    record ContentRow(byte[] content) { }
    String COLUMNS = "id::text AS image_id, order_id::text, item_id::text, content_type, filename, size, width, height,"
            + " uploaded_by::text, uploader_name_snapshot, uploaded_at, processing_version";
    @Select("SELECT id::text FROM cake_order WHERE id=CAST(#{id} AS uuid) FOR UPDATE")
    String lockOrder(String id);
    @Select("SELECT deleted_at IS NOT NULL FROM cake_order WHERE id=CAST(#{id} AS uuid)")
    Boolean orderDeleted(String id);
    record UsageRow(int itemCount, int orderCount, long storedBytes) { }
    @Select("""
            SELECT count(*) FILTER (WHERE NOT is_removed AND item_id=CAST(#{itemId} AS uuid)) AS item_count,
                   count(*) FILTER (WHERE NOT is_removed) AS order_count, COALESCE(sum(size), 0) AS stored_bytes
            FROM cake_order_image WHERE order_id=CAST(#{orderId} AS uuid)
            """)
    UsageRow usage(@Param("orderId") String orderId, @Param("itemId") String itemId);
    record UploadRow(String imageId, String fingerprint) { }
    @Select("SELECT image_id::text,fingerprint FROM cake_order_image_upload WHERE order_id=CAST(#{orderId} AS uuid) AND request_id=CAST(#{requestId} AS uuid)")
    UploadRow findUpload(@Param("orderId") String orderId, @Param("requestId") String requestId);
    record ReceiptRow(String requestId, String itemId) { }
    @Select("""
            <script>
            SELECT u.request_id::text, i.item_id::text
            FROM cake_order_image_upload u JOIN cake_order_image i ON i.id=u.image_id AND i.order_id=u.order_id
            WHERE u.order_id=CAST(#{orderId} AS uuid) AND NOT i.is_removed AND i.item_id IS NOT NULL
              AND u.request_id IN
            <foreach collection="ids" item="id" open="(" separator="," close=")">CAST(#{id} AS uuid)</foreach>
            </script>
            """)
    List<ReceiptRow> uploadReceipts(@Param("orderId") String orderId, @Param("ids") List<String> ids);
    @Insert("INSERT INTO cake_order_image_upload(order_id,request_id,image_id,fingerprint) VALUES(CAST(#{orderId} AS uuid),CAST(#{requestId} AS uuid),CAST(#{imageId} AS uuid),#{fingerprint})")
    void recordUpload(@Param("orderId") String orderId, @Param("requestId") String requestId, @Param("imageId") String imageId, @Param("fingerprint") String fingerprint);
    @Insert("INSERT INTO cake_order_image (id, order_id, item_id, content_type, filename, size, width, height, uploaded_by,"
            + " uploader_name_snapshot, uploaded_at, content, processing_version) VALUES (CAST(#{image.imageId} AS uuid), CAST(#{image.orderId} AS uuid),"
            + " CAST(#{image.itemId} AS uuid), #{image.contentType}, #{image.filename}, #{image.size}, #{image.width}, #{image.height},"
            + " CAST(#{image.uploadedBy} AS uuid), #{image.uploaderNameSnapshot}, #{image.uploadedAt}, #{content}, 1)")
    void insert(@Param("image") Row image, @Param("content") byte[] content);
    @Select("""
            <script>
            SELECT id::text FROM cake_order_package WHERE id IN
            <foreach collection="ids" item="id" open="(" separator="," close=")">CAST(#{id} AS uuid)</foreach>
            ORDER BY id FOR SHARE
            </script>
            """)
    List<String> lockPackagesForCopy(@Param("ids") List<String> ids);

    @Select(value = """
            <script>
            INSERT INTO cake_order_image (id, order_id, item_id, content_type, filename, size, width, height,
                uploaded_by, uploader_name_snapshot, uploaded_at, content, processing_version)
            SELECT CAST(#{newImageId} AS uuid), CAST(#{orderId} AS uuid), CAST(#{targetItemId} AS uuid),
                i.content_type, i.filename, octet_length(i.content), i.width, i.height, CAST(#{actorId} AS uuid),
                #{actorName}, #{now}, i.content, 1
            <choose><when test="importId != null">
            FROM cake_order_package_import r JOIN cake_package_snapshot_image_data i USING (package_id,version)
            WHERE r.actor_id=CAST(#{actorId} AS uuid) AND r.import_id=CAST(#{importId} AS uuid)
                AND i.package_id=CAST(#{packageId} AS uuid) AND i.version=#{selectedVersion}
                AND i.item_id=CAST(#{sourceItemId} AS uuid) AND i.image_id=CAST(#{sourceImageId} AS uuid)
            </when><otherwise>
            FROM cake_order_package_image i JOIN cake_order_package p ON p.id=i.package_id
            WHERE p.deleted_at IS NULL AND p.id=CAST(#{packageId} AS uuid)
                AND i.item_id=CAST(#{sourceItemId} AS uuid) AND i.image_id=CAST(#{sourceImageId} AS uuid)
                AND #{selectedVersion} BETWEEN i.introduced_version AND p.version
            </otherwise></choose>
            RETURNING
            """ + COLUMNS + "</script>", affectData = true)
    @Options(flushCache = Options.FlushCachePolicy.TRUE)
    Row copyPackageImage(String orderId, String targetItemId, String newImageId, String packageId,
            String sourceItemId, String sourceImageId, long selectedVersion, String importId, String actorId, String actorName, Instant now);
    @Select("SELECT " + COLUMNS + " FROM cake_order_image WHERE order_id=CAST(#{id} AS uuid) AND NOT is_removed ORDER BY uploaded_at, id")
    List<Row> list(String id);
    @Select("<script>SELECT " + COLUMNS + " FROM cake_order_image WHERE order_id IN "
            + "<foreach collection='ids' item='id' open='(' separator=',' close=')'>CAST(#{id} AS uuid)</foreach>"
            + " AND NOT is_removed ORDER BY uploaded_at, id</script>")
    List<Row> listForOrders(@Param("ids") List<String> ids);
    @Select("SELECT " + COLUMNS + " FROM cake_order_image WHERE order_id=CAST(#{orderId} AS uuid) AND id=CAST(#{imageId} AS uuid) AND NOT is_removed")
    Row find(@Param("orderId") String orderId, @Param("imageId") String imageId);
    @Select("SELECT EXISTS(SELECT 1 FROM cake_order_image WHERE order_id=CAST(#{orderId} AS uuid) AND id=CAST(#{imageId} AS uuid))")
    boolean contains(@Param("orderId") String orderId, @Param("imageId") String imageId);
    @Select("SELECT processing_version FROM cake_order_image WHERE order_id=CAST(#{orderId} AS uuid) AND id=CAST(#{imageId} AS uuid)")
    Integer processingVersion(@Param("orderId") String orderId, @Param("imageId") String imageId);
    @Select("SELECT content FROM cake_order_image WHERE order_id=CAST(#{orderId} AS uuid) AND id=CAST(#{imageId} AS uuid)")
    ContentRow content(@Param("orderId") String orderId, @Param("imageId") String imageId);
    @Update("UPDATE cake_order_image SET is_removed=true WHERE order_id=CAST(#{orderId} AS uuid) AND id=CAST(#{imageId} AS uuid) AND NOT is_removed")
    void remove(@Param("orderId") String orderId, @Param("imageId") String imageId);
}

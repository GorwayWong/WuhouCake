package org.xaspire.WuhouCake.order.infrastructure.persistence.mapper;

import java.time.Instant;
import java.util.List;
import org.apache.ibatis.annotations.*;

public interface OrderActivityMapper {
    record Row(long id, String orderId, String itemId, String type, String content, String details,
            String actorId, String actorNameSnapshot, Instant createdAt, String noteRequestId) { }
    @Insert("INSERT INTO cake_order_activity (order_id, item_id, type, content, details, actor_id, actor_name_snapshot, created_at, item_add_request_id, item_add_fingerprint)"
            + " VALUES (CAST(#{row.orderId} AS uuid), CAST(#{row.itemId} AS uuid), #{row.type}, #{row.content}, CAST(#{row.details} AS jsonb),"
            + " CAST(#{row.actorId} AS uuid), #{row.actorNameSnapshot}, #{row.createdAt}, CAST(#{requestId} AS uuid), #{fingerprint})")
    void appendItemAddition(@Param("row") Row row, @Param("requestId") String requestId, @Param("fingerprint") String fingerprint);
    @Select("SELECT item_add_fingerprint FROM cake_order_activity WHERE order_id=CAST(#{orderId} AS uuid)"
            + " AND actor_id=CAST(#{actorId} AS uuid) AND item_add_request_id=CAST(#{requestId} AS uuid)")
    String itemAdditionFingerprint(@Param("orderId") String orderId, @Param("actorId") String actorId, @Param("requestId") String requestId);

    String COLUMNS = "id, order_id::text, item_id::text, type, content, details::text, actor_id::text, actor_name_snapshot, created_at, note_request_id::text";
    String FILTER = " FROM cake_order_activity WHERE order_id=CAST(#{orderId} AS uuid)"
            + "<if test='itemId != null'> AND item_id=CAST(#{itemId} AS uuid)</if>"
            + "<if test='type != null'> AND type=#{type}</if>";

    @Select(value = "INSERT INTO cake_order_activity (order_id, item_id, type, content, details, actor_id, actor_name_snapshot, created_at, note_request_id)"
            + " VALUES (CAST(#{orderId} AS uuid), CAST(#{itemId} AS uuid), #{type}, #{content}, CAST(#{details} AS jsonb),"
            + " CAST(#{actorId} AS uuid), #{actorNameSnapshot}, #{createdAt}, CAST(#{noteRequestId} AS uuid)) RETURNING id", affectData = true)
    long append(Row row);
    @Select("SELECT " + COLUMNS + " FROM cake_order_activity WHERE order_id=CAST(#{orderId} AS uuid)"
            + " AND actor_id=CAST(#{actorId} AS uuid) AND note_request_id=CAST(#{requestId} AS uuid)")
    Row findNote(@Param("orderId") String orderId, @Param("actorId") String actorId, @Param("requestId") String requestId);
    @Select("SELECT " + COLUMNS + " FROM cake_order_activity WHERE order_id=CAST(#{orderId} AS uuid) AND type='NOTE' AND id=#{noteId}")
    Row findNoteById(@Param("orderId") String orderId, @Param("noteId") long noteId);
    @Select("SELECT id,order_id::text,item_id::text,type,"
            + " CASE WHEN #{preview} AND char_length(content)>1024 THEN left(content,1024)||'…' ELSE content END AS content,"
            + " CASE WHEN #{preview} AND char_length(content)>1024 THEN jsonb_build_object('contentTruncated',true) ELSE details END::text AS details,"
            + " actor_id::text,actor_name_snapshot,created_at,note_request_id::text"
            + " FROM (SELECT *, row_number() OVER (PARTITION BY item_id ORDER BY created_at DESC, id DESC) AS note_rank"
            + " FROM cake_order_activity activity WHERE order_id=CAST(#{orderId} AS uuid) AND type='NOTE'"
            + " AND EXISTS (SELECT 1 FROM cake_order_item item"
            + " WHERE item.id=activity.item_id AND item.order_id=activity.order_id AND NOT item.is_removed)) AS notes"
            + " WHERE note_rank <= 3 ORDER BY created_at DESC, id DESC")
    List<Row> recentItemNotes(@Param("orderId") String orderId, @Param("preview") boolean preview);
    @Select("SELECT " + COLUMNS + " FROM cake_order_activity WHERE order_id=CAST(#{orderId} AS uuid) AND item_id IS NULL"
            + " AND type='NOTE' ORDER BY created_at DESC, id DESC")
    List<Row> orderNotes(String orderId);
    @Select("<script>SELECT " + COLUMNS + " FROM cake_order_activity WHERE order_id IN "
            + "<foreach collection='ids' item='id' open='(' separator=',' close=')'>CAST(#{id} AS uuid)</foreach>"
            + " AND item_id IS NULL AND type='NOTE' ORDER BY created_at DESC, id DESC</script>")
    List<Row> orderNotesForOrders(@Param("ids") List<String> ids);
    @Select("<script>SELECT " + COLUMNS + " FROM (SELECT *, row_number() OVER (PARTITION BY order_id, item_id ORDER BY created_at DESC, id DESC) AS note_rank"
            + " FROM cake_order_activity WHERE order_id IN "
            + "<foreach collection='ids' item='id' open='(' separator=',' close=')'>CAST(#{id} AS uuid)</foreach>"
            + " AND item_id IS NOT NULL AND type='NOTE') AS notes WHERE note_rank &lt;= 3 ORDER BY created_at DESC, id DESC</script>")
    List<Row> recentItemNotesForOrders(@Param("ids") List<String> ids);
    @Select("<script>SELECT " + COLUMNS + FILTER + " ORDER BY created_at DESC, id DESC LIMIT #{size} OFFSET #{offset}</script>")
    List<Row> search(@Param("orderId") String orderId, @Param("itemId") String itemId, @Param("type") String type,
            @Param("size") int size, @Param("offset") long offset);
    @Select("<script>SELECT count(*)" + FILTER + "</script>")
    long count(@Param("orderId") String orderId, @Param("itemId") String itemId, @Param("type") String type);
}

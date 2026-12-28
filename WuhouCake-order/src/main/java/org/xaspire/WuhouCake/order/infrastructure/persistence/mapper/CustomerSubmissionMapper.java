package org.xaspire.WuhouCake.order.infrastructure.persistence.mapper;

import static org.xaspire.WuhouCake.order.infrastructure.persistence.mapper.OrderTimeSql.*;

import java.time.*;
import java.util.List;
import org.apache.ibatis.annotations.*;
import org.xaspire.WuhouCake.order.domain.port.CustomerSubmissions.OrderCandidate;

public interface CustomerSubmissionMapper {
    String COLUMNS = "id::text,entry_id::text,owner_id::text,owner_name,version,status,original::text,reviewed::text,order_id::text,created_at,updated_at";
    record EntryRow(String id, String ownerId, String ownerName, String token, boolean enabled) { }
    record Row(String id, String entryId, String ownerId, String ownerName, long version, String status,
            String original, String reviewed, String orderId, Instant createdAt, Instant updatedAt) { }
    record ActivityRow(long id, String type, String actorType, String actorId, String actorName, String details, Instant createdAt) { }
    record Claim(String id, String fingerprint, int fingerprintVersion) { }
    record DuplicateKey(String id, String phone, LocalDate date) { }
    record DuplicateRow(String kind, String id, long version, String status, String orderNo, String phone,
            LocalDate requestedReceiveDate, Instant requestedReceiveAt, String items, Long totalAmountCents,
            String handledBy, Instant createdAt, String fulfillmentType) { }
    String CONTENT = "COALESCE(s.reviewed->'content',s.original)";
    String CONTENT_PICKUP_AT = "COALESCE((s.reviewed->>'plannedHandoffAt')::timestamptz,(" + CONTENT + "->>'requestedReceiveAt')::timestamptz)";
    String SUBMISSION_PHONE = "regexp_replace(" + CONTENT + "->>'phone','[ ()-]','','g')";
    String SUBMISSION_PICKUP_DATE = "(" + CONTENT_PICKUP_AT + " AT TIME ZONE 'Asia/Shanghai')::date";
    String ORDER_PHONE = "regexp_replace(o.customer_phone,'[ ()-]','','g')";
    @Select("SELECT id::text,owner_id::text,owner_name,token,enabled FROM customer_order_entry WHERE owner_id=CAST(#{owner} AS uuid)")
    EntryRow entryForOwner(String owner);
    @Select("SELECT id::text,owner_id::text,owner_name,token,enabled FROM customer_order_entry WHERE token=#{token}")
    EntryRow entryByToken(String token);
    @Select("SELECT id::text,owner_id::text,owner_name,token,enabled FROM customer_order_entry WHERE token=#{token} FOR SHARE")
    EntryRow lockEntry(String token);
    @Insert("INSERT INTO customer_order_entry(id,owner_id,owner_name,token,enabled) VALUES(CAST(#{id} AS uuid),CAST(#{ownerId} AS uuid),#{ownerName},#{token},#{enabled})"
            + " ON CONFLICT(owner_id) DO UPDATE SET owner_name=EXCLUDED.owner_name,token=EXCLUDED.token,enabled=EXCLUDED.enabled")
    void saveEntry(EntryRow row);
    @Insert("INSERT INTO customer_order_submission(id,entry_id,owner_id,owner_name,request_id,fingerprint,fingerprint_version,original,original_phone,requested_date,status,created_at,updated_at)"
            + " VALUES(CAST(#{id} AS uuid),CAST(#{entryId} AS uuid),CAST(#{ownerId} AS uuid),#{ownerName},CAST(#{requestId} AS uuid),#{fingerprint},2,CAST(#{original} AS jsonb),#{phone},#{date},'PENDING',#{now},#{now})"
            + " ON CONFLICT(entry_id,request_id) DO NOTHING")
    int insert(@Param("id") String id, @Param("entryId") String entryId, @Param("ownerId") String ownerId, @Param("ownerName") String ownerName,
            @Param("requestId") String requestId, @Param("fingerprint") String fingerprint, @Param("original") String original,
            @Param("phone") String phone, @Param("date") LocalDate date, @Param("now") Instant now);
    @Select("SELECT id::text,fingerprint,fingerprint_version FROM customer_order_submission WHERE entry_id=CAST(#{entry} AS uuid) AND request_id=CAST(#{request} AS uuid)")
    Claim claim(@Param("entry") String entry, @Param("request") String request);
    @Select("SELECT " + COLUMNS + " FROM customer_order_submission WHERE id=CAST(#{id} AS uuid) AND status<>'PURGED'") Row find(String id);
    @Select("SELECT " + COLUMNS + " FROM customer_order_submission WHERE id=CAST(#{id} AS uuid) AND status<>'PURGED' FOR UPDATE") Row lock(String id);
    @Select("SELECT " + COLUMNS + " FROM customer_order_submission WHERE order_id=CAST(#{id} AS uuid)") Row byOrder(String id);
    String SEARCH_WHERE = " FROM customer_order_submission WHERE status IN ('PENDING','CONFIRMED')"
            + " AND (#{status}='ALL' OR status=#{status})"
            + " AND (CAST(#{owner} AS uuid) IS NULL OR owner_id=CAST(#{owner} AS uuid))"
            + " AND (#{keyword}='' OR id::text=#{keyword} OR (#{keyword} ~ '^[0-9]+$' AND ("
            + " position(#{keyword} in regexp_replace(original_phone,'[^0-9]','','g'))>0"
            + " OR position(#{keyword} in regexp_replace(COALESCE(reviewed->'content'->>'phone',''),'[^0-9]','','g'))>0)))";
    @Select("SELECT " + COLUMNS + SEARCH_WHERE + " ORDER BY created_at DESC,id DESC LIMIT #{limit} OFFSET #{offset}")
    List<Row> search(@Param("owner") String owner, @Param("status") String status, @Param("keyword") String keyword, @Param("limit") int limit, @Param("offset") long offset);
    @Select("SELECT count(*)" + SEARCH_WHERE)
    long count(@Param("owner") String owner, @Param("status") String status, @Param("keyword") String keyword);
    @Select("SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('customer-submission:' || #{phone} || ':' || #{date}, 0))")
    int lockDuplicateGroup(@Param("phone") String phone, @Param("date") String date);

    @Select("SELECT o.id::text, o.order_no FROM cake_order o WHERE o.deleted_at IS NULL AND o.status<>'CANCELLED'"
            + " AND " + ORDER_PHONE + "=#{phone} AND " + ORDER_PICKUP_DATE + "=#{date}"
            + " ORDER BY o.created_at DESC, o.id DESC")
    List<OrderCandidate> activeOrders(@Param("phone") String phone, @Param("date") LocalDate date);

    @Select("SELECT 'SUBMISSION' AS kind,s.id::text,s.version,s.status,NULL::text AS order_no," + CONTENT + "->>'phone' AS phone,"
            + " (" + CONTENT_PICKUP_AT + " AT TIME ZONE 'Asia/Shanghai')::date AS requested_receive_date,"
            + " " + CONTENT_PICKUP_AT + " AS requested_receive_at,"
            + " (SELECT jsonb_agg(jsonb_build_object('name',item->>'name','quantity',(item->>'quantity')::int) ORDER BY position)::text"
            + " FROM jsonb_array_elements(" + CONTENT + "->'items') WITH ORDINALITY AS products(item,position)) AS items,"
            + " (s.reviewed->>'totalAmountCents')::bigint AS total_amount_cents,"
            + " COALESCE((SELECT actor_name FROM customer_submission_activity WHERE submission_id=s.id AND type='REVIEWED' ORDER BY id DESC LIMIT 1),s.owner_name) AS handled_by,s.created_at,NULL::text AS fulfillment_type"
            + " FROM customer_order_submission s WHERE s.status='PENDING' AND s.id!=CAST(#{id} AS uuid)"
            + " AND " + SUBMISSION_PHONE + "=#{phone} AND " + SUBMISSION_PICKUP_DATE + "=#{date}"
            + " UNION ALL SELECT 'ORDER',o.id::text,o.version,o.status,o.order_no,o.customer_phone," + ORDER_PICKUP_DATE + "," + ORDER_PICKUP_AT + ","
            + " COALESCE((SELECT jsonb_agg(jsonb_build_object('name',name,'quantity',quantity) ORDER BY position NULLS LAST,created_at,id)::text FROM cake_order_item WHERE order_id=o.id AND NOT is_removed),'[]'),"
            + " o.total_amount_cents,COALESCE((SELECT actor_name_snapshot FROM cake_order_activity WHERE order_id=o.id AND type='CREATED' ORDER BY id LIMIT 1),'未记录'),o.created_at,o.fulfillment_type"
            + " FROM cake_order o WHERE o.deleted_at IS NULL AND " + ORDER_PHONE + "=#{phone} AND " + ORDER_PICKUP_DATE + "=#{date}"
            + " ORDER BY created_at DESC,kind,id")
    List<DuplicateRow> duplicates(@Param("id") String id, @Param("phone") String phone, @Param("date") LocalDate date);
    @Select("<script>"
            + " SELECT keys.id::text FROM (VALUES"
            + " <foreach collection='keys' item='key' separator=','>"
            + " (CAST(#{key.id} AS uuid),#{key.phone},CAST(#{key.date} AS date))"
            + " </foreach>) AS keys(id,phone,pickup_date)"
            + " WHERE EXISTS (SELECT 1 FROM customer_order_submission s WHERE s.status='PENDING' AND s.id!=keys.id"
            + " AND " + SUBMISSION_PHONE + "=keys.phone AND " + SUBMISSION_PICKUP_DATE + "=keys.pickup_date)"
            + " OR EXISTS (SELECT 1 FROM cake_order o WHERE o.deleted_at IS NULL AND o.status!='CANCELLED'"
            + " AND " + ORDER_PHONE + "=keys.phone AND " + ORDER_PICKUP_DATE + "=keys.pickup_date)"
            + " </script>")
    List<String> requiringDuplicateAcknowledgement(@Param("keys") List<DuplicateKey> keys);
    @Update("UPDATE customer_order_submission SET reviewed=CAST(#{review} AS jsonb),status=#{status},order_id=CAST(#{orderId} AS uuid),version=version+1,updated_at=#{now}"
            + " WHERE id=CAST(#{id} AS uuid) AND version=#{version} AND status='PENDING'")
    int update(@Param("id") String id, @Param("version") long version, @Param("review") String review, @Param("status") String status, @Param("orderId") String orderId, @Param("now") Instant now);
    @Insert("INSERT INTO customer_submission_activity(submission_id,type,actor_type,actor_id,actor_name,details,created_at)"
            + " VALUES(CAST(#{id} AS uuid),#{type},#{actorType},CAST(#{actorId} AS uuid),#{actorName},CAST(#{details} AS jsonb),#{now})")
    void append(@Param("id") String id, @Param("type") String type, @Param("actorType") String actorType, @Param("actorId") String actorId,
            @Param("actorName") String actorName, @Param("details") String details, @Param("now") Instant now);
    @Select("<script>SELECT id,type,actor_type,actor_id::text,actor_name,details::text,created_at"
            + " FROM customer_submission_activity WHERE submission_id=CAST(#{id} AS uuid)"
            + "<if test='beforeId != null'> AND id &lt; #{beforeId}</if> ORDER BY id DESC LIMIT #{limit}</script>")
    List<ActivityRow> activities(@Param("id") String id, @Param("beforeId") Long beforeId, @Param("limit") int limit);
    @Update("UPDATE cake_order SET source='CUSTOMER_SUBMITTED',source_submission_id=CAST(#{submission} AS uuid) WHERE id=CAST(#{order} AS uuid)")
    void markOrder(@Param("order") String order, @Param("submission") String submission);
}

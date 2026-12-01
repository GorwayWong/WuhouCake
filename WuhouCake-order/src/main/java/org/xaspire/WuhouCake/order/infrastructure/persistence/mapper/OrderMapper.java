package org.xaspire.WuhouCake.order.infrastructure.persistence.mapper;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.apache.ibatis.annotations.*;

public interface OrderMapper {
    record Row(String id, String orderNo, long version, String status, String paymentStatus, String currentStageCode, String customerName,
            String customerPhone, String memberPhone, String buyerName, String fulfillmentType, String deliveryAddress,
            LocalDate requestedReceiveDate, Instant plannedHandoffAt, Instant plannedFinishAt, Long totalAmountCents,
            String createdBy, Instant createdAt, Instant confirmedAt, Instant updatedAt, String creditedEmployeeId,
            String creditedEmployeeNumber, String creditedEmployeeName, Instant requestedReceiveAt, Instant paidAt,
            Instant deletedAt, String deletedBy, String deletedByName, String deletionReason, String orderingMethod, Long originalAmountCents, Long memberAmountCents, String paymentMethod, String pricingMode, String channels) { }
    record ItemRow(String id, String orderId, String name, String productType, int quantity, Long unitPriceCents,
            Long memberPriceCents, String attributes, String productionStatus, String currentStageCode,
            boolean removed, Instant createdAt, Instant updatedAt) { }

    @Select("SELECT nextval('cake_order_no_seq')") long nextNumber();
    String ORDER_COLUMNS = "SELECT id::text, order_no, version, status, payment_status, current_stage_code, customer_name, customer_phone, member_phone, buyer_name,"
            + " fulfillment_type, delivery_address, requested_receive_date, planned_handoff_at, planned_finish_at, total_amount_cents,"
            + " created_by::text, created_at, confirmed_at, updated_at, credited_employee_id::text, credited_employee_number, credited_employee_name, requested_receive_at, paid_at,"
            + " deleted_at, deleted_by::text, deleted_by_name, deletion_reason, ordering_method, original_amount_cents, member_amount_cents, payment_method, pricing_mode, array_to_string(payment_methods, ',') AS channels";
    String SELECT_ORDER = ORDER_COLUMNS + " FROM cake_order WHERE id=CAST(#{id} AS uuid)";
    @Select(SELECT_ORDER)
    Row find(String id);
    @Select("<script>" + ORDER_COLUMNS + " FROM cake_order WHERE id IN "
            + "<foreach collection='ids' item='id' open='(' separator=',' close=')'>CAST(#{id} AS uuid)</foreach></script>")
    List<Row> findAll(@Param("ids") List<String> ids);
    @Select(SELECT_ORDER + " FOR UPDATE")
    Row lock(String id);
    String SELECT_ITEMS = "SELECT id::text, order_id::text, name, product_type, quantity, unit_price_cents, member_price_cents, attributes::text,"
            + " production_status, current_stage_code, is_removed AS removed, created_at, updated_at FROM cake_order_item";
    @Select(SELECT_ITEMS + " WHERE order_id=CAST(#{id} AS uuid) ORDER BY position NULLS LAST, created_at, id")
    List<ItemRow> items(String id);
    @Select("<script>" + SELECT_ITEMS + " WHERE order_id IN "
            + "<foreach collection='ids' item='id' open='(' separator=',' close=')'>CAST(#{id} AS uuid)</foreach>"
            + " ORDER BY order_id, position NULLS LAST, created_at, id</script>")
    List<ItemRow> itemsForOrders(@Param("ids") List<String> ids);
    @Insert("INSERT INTO cake_order (id, order_no, version, status, payment_status, current_stage_code, customer_name, customer_phone, member_phone, buyer_name,"
            + " fulfillment_type, delivery_address, requested_receive_date, planned_handoff_at, planned_finish_at, total_amount_cents,"
            + " created_by, created_at, confirmed_at, updated_at, credited_employee_id, credited_employee_number, credited_employee_name, requested_receive_at, paid_at, ordering_method, original_amount_cents, member_amount_cents, payment_method, pricing_mode, payment_methods) VALUES (CAST(#{id} AS uuid), #{orderNo}, #{version}, #{status}, #{paymentStatus}, #{currentStageCode},"
            + " #{customerName}, #{customerPhone}, #{memberPhone}, #{buyerName}, #{fulfillmentType}, #{deliveryAddress}, #{requestedReceiveDate},"
            + " #{plannedHandoffAt}, #{plannedFinishAt}, #{totalAmountCents}, CAST(#{createdBy} AS uuid), #{createdAt}, #{confirmedAt}, #{updatedAt},"
            + " CAST(#{creditedEmployeeId} AS uuid), #{creditedEmployeeNumber}, #{creditedEmployeeName}, #{requestedReceiveAt}, #{paidAt}, #{orderingMethod}, #{originalAmountCents}, #{memberAmountCents}, #{paymentMethod}, #{pricingMode}, string_to_array(#{channels}, ','))")
    void insert(Row row);
    @Insert("INSERT INTO cake_order_item (id, order_id, name, product_type, quantity, unit_price_cents, member_price_cents, attributes,"
            + " production_status, current_stage_code, is_removed, created_at, updated_at, position) VALUES (CAST(#{row.id} AS uuid), CAST(#{row.orderId} AS uuid),"
            + " #{row.name}, #{row.productType}, #{row.quantity}, #{row.unitPriceCents}, #{row.memberPriceCents}, CAST(#{row.attributes} AS jsonb), #{row.productionStatus},"
            + " #{row.currentStageCode}, #{row.removed}, #{row.createdAt}, #{row.updatedAt}, #{position})")
    void insertItem(@Param("row") ItemRow row, @Param("position") int position);
    @Select("SELECT COALESCE(max(position),0)+1 FROM cake_order_item WHERE order_id=CAST(#{orderId} AS uuid)")
    int nextItemPosition(String orderId);
    @Update("UPDATE cake_order SET version=version+1, updated_at=#{updatedAt} WHERE id=CAST(#{id} AS uuid) AND version=#{expected} AND deleted_at IS NULL")
    int advanceVersion(@Param("id") String id, @Param("expected") long expected, @Param("updatedAt") Instant updatedAt);
    @Update("UPDATE cake_order_item SET name=#{name}, product_type=#{productType}, quantity=#{quantity}, unit_price_cents=#{unitPriceCents},"
            + " member_price_cents=#{memberPriceCents}, attributes=CAST(#{attributes} AS jsonb), production_status=#{productionStatus}, updated_at=#{updatedAt}"
            + " WHERE id=CAST(#{id} AS uuid) AND order_id=CAST(#{orderId} AS uuid) AND NOT is_removed")
    int updateItem(ItemRow row);
    @Update("UPDATE cake_order SET customer_name=#{row.customerName}, customer_phone=#{row.customerPhone}, member_phone=#{row.memberPhone},"
            + " buyer_name=#{row.buyerName}, ordering_method=#{row.orderingMethod}, fulfillment_type=#{row.fulfillmentType}, delivery_address=#{row.deliveryAddress},"
            + " requested_receive_date=#{row.requestedReceiveDate}, requested_receive_at=#{row.requestedReceiveAt}, planned_handoff_at=#{row.plannedHandoffAt}, planned_finish_at=#{row.plannedFinishAt},"
            + " total_amount_cents=#{row.totalAmountCents}, original_amount_cents=#{row.originalAmountCents}, member_amount_cents=#{row.memberAmountCents}, status=#{row.status}, credited_employee_id=CAST(#{row.creditedEmployeeId} AS uuid),"
            + " credited_employee_number=#{row.creditedEmployeeNumber}, credited_employee_name=#{row.creditedEmployeeName}, version=version+1, updated_at=#{row.updatedAt}"
            + " WHERE id=CAST(#{row.id} AS uuid) AND version=#{expected} AND deleted_at IS NULL")
    int updateInformation(@Param("row") Row row, @Param("expected") long expected);
    @Update("UPDATE cake_order_item SET is_removed=true, updated_at=#{updatedAt}"
            + " WHERE id=CAST(#{id} AS uuid) AND order_id=CAST(#{orderId} AS uuid) AND NOT is_removed")
    int removeItem(@Param("orderId") String orderId, @Param("id") String id, @Param("updatedAt") Instant updatedAt);
    @Update("UPDATE cake_order SET payment_status=#{paymentStatus}, paid_at=#{paidAt}, payment_method=#{paymentMethod}, payment_methods=string_to_array(#{channels}, ','), version=version+1, updated_at=#{updatedAt}"
            + " WHERE id=CAST(#{id} AS uuid) AND version=#{expected} AND deleted_at IS NULL")
    int updatePaymentStatus(@Param("id") String id, @Param("expected") long expected, @Param("paymentStatus") String paymentStatus,
            @Param("updatedAt") Instant updatedAt, @Param("paidAt") Instant paidAt, @Param("paymentMethod") String paymentMethod, @Param("channels") String channels);
    @Update("UPDATE cake_order SET status=#{row.status}, current_stage_code=#{row.currentStageCode},"
            + " total_amount_cents=#{row.totalAmountCents}, original_amount_cents=#{row.originalAmountCents}, member_amount_cents=#{row.memberAmountCents},"
            + " version=version+1, updated_at=#{row.updatedAt} WHERE id=CAST(#{row.id} AS uuid) AND version=#{expected} AND deleted_at IS NULL")
    int updateItems(@Param("row") Row row, @Param("expected") long expected);
    @Update("UPDATE cake_order SET status=#{status}, current_stage_code=#{currentStageCode}, version=version+1, updated_at=#{updatedAt}"
            + " WHERE id=CAST(#{id} AS uuid) AND version=#{expected} AND deleted_at IS NULL")
    int updateProduction(@Param("id") String id, @Param("expected") long expected, @Param("status") String status,
            @Param("currentStageCode") String currentStageCode, @Param("updatedAt") Instant updatedAt);
    @Update("UPDATE cake_order SET status=#{status}, version=version+1, updated_at=#{updatedAt}"
            + " WHERE id=CAST(#{id} AS uuid) AND version=#{expected} AND deleted_at IS NULL")
    int updateStatus(@Param("id") String id, @Param("expected") long expected, @Param("status") String status, @Param("updatedAt") Instant updatedAt);
    @Update("UPDATE cake_order_item SET production_status=#{productionStatus}, updated_at=#{updatedAt}"
            + " WHERE id=CAST(#{id} AS uuid) AND order_id=CAST(#{orderId} AS uuid) AND NOT is_removed")
    int updateItemProduction(ItemRow row);
    @Select("SELECT version FROM cake_order WHERE id=CAST(#{id} AS uuid) AND version=#{expected} AND deleted_at IS NULL FOR SHARE")
    Long lockedVersion(@Param("id") String id, @Param("expected") long expected);
    @Update("UPDATE cake_order SET deleted_at=#{row.deletedAt}, deleted_by=CAST(#{row.deletedBy} AS uuid),"
            + " deleted_by_name=#{row.deletedByName}, deletion_reason=#{row.deletionReason}, version=version+1, updated_at=#{row.updatedAt}"
            + " WHERE id=CAST(#{row.id} AS uuid) AND version=#{expected} AND deleted_at IS NULL")
    int delete(@Param("row") Row row, @Param("expected") long expected);
    @Insert("INSERT INTO cake_order_deletion_audit(order_id,order_no,deleted_at,deleted_by)"
            + " VALUES(CAST(#{id} AS uuid),#{orderNo},#{deletedAt},CAST(#{deletedBy} AS uuid))"
            + " ON CONFLICT(order_id) DO UPDATE SET deleted_at=EXCLUDED.deleted_at,deleted_by=EXCLUDED.deleted_by,purged_at=NULL")
    void auditDeletion(Row row);

    @Update("UPDATE cake_order SET deleted_at=NULL,deleted_by=NULL,deleted_by_name=NULL,deletion_reason=NULL,"
            + " version=version+1,updated_at=#{updatedAt} WHERE id=CAST(#{id} AS uuid) AND version=#{expected} AND deleted_at IS NOT NULL")
    int restore(@Param("id") String id, @Param("expected") long expected, @Param("updatedAt") Instant updatedAt);
}

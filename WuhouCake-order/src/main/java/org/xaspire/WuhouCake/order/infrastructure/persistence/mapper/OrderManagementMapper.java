package org.xaspire.WuhouCake.order.infrastructure.persistence.mapper;

import static org.xaspire.WuhouCake.order.infrastructure.persistence.mapper.OrderTimeSql.*;

import java.util.List;
import org.apache.ibatis.annotations.*;
import org.xaspire.WuhouCake.order.domain.port.OrderManagementQueries.*;

public interface OrderManagementMapper {
    @Select("<script>WITH matching AS (SELECT o.id::text AS order_id, o.order_no, " + ORDER_PICKUP_DATE + " AS receive_date"
            + " FROM cake_order o WHERE o.deleted_at IS NULL AND <choose>"
            + "<when test=\"issue == 'COMPLETED_UNPAID'\">o.status='COMPLETED' AND o.payment_status='UNPAID'</when>"
            + "<when test=\"issue == 'MISSING_AMOUNT'\">o.status='COMPLETED' AND o.total_amount_cents IS NULL</when>"
            + "<when test=\"issue == 'CANCELLED_PAID'\">o.status='CANCELLED' AND o.payment_status='PAID'</when>"
            + "<when test=\"issue == 'OVERDUE_UNPAID'\">o.status='COMPLETED' AND o.payment_status='UNPAID' AND "
            + ORDER_PICKUP_DATE + " &lt; (now() AT TIME ZONE 'Asia/Shanghai')::date - 7</when>"
            + "<when test=\"issue == 'EARLY_DATE'\">" + ORDER_PICKUP_DATE + " &lt; (o.created_at AT TIME ZONE 'Asia/Shanghai')::date</when>"
            + "<otherwise>FALSE</otherwise></choose>)"
            + " SELECT p.order_id,p.order_no,p.receive_date,t.total FROM (SELECT count(*) AS total FROM matching) t"
            + " LEFT JOIN (SELECT * FROM matching ORDER BY receive_date,order_id LIMIT 20 OFFSET #{offset}) p ON TRUE"
            + " ORDER BY p.receive_date,p.order_id</script>")
    List<ReviewRow> review(@Param("issue") String issue, @Param("offset") long offset);

    String ITEM_MATCH = "<if test='filter.size != null'> AND upper(i.product_type)='CAKE' AND cake_size_text(i.attributes)=#{filter.size}</if>"
            + "<if test='filter.productName != null'> AND position(#{filter.productName} IN i.name)&gt;0</if>";
    String AMOUNTS = "COALESCE(sum(o.total_amount_cents),0)::text AS total_amount_cents,"
            + " COALESCE(sum(o.total_amount_cents) FILTER (WHERE o.payment_status='PAID'),0)::text AS paid_amount_cents,"
            + " COALESCE(sum(o.total_amount_cents) FILTER (WHERE o.payment_status='UNPAID'),0)::text AS unpaid_amount_cents,"
            + " count(*) FILTER (WHERE o.total_amount_cents IS NULL) AS missing_amount_orders";
    String ITEM_DESCRIPTION = "i.name || ' ×' || i.quantity || CASE WHEN i.attributes->>'size' IS NULL THEN '' ELSE '（' || (i.attributes->>'size') || '）' END";
    String ITEM_SEPARATOR = "'、'";
    String SOURCE_START = " FROM cake_order o LEFT JOIN LATERAL (SELECT COALESCE(sum(i.quantity),0) AS quantity,"
            + " COALESCE(sum(i.quantity) FILTER (WHERE upper(i.product_type)='CAKE'),0) AS cakes,"
            + " COALESCE(sum(i.quantity) FILTER (WHERE upper(i.product_type)='CAKE' AND cake_size_text(i.attributes) IS NULL),0) AS unknown_size,";
    String SOURCE_END = " FROM cake_order_item i WHERE i.order_id=o.id AND NOT i.is_removed"
            + ITEM_MATCH + ") p ON TRUE WHERE "
            + "<choose><when test='filter.deleted'>o.deleted_at IS NOT NULL AND o.deleted_at &gt;= (CAST(#{filter.from} AS date)::timestamp AT TIME ZONE 'Asia/Shanghai') AND o.deleted_at &lt; (CAST(#{filter.to} AS date)::timestamp AT TIME ZONE 'Asia/Shanghai')</when>"
            + "<otherwise>o.deleted_at IS NULL</otherwise></choose> AND "
            + "<choose><when test='filter.deleted or filter.allUnpaid'>1=1</when><when test='filter.dateBasis == \"CREATED\"'>o.created_at &gt;= (CAST(#{filter.from} AS date)::timestamp AT TIME ZONE 'Asia/Shanghai') AND o.created_at &lt; (CAST(#{filter.to} AS date)::timestamp AT TIME ZONE 'Asia/Shanghai')</when>"
            + "<otherwise>" + ORDER_PICKUP_DATE + " &gt;= #{filter.from} AND " + ORDER_PICKUP_DATE + " &lt; #{filter.to}</otherwise></choose>"
            + "<choose><when test='filter.status == &quot;DELIVERY_VIEW&quot;'> AND " + OrderQueryMapper.DELIVERY_MATCH + "</when>"
            + "<when test='filter.status != null'> AND o.status=#{filter.status}</when></choose>"
            + "<if test='filter.status == null and !filter.includeCancelled'> AND o.status&lt;&gt;'CANCELLED'</if>"
            + "<if test='filter.hasWorkNotes'> AND EXISTS (SELECT 1 FROM cake_order_activity a WHERE a.order_id=o.id AND a.type='NOTE')</if>"
            + "<if test='filter.paymentMethod != null'> AND (#{filter.paymentMethod}=ANY(o.payment_methods) OR (cardinality(o.payment_methods)=0 AND COALESCE(o.payment_method,CASE WHEN o.payment_status='PAID' THEN 'UNKNOWN' ELSE 'UNPAID' END)=#{filter.paymentMethod}))</if>"
            + "<if test='filter.paymentStatus != null'> AND o.payment_status=#{filter.paymentStatus}</if>"
            + "<if test='filter.fulfillmentType != null'> AND o.fulfillment_type=#{filter.fulfillmentType}</if>"
            + "<if test='filter.orderingMethod != null'> AND regexp_replace(o.ordering_method,'^[[:space:]]+|[[:space:]]+$','','g')=#{filter.orderingMethod}</if>"
            + "<if test='filter.creditedEmployeeId != null'> AND o.credited_employee_id=CAST(#{filter.creditedEmployeeId} AS uuid)</if>"
            + "<if test='filter.unassigned'> AND o.credited_employee_id IS NULL</if>"
            + "<if test='filter.size != null or filter.productName != null'> AND p.quantity&gt;0</if>"
            + "<if test='filter.keyword != null'> AND (position(#{filter.keyword} IN o.order_no)&gt;0 OR position(#{filter.keyword} IN o.customer_phone)&gt;0 OR position(#{filter.keyword} IN COALESCE(o.customer_name,''))&gt;0)</if>";
    String SOURCE = SOURCE_START + " string_agg(" + ITEM_DESCRIPTION + "," + ITEM_SEPARATOR
            + " ORDER BY i.position NULLS LAST,i.created_at,i.id) AS products" + SOURCE_END;
    @Select("<script>SELECT o.id::text AS order_id,o.order_no," + ORDER_PICKUP_DATE + " AS receive_date,o.status,o.payment_status,o.fulfillment_type,"
            + " o.customer_phone AS phone,o.customer_name,o.credited_employee_number AS employee_number,o.credited_employee_name AS employee_name,"
            + " o.created_by::text,o.total_amount_cents,p.quantity AS matching_quantity,p.cakes AS cake_quantity,p.products,"
            + " (SELECT COALESCE(jsonb_agg(DISTINCT upper(COALESCE(category.product_type,'')) ORDER BY upper(COALESCE(category.product_type,''))),'[]'::jsonb)::text"
            + " FROM cake_order_item category WHERE category.order_id=o.id AND NOT category.is_removed) AS product_types,"
            + " o.payment_method,array_to_string(o.payment_methods, ',') AS channels,o.ordering_method" + SOURCE
            + "<choose><when test='filter.allUnpaid'> ORDER BY o.created_at ASC,o.order_no ASC,o.id ASC</when><otherwise> ORDER BY " + ORDER_PICKUP_DATE + "," + ORDER_PICKUP_AT + ",o.order_no,o.id</otherwise></choose> LIMIT #{limit} OFFSET #{offset}</script>")
    List<Row> search(@Param("filter") Filter filter, @Param("limit") int limit, @Param("offset") long offset);
    @Select("<script>SELECT count(*)" + SOURCE + "</script>")
    long count(@Param("filter") Filter filter);
    @Select("<script>SELECT count(*) AS order_count,COALESCE(sum(p.quantity),0) AS matching_quantity,COALESCE(sum(p.cakes),0) AS cake_quantity,"
            + " COALESCE(sum(p.unknown_size),0) AS unclassified_cake_quantity," + AMOUNTS + SOURCE + "</script>")
    Totals totals(@Param("filter") Filter filter);
    @Select("<script>SELECT cake_size_text(i.attributes) AS size,count(DISTINCT selected.id) AS order_count,sum(i.quantity) AS cake_quantity"
            + " FROM (SELECT o.id" + SOURCE + ") selected JOIN cake_order_item i ON i.order_id=selected.id"
            + " WHERE NOT i.is_removed AND upper(i.product_type)='CAKE'" + ITEM_MATCH
            + " GROUP BY cake_size_text(i.attributes) ORDER BY cake_size_text(i.attributes) NULLS LAST</script>")
    List<SizeSummary> sizes(@Param("filter") Filter filter);
    @Select("<script>SELECT o.credited_employee_id::text AS employee_id,"
            + " (array_agg(o.credited_employee_number ORDER BY o.created_at DESC,o.id))[1] AS employee_number,"
            + " (array_agg(o.credited_employee_name ORDER BY o.created_at DESC,o.id))[1] AS employee_name,"
            + " count(*) AS order_count,COALESCE(sum(p.quantity),0) AS matching_quantity,COALESCE(sum(p.cakes),0) AS cake_quantity,"
            + AMOUNTS + SOURCE + " GROUP BY o.credited_employee_id ORDER BY employee_number NULLS LAST,o.credited_employee_id</script>")
    List<EmployeeSummary> employees(@Param("filter") Filter filter);
    // Match Java String.isBlank() so discarded historical specifications consume no report budget or JDBC payload.
    String JAVA_WHITESPACE = "U&amp;'\\0009\\000A\\000B\\000C\\000D\\001C\\001D\\001E\\001F\\0020\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2008\\2009\\200A\\2028\\2029\\205F\\3000'";
    String REPORT_PRODUCT_COLUMNS = "SELECT selected.order_no,i.name,i.product_type,i.quantity::bigint AS quantity,cake_size_text(i.attributes) AS size,"
            + " CASE WHEN upper(i.product_type)='CAKE' THEN COALESCE(NULLIF(regexp_replace(i.attributes->>'flavor','^[[:space:]]+|[[:space:]]+$','','g'),''),'原味奶油') ELSE i.attributes->>'flavor' END AS flavor,"
            + " CASE WHEN upper(i.product_type)='CAKE' THEN COALESCE(NULLIF(regexp_replace(i.attributes->>'base','^[[:space:]]+|[[:space:]]+$','','g'),''),'原味') ELSE i.attributes->>'base' END AS base,"
            + " CASE WHEN upper(i.product_type)='CAKE' THEN COALESCE(NULLIF(regexp_replace(i.attributes->>'filling','^[[:space:]]+|[[:space:]]+$','','g'),''),'芒果') ELSE i.attributes->>'filling' END AS filling,"
            + " i.attributes->>'message' AS message,i.attributes->>'requirements' AS requirements,"
            + " CASE WHEN btrim(i.attributes->>'specification'," + JAVA_WHITESPACE + ")!='' THEN i.attributes->>'specification' END AS specification,"
            + " i.unit_price_cents,i.member_price_cents";
    String REPORT_PRODUCT_SOURCE = " FROM (SELECT o.id,o.order_no," + ORDER_PICKUP_DATE + " AS requested_receive_date" + SOURCE
            + ") selected JOIN cake_order_item i ON i.order_id=selected.id WHERE NOT i.is_removed" + ITEM_MATCH;
    @Select("<script>SELECT COALESCE(sum(p.text_bytes),0)" + SOURCE_START
            + " COALESCE(sum(octet_length(convert_to(" + ITEM_DESCRIPTION + ",'UTF8'))),0)"
            + " + GREATEST(count(*)-1,0) * octet_length(convert_to(" + ITEM_SEPARATOR + ",'UTF8')) AS text_bytes" + SOURCE_END + "</script>")
    long reportOrderTextBytes(@Param("filter") Filter filter);
    // Multiplication by the scale-2 numeric literal matches BigDecimal.valueOf(cents, 2).toPlainString().
    @Select("<script>SELECT count(*) AS product_count,COALESCE(sum("
            + " COALESCE(octet_length(convert_to(name,'UTF8')),0) + COALESCE(octet_length(convert_to(size,'UTF8')),0)"
            + " + COALESCE(octet_length(convert_to(flavor,'UTF8')),0) + COALESCE(octet_length(convert_to(base,'UTF8')),0)"
            + " + COALESCE(octet_length(convert_to(filling,'UTF8')),0) + COALESCE(octet_length(convert_to(message,'UTF8')),0)"
            + " + COALESCE(octet_length(convert_to(requirements,'UTF8')),0) + COALESCE(octet_length(convert_to(specification,'UTF8')),0)"
            + " + octet_length(convert_to(concat_ws(chr(10),CASE WHEN specification IS NOT NULL THEN '' END,"
            + " CASE WHEN unit_price_cents IS NOT NULL THEN '原商品单价：' || (unit_price_cents * 0.01)::text || ' 元（仅供参考）' END,"
            + " CASE WHEN member_price_cents IS NOT NULL THEN '原会员单价：' || (member_price_cents * 0.01)::text || ' 元（仅供参考）' END),'UTF8'))),0) AS text_bytes"
            + " FROM (" + REPORT_PRODUCT_COLUMNS + REPORT_PRODUCT_SOURCE + " LIMIT #{limit}) details</script>")
    ReportProductBudget reportProductBudget(@Param("filter") Filter filter, @Param("limit") int limit);
    @Select("<script>" + REPORT_PRODUCT_COLUMNS + REPORT_PRODUCT_SOURCE
            + " ORDER BY selected.requested_receive_date,selected.order_no,i.position NULLS LAST,i.created_at,i.id LIMIT #{limit}</script>")
    List<ProductRow> products(@Param("filter") Filter filter, @Param("limit") int limit);
}

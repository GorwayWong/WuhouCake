package org.xaspire.WuhouCake.order.infrastructure.persistence.mapper;

import java.util.List;
import org.apache.ibatis.annotations.*;
import org.xaspire.WuhouCake.order.domain.port.OrderInbox;

public interface OrderInboxMapper extends OrderInbox {
    String FILTER = " WHERE account_id=CAST(#{account} AS uuid) AND category=#{category}";
    @Insert("""
        INSERT INTO order_inbox(account_id,order_id,order_no,category,change_type,version)
        VALUES(CAST(#{account} AS uuid),CAST(#{orderId} AS uuid),#{orderNo},#{category},#{changeType},#{version})
        ON CONFLICT(account_id,category,order_id) DO UPDATE SET change_type=excluded.change_type,
          version=excluded.version, received_at=clock_timestamp(), written_by=pg_current_xact_id()
        WHERE order_inbox.version < excluded.version
        """)
    void put(String account,String orderId,String orderNo,String category,String changeType,long version);
    @Select("SELECT count(*) FROM order_inbox" + FILTER)
    long count(String account,String category);
    @Select("""
        SELECT n.order_id::text,n.order_no,n.change_type,n.version,n.received_at,o.deleted_at IS NOT NULL AS deleted,
               item.name AS order_name,item.size
        FROM order_inbox n JOIN cake_order o ON o.id=n.order_id
        LEFT JOIN LATERAL (
            SELECT i.name,CASE WHEN upper(btrim(i.product_type))='CAKE' THEN cake_size_text(i.attributes) END AS size
            FROM cake_order_item i WHERE i.order_id=n.order_id AND NOT i.is_removed AND btrim(i.name) != ''
            ORDER BY CASE WHEN upper(btrim(i.product_type))='CAKE' THEN 0 ELSE 1 END,i.position NULLS LAST,i.created_at,i.id
            LIMIT 1
        ) item ON o.deleted_at IS NULL OR #{canReadDeleted}
        WHERE n.account_id=CAST(#{account} AS uuid) AND n.category=#{category}
        ORDER BY n.received_at DESC,n.order_id LIMIT 20 OFFSET #{offset}
        """)
    List<Entry> entries(String account,String category,long offset,boolean canReadDeleted);
    @Select("SELECT pg_current_snapshot()::text")
    String snapshot();
    @Delete("DELETE FROM order_inbox" + FILTER + " AND pg_visible_in_snapshot(written_by, CAST(#{snapshot} AS pg_snapshot))")
    int clear(String account,String category,String snapshot);
    @Delete("DELETE FROM order_inbox" + FILTER + " AND order_id=CAST(#{orderId} AS uuid) AND version=#{version}")
    int dismiss(String account,String category,String orderId,long version);
}

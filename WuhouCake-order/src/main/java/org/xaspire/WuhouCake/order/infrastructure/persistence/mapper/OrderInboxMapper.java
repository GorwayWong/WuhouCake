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
    @Select("SELECT order_id::text,order_no,change_type,version,received_at, EXISTS (SELECT 1 FROM cake_order o WHERE o.id=order_inbox.order_id AND o.deleted_at IS NOT NULL) AS deleted FROM order_inbox" + FILTER
          + " ORDER BY received_at DESC, order_id LIMIT 20 OFFSET #{offset}")
    List<Entry> entries(String account,String category,long offset);
    @Select("SELECT pg_current_snapshot()::text")
    String snapshot();
    @Delete("DELETE FROM order_inbox" + FILTER + " AND pg_visible_in_snapshot(written_by, CAST(#{snapshot} AS pg_snapshot))")
    int clear(String account,String category,String snapshot);
    @Delete("DELETE FROM order_inbox" + FILTER + " AND order_id=CAST(#{orderId} AS uuid) AND version=#{version}")
    int dismiss(String account,String category,String orderId,long version);
}

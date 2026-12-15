package org.xaspire.WuhouCake.order.domain.port;

import java.time.Instant;
import java.util.List;

public interface OrderInbox {
    record Entry(String orderId, String orderNo, String changeType, long version, Instant receivedAt, boolean deleted, String orderName, String size) { }
    void put(String account, String orderId, String orderNo, String category, String changeType, long version);
    long count(String account, String category);
    List<Entry> entries(String account, String category, long offset, boolean canReadDeleted);
    List<String> purgeExpired(int limit);
    boolean hasExpired();
    String snapshot();
    int clear(String account, String category, String snapshot);
    int dismiss(String account, String category, String orderId, long version);
}

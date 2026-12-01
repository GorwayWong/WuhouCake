package org.xaspire.WuhouCake.order.application.event;

import java.util.UUID;

public record OrderNotice(UUID orderId, String orderNo, OrderChanged.Type type, long version, UUID actor) {
    public record Read(UUID accountId) { }
}

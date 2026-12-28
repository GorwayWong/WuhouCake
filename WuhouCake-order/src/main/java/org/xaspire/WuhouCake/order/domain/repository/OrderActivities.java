package org.xaspire.WuhouCake.order.domain.repository;

import java.util.List;
import java.util.UUID;
import org.xaspire.WuhouCake.order.domain.model.entity.OrderActivity;

public interface OrderActivities {
    OrderActivity append(OrderActivity activity);
    OrderActivity appendNote(OrderActivity activity, UUID requestId);
    void appendItemAddition(OrderActivity activity, UUID requestId, String fingerprint);
    String itemAdditionFingerprint(UUID orderId, UUID actorId, UUID requestId);
    OrderActivity findNote(UUID orderId, UUID actorId, UUID requestId);
    OrderActivity findNoteById(UUID orderId, long noteId);
    List<OrderActivity> recentItemNotePreviews(UUID orderId);
    List<OrderActivity> recentItemNotes(UUID orderId);
    List<OrderActivity> recentItemNotesForOrders(List<UUID> ids);
    List<OrderActivity> search(UUID orderId, UUID itemId, String type, int size, long offset);
    long count(UUID orderId, UUID itemId, String type);
}

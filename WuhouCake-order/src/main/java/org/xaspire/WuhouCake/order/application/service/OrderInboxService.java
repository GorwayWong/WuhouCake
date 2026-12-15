package org.xaspire.WuhouCake.order.application.service;

import static org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission.ORDER_DELETED_READ;

import java.util.List;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.transaction.annotation.*;
import org.xaspire.WuhouCake.identity.api.facade.IdentityFacade;
import org.xaspire.WuhouCake.order.application.event.*;
import org.xaspire.WuhouCake.order.domain.port.OrderInbox;


public class OrderInboxService {
    private final OrderInbox inbox;
    private final IdentityFacade identity;
    private final ApplicationEventPublisher events;
    public OrderInboxService(OrderInbox inbox, IdentityFacade identity, ApplicationEventPublisher events) {
        this.inbox = inbox;
        this.identity = identity;
        this.events = events;
    }
    @EventListener
    @Transactional(propagation = Propagation.MANDATORY)
    public void deliver(OrderNotice notice) {
        var category = notice.type() == OrderChanged.Type.CREATED ? Category.CREATED : Category.STATUS;
        for (var recipient : identity.orderNotificationRecipients()) {
            if (!recipient.equals(notice.actor()))
                inbox.put(recipient.toString(), notice.orderId().toString(), notice.orderNo(), category.name(), notice.type().name(), notice.version());
        }
    }
    public static final int CLEANUP_BATCH = 500;

    @Transactional(propagation = Propagation.REQUIRES_NEW, timeout = 10)
    public int purgeExpired() {
        var removed = inbox.purgeExpired(CLEANUP_BATCH);
        removed.stream().distinct().map(UUID::fromString).forEach(id -> events.publishEvent(new OrderNotice.Read(id)));
        return removed.size();
    }
    @Transactional(propagation = Propagation.REQUIRES_NEW, readOnly = true, timeout = 10)
    public boolean hasExpired() { return inbox.hasExpired(); }
    public enum Category { CREATED, STATUS }
    public record View(long created, long status, String snapshot, List<OrderInbox.Entry> entries) { }
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public View list(Category category, int page) {
        var me = identity.me();
        var account = me.accountId().toString();
        return new View(inbox.count(account,"CREATED"), inbox.count(account,"STATUS"), inbox.snapshot(),
                inbox.entries(account, category.name(), (page - 1L) * 20, me.access().allows(ORDER_DELETED_READ)));
    }
    @Transactional
    public void read(Category category, UUID orderId, long version, String snapshot) {
        var account = identity.me().accountId();
        int changed = orderId == null ? inbox.clear(account.toString(), category.name(), snapshot)
                : inbox.dismiss(account.toString(), category.name(), orderId.toString(), version);
        if (changed > 0) events.publishEvent(new OrderNotice.Read(account));
    }
}

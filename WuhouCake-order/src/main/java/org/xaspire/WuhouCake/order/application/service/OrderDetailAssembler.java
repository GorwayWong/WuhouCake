package org.xaspire.WuhouCake.order.application.service;

import java.util.*;
import org.xaspire.WuhouCake.order.api.command.OrderCommands;
import org.xaspire.WuhouCake.order.api.dto.OrderViews;
import org.xaspire.WuhouCake.order.domain.model.aggregate.Order;
import org.xaspire.WuhouCake.order.domain.model.entity.OrderActivity;

final class OrderDetailAssembler {
    private OrderDetailAssembler() { }

    static OrderViews.Activity activity(OrderActivity activity) {
        return new OrderViews.Activity(activity.id(), activity.orderId(), activity.itemId(), activity.type(), activity.content(), activity.details(),
                activity.actorId(), activity.actorNameSnapshot(), activity.createdAt());
    }
    static OrderViews.Detail detail(Order order, List<OrderActivity> notes) {
        var byItem = new HashMap<UUID, List<OrderViews.Activity>>();
        for (var note : notes) byItem.computeIfAbsent(note.itemId(), ignored -> new ArrayList<>()).add(activity(note));
        var items = order.activeItems().stream().map(item -> new OrderViews.Item(item.itemId(), item.name(), item.productType(), item.quantity(),
                item.unitPriceCents(), item.memberPriceCents(), item.attributes(), item.productionStatus(), item.currentStageCode(),
                item.createdAt(), item.updatedAt(), byItem.getOrDefault(item.itemId(), List.of()))).toList();
        var customer = order.customer(); var fulfillment = order.fulfillment();
        return new OrderViews.Detail(order.id(), order.orderNo(), order.version(), order.status(), order.paymentStatus(), order.currentStageCode(),
                new OrderCommands.Customer(customer.customerName(), customer.phone(), customer.memberPhone(), customer.buyerName()),
                new OrderCommands.Fulfillment(fulfillment.type().name(), fulfillment.address(), fulfillment.requestedReceiveDate(), fulfillment.plannedHandoffAt(), fulfillment.plannedFinishAt(), fulfillment.requestedReceiveAt()),
                order.totalAmountCents(), order.createdBy(), order.createdAt(), order.confirmedAt(), order.updatedAt(), items,
                order.creditedEmployee() == null ? null : new OrderViews.Employee(order.creditedEmployee().accountId(),
                        order.creditedEmployee().employeeNumber(), order.creditedEmployee().nickname()), order.paidAt(),
                order.deletion() == null ? null : new OrderViews.Deletion(order.deletion().deletedAt(), order.deletion().deletedBy(),
                        order.deletion().employeeName(), order.deletion().reason(), null), order.orderingMethod(), order.originalAmountCents(), order.memberAmountCents(), order.paymentMethods().size() > 1 ? "多种支付方式（请刷新查看）" : order.paymentMethod(),
                order.pricingMode(), order.paymentMethods());
    }
}

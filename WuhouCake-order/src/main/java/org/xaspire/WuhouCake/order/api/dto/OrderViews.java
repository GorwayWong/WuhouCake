package org.xaspire.WuhouCake.order.api.dto;

import java.time.Instant;
import java.util.*;
import org.xaspire.WuhouCake.order.api.command.OrderCommands.Customer;
import org.xaspire.WuhouCake.order.api.command.OrderCommands.Fulfillment;

public final class OrderViews {
    private OrderViews() { }

    public record AdditionReceipt(boolean added, boolean canRetry, long version, String orderNo) { }

    public record Detail(UUID orderId, String orderNo, long version, String status, String paymentStatus, String currentStageCode,
            Customer customer, Fulfillment fulfillment, Long totalAmountCents, UUID createdBy,
            Instant createdAt, Instant confirmedAt, Instant updatedAt, List<Item> items, Employee creditedEmployee, Instant paidAt, Deletion deletion, String orderingMethod, Long originalAmountCents, Long memberAmountCents, String paymentMethod, String pricingMode, List<String> paymentMethods) {
        public Detail(UUID orderId, String orderNo, long version, String status, String paymentStatus, String currentStageCode,
                Customer customer, Fulfillment fulfillment, Long totalAmountCents, UUID createdBy,
                Instant createdAt, Instant confirmedAt, Instant updatedAt, List<Item> items, Employee creditedEmployee, Instant paidAt, Deletion deletion, String orderingMethod) {
            this(orderId, orderNo, version, status, paymentStatus, currentStageCode, customer, fulfillment, totalAmountCents,
                    createdBy, createdAt, confirmedAt, updatedAt, items, creditedEmployee, paidAt, deletion, orderingMethod, null, null, null, "MANUAL", null);
        }
        public Detail(UUID orderId, String orderNo, long version, String status, String paymentStatus, String currentStageCode,
                Customer customer, Fulfillment fulfillment, Long totalAmountCents, UUID createdBy,
                Instant createdAt, Instant confirmedAt, Instant updatedAt, List<Item> items, Employee creditedEmployee, Instant paidAt, Deletion deletion) {
            this(orderId, orderNo, version, status, paymentStatus, currentStageCode, customer, fulfillment, totalAmountCents,
                    createdBy, createdAt, confirmedAt, updatedAt, items, creditedEmployee, paidAt, deletion, null);
        }
        public Detail(UUID orderId, String orderNo, long version, String status, String paymentStatus, String currentStageCode,
                Customer customer, Fulfillment fulfillment, Long totalAmountCents, UUID createdBy,
                Instant createdAt, Instant confirmedAt, Instant updatedAt, List<Item> items, Employee creditedEmployee, Instant paidAt) {
            this(orderId, orderNo, version, status, paymentStatus, currentStageCode, customer, fulfillment, totalAmountCents,
                    createdBy, createdAt, confirmedAt, updatedAt, items, creditedEmployee, paidAt, null);
        }
        public Detail(UUID orderId, String orderNo, long version, String status, String paymentStatus, String currentStageCode,
                Customer customer, Fulfillment fulfillment, Long totalAmountCents, UUID createdBy,
                Instant createdAt, Instant confirmedAt, Instant updatedAt, List<Item> items, Employee creditedEmployee) {
            this(orderId, orderNo, version, status, paymentStatus, currentStageCode, customer, fulfillment, totalAmountCents,
                    createdBy, createdAt, confirmedAt, updatedAt, items, creditedEmployee, null);
        }
        public Detail { items = List.copyOf(items); }
    }
    public record Employee(UUID accountId, String employeeNumber, String nickname) { }
    public record Deletion(Instant deletedAt, UUID deletedBy, String employeeName, String reason, Instant expiresAt) { }
    public record Item(UUID itemId, String name, String productType, int quantity, Long unitPriceCents, Long memberPriceCents,
            Map<String, Object> attributes, String productionStatus, String currentStageCode,
            Instant createdAt, Instant updatedAt, List<Activity> recentNotes) {
        public Item { recentNotes = List.copyOf(recentNotes); }
    }
    public record Activity(long id, UUID orderId, UUID itemId, String type, String content, Map<String, Object> details,
            UUID actorId, String actorNameSnapshot, Instant createdAt) { }
}

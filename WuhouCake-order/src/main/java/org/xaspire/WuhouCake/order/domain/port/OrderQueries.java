package org.xaspire.WuhouCake.order.domain.port;

import java.time.Instant;
import java.time.LocalDate;
import java.util.*;

/** 订单只读投影；批量结果保留日期、交接时间、订单号或商品创建顺序。 */
public interface OrderQueries {
    List<ProductionDay> productionCounts(Instant from, Instant to, Set<String> stages);
    long productionOrderCount(Instant from, Instant to, Set<String> stages);
    List<ProductionOrder> productionOrders(Instant from, Instant to, Set<String> stages, int limit, long offset);
    record ProductionDay(LocalDate date, long orderCount) { }
    record ProductionOrder(UUID orderId, String orderNo, String itemName, String status,
            Instant plannedFinishAt, Instant pickupAt, LocalDate pickupDate) { }

    long paymentOrderCount(LocalDate date, String kind, Instant from, Instant to);
    List<PaymentOrder> paymentOrders(LocalDate date, String kind, Instant from, Instant to, int limit, long offset);
    record PaymentOrder(UUID orderId, String orderNo, Instant createdAt, LocalDate calendarDate,
            Instant paidAt, String amountCents, String paymentStatus, String status, String currentStageCode, String fulfillmentType, String orderName,
            String memberPhone, List<String> paymentMethods) { }
    List<CalendarDay> calendar(LocalDate from, LocalDate to);
    List<PendingOrder> pending(LocalDate date);
    WorkbenchBudget workbenchBudget(LocalDate date);
    CardCounts cardCounts(CardFilter filter);
    List<Card> cards(CardFilter filter, CardPosition after, UUID onlyOrder, int limit);
    record WorkbenchBudget(long orders, long bytes) { }
    record CardFilter(LocalDate date, String status, String paymentStatus, String fulfillmentType, String view, boolean showAddress) { }
    record CardPosition(Instant sortAt, String orderNo, UUID orderId, int sortGroup) { }
    record CardCounts(long pending, long completed, long cancelled, long unknown, long totalOrderCount, long waitingDeliveryOrderCount) { }
    record Card(UUID orderId, String orderNo, LocalDate calendarDate, String status, String paymentStatus, String fulfillmentType,
            Instant pickupAt, Instant plannedFinishAt, long itemCount, long quantity, UUID firstItemId, String firstItemName,
            String firstProductType, Map<String, Object> firstAttributes, String latestNote, String customerPhone, String deliveryAddressPreview, int sortGroup) { }
    long countScheduledProduction(Instant from, Instant to, Set<String> stages);
    WorkbenchBudget scheduledProductionBudget(Instant from, Instant to, Set<String> stages, int limit, long offset);
    List<PendingOrder> scheduledProduction(Instant from, Instant to, Set<String> stages, int limit, long offset);
    List<Card> scheduledProductionCards(Instant from, Instant to, Set<String> stages, int limit, long offset);
    List<Item> items(List<UUID> orderIds);
    /** 按商品独立取三条 NOTE，以 createdAt、id 倒序返回，不含订单级备注。 */
    List<Note> recentNotes(List<UUID> orderIds, List<UUID> itemIds);
    /** 每单取整单及有效商品中最新的一条 NOTE，以 createdAt、id 倒序确定。 */
    List<OrderNote> latestNotes(List<UUID> orderIds);
    Metrics metrics(LocalDate date, Instant createdFrom, Instant createdTo);
    PaymentSummary paymentSummary(LocalDate date);
    ReceiptSummary receiptSummary(Instant from, Instant to);
    List<CakeBase> cakeBases(LocalDate date);
    record ReceiptSummary(long orderCount, String amountCents, long missingAmountOrderCount) { }
    record CakeBase(String size, String flavor, long quantity) { }

    record PaymentSummary(long totalOrderCount, long waitingDeliveryOrderCount,
            long paidOrderCount, String paidAmountCents, long paidMissingAmountOrderCount,
            long unpaidOrderCount, String unpaidAmountCents, long unpaidMissingAmountOrderCount, long paidWithoutDateOrderCount) { }

    record CalendarDay(LocalDate calendarDate, long orderCount, long unfinishedCount,
            String firstOrderId, String firstItemName, String customerPhoneLast4) { }
    record PendingOrder(UUID orderId, String orderNo, LocalDate calendarDate, String status,
            String currentStageCode, String paymentStatus, String fulfillmentType, Instant plannedHandoffAt,
            String customerName, String phone, String memberPhone, String buyerName, String address, Instant plannedFinishAt, Instant requestedReceiveAt) { }
    record Item(UUID orderId, UUID itemId, String name, String productType, int quantity, Long unitPriceCents,
            Long memberPriceCents, Map<String, Object> attributes) { }
    record Note(long id, UUID itemId, UUID actorId, String actorNameSnapshot, Instant createdAt, String content) { }
    record OrderNote(UUID orderId, Note note) { }
    record Metrics(long totalOrders, long createdOnDate, long deliveryDueOnDate) { }
}

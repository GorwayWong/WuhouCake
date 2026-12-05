package org.xaspire.WuhouCake.order.application.service;

import org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess;
import org.xaspire.WuhouCake.order.domain.model.valobj.ProductCategories;
import static org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission.*;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.*;
import java.util.function.Function;
import org.xaspire.WuhouCake.order.domain.port.CustomerSubmissions;
import org.xaspire.WuhouCake.order.domain.port.CustomerSubmissions.DuplicateGroup;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.xaspire.WuhouCake.order.api.command.OrderCommands;
import org.xaspire.WuhouCake.order.api.command.OrderCommands.Operator;
import org.xaspire.WuhouCake.order.api.dto.OrderViews;
import org.xaspire.WuhouCake.order.application.event.OrderChanged;
import org.xaspire.WuhouCake.order.domain.model.aggregate.Order;
import org.xaspire.WuhouCake.order.domain.model.aggregate.CustomerSubmission;
import org.xaspire.WuhouCake.order.domain.model.entity.*;
import org.xaspire.WuhouCake.order.domain.model.valobj.OrderFailure;
import org.xaspire.WuhouCake.order.domain.model.valobj.OrderValues.*;
import org.xaspire.WuhouCake.order.domain.repository.*;
import org.xaspire.WuhouCake.shared.id.IdGenerator;
import org.xaspire.WuhouCake.shared.json.JsonCodec;
import org.xaspire.WuhouCake.shared.response.Page;

import static org.xaspire.WuhouCake.order.domain.model.valobj.OrderValues.*;

public class OrderService {
    private static final int MAX_ADDRESS_LENGTH = 2_000;
    private static final int MAX_ITEM_SPEC_BYTES = 128 * 1024;
    private static final int MAX_ORDER_SPEC_BYTES = 1024 * 1024;
    private final org.xaspire.WuhouCake.identity.api.facade.IdentityFacade identity;
    private final Orders orders;
    private final CustomerSubmissions submissions;
    private final OrderActivities activities;
    private final IdGenerator ids;
    private final Clock clock;
    private final JsonCodec json;
    private final ApplicationEventPublisher events;

    public OrderService(Orders orders, OrderActivities activities, IdGenerator ids, Clock clock, ApplicationEventPublisher events,
            org.xaspire.WuhouCake.identity.api.facade.IdentityFacade identity, JsonCodec json, CustomerSubmissions submissions) {
        this.orders = orders; this.activities = activities; this.ids = ids; this.clock = clock;
        this.events = events;
        this.identity = identity; this.json = json; this.submissions = submissions;
    }
    @Transactional
    public OrderViews.Detail create(OrderCommands.Create command, Operator operator) {
        return createInternal(command, operator, null, null, group -> List.of());
    }
    @Transactional
    public OrderViews.Detail createManual(OrderCommands.Create command, Operator operator,
            Function<DuplicateGroup, List<String>> reviewDuplicates) {
        return createInternal(command, operator, null, null, reviewDuplicates);
    }
    @Transactional
    public OrderViews.Detail createCustomer(OrderCommands.Create command, Operator operator, CustomerSubmission submission, Attribution employee) {
        return createInternal(command, operator, submission, employee, group -> List.of());
    }
    private OrderViews.Detail createInternal(OrderCommands.Create command, Operator operator, CustomerSubmission submission,
            Attribution credited, Function<DuplicateGroup, List<String>> reviewDuplicates) {
        var actor = actor(operator); var now = now();
        if (command.customer() == null || command.fulfillment() == null || command.items() == null || command.items().isEmpty()) throw invalid();
        Order.requireItemCapacity(command.items().size());
        var customer = command.customer(); var fulfillment = command.fulfillment();
        var contact = new CustomerContact(customer.customerName(), customer.phone(), customer.memberPhone(), customer.buyerName());
        FulfillmentType type;
        try { type = FulfillmentType.valueOf(fulfillment.type()); }
        catch (IllegalArgumentException | NullPointerException failure) { throw invalid(); }
        var pickupAt = fulfillment.plannedHandoffAt() != null ? fulfillment.plannedHandoffAt() : fulfillment.requestedReceiveAt();
        var plan = new FulfillmentPlan(type, fulfillment.address(), pickupAt == null ? fulfillment.requestedReceiveDate() : receiveDate(pickupAt),
                pickupAt, fulfillment.plannedFinishAt(), pickupAt);
        checkAddress(plan.address(), null);
        requireFinishLeadTime(plan.pickupAt(), plan.plannedFinishAt());
        var itemIds = new HashSet<UUID>();
        var items = command.items().stream().map(item -> {
            if (item == null) throw invalid();
            var itemId = item.itemId() == null ? ids.nextId() : item.itemId();
            if (!itemIds.add(itemId)) throw invalid();
            return createItem(item, itemId, now, submission != null, "ITEM_SUM".equals(command.pricingMode()));
        }).toList();
        checkOrderSpecSize(items);
        var employee = submission == null ? selectEmployee(actor.accountId()) : credited;
        var reviewedOrders = new ArrayList<String>();
        var channels = Order.channels(command.paymentMethod(), command.paymentMethods());
        var order = Order.createWithOrderNumber(ids.nextId(), () -> {
            if (submission == null) {
                var group = new DuplicateGroup(contact.phone(), plan.pickupDate());
                submissions.lockOrderDuplicateGroup(group);
                reviewedOrders.addAll(reviewDuplicates.apply(group));
            }
            return orders.nextNumber();
        }, contact, plan, money(command.totalAmountCents()), items, actor.accountId(), now, employee, command.orderingMethod(),
                money(command.originalAmountCents()), money(command.memberAmountCents()), channels.isEmpty() ? command.paymentMethod() : channels.get(0), command.pricingMode());
        order.initializeChannels(channels);
        orders.create(order);
        var creation = new LinkedHashMap<String, Object>();
        if (command.packageImages() != null && !command.packageImages().isEmpty())
            creation.put("packageImageCount", command.packageImages().size());
        if (command.packageImportIds() != null && !command.packageImportIds().isEmpty())
            creation.put("packageImportIds", command.packageImportIds().stream().map(UUID::toString).toList());
        creation.put("paymentMethods", channels);
        creation.put("pricingMode", order.pricingMode());
        creation.put("status", order.status()); creation.put("paymentStatus", order.paymentStatus());
        creation.put("originalAmountCents", order.originalAmountCents()); creation.put("memberAmountCents", order.memberAmountCents());
        creation.put("totalAmountCents", order.totalAmountCents());
        creation.put("paidAt", order.paidAt() == null ? null : order.paidAt().toString());
        creation.put("creditedEmployeeId", employee.accountId().toString()); creation.put("creditedEmployeeName", employee.nickname());
        if (!reviewedOrders.isEmpty()) creation.put("duplicateReview",
                Map.of("decision", "CONFIRMED_INDEPENDENT_ORDER", "orderIds", reviewedOrders));
        if (submission != null) {
            creation.put("source", "CUSTOMER_SUBMITTED");
            creation.put("submissionId", submission.id().toString());
            creation.put("entryOwnerId", submission.ownerId().toString());
            creation.put("entryOwnerName", submission.ownerName());
        }
        activities.append(OrderActivity.append(order.id(), null, "CREATED", submission == null ? "创建订单" : "确认客户填单 · 来源：用户填写", creation, actor, now));
        changed(order, null, OrderChanged.Type.CREATED);
        notice(order, actor.accountId(), OrderChanged.Type.CREATED);
        return detail(order, List.of());
    }
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public OrderViews.Detail detail(UUID id) { return detail(readOrder(id), activities.recentItemNotes(id)); }

    @Transactional
    public OrderViews.Detail revise(UUID id, OrderCommands.Revise command, Operator operator) {
        var actor = actor(operator); long expected = nonNegativeInteger(command.expectedVersion());
        var order = requireOrder(id);
        requireItemEdit(order, command.changes().getOrDefault("productType", "OTHER"));
        if (order.version() != expected) throw new OrderFailure("CONCURRENT_MODIFICATION");
        var now = now();
        var previous = order.requireActiveItem(command.itemId()).attributes();
        var changed = order.reviseItem(command.itemId(), command.changes(), now);
        var updated = order.requireActiveItem(command.itemId()).attributes();
        if (!previous.equals(updated)) {
            int bytes = specificationBytes(updated);
            if (bytes > specificationBytes(previous)) {
                checkItemSpecSize(bytes);
                checkOrderSpecSize(order.activeItems());
            }
        }
        if (changed.isEmpty()) orders.verifyVersion(id, expected);
        else {
            orders.reviseItem(order, expected, command.itemId());
            activities.append(OrderActivity.append(id, command.itemId(), "ITEM_CHANGED", "修改商品", changed, actor, now));
            changed(order, command.itemId(), OrderChanged.Type.ITEM_CHANGED);
            if (productionChanged(changed))
                notice(order, actor.accountId(), OrderChanged.Type.ORDER_PRODUCTION_CHANGED);
        }
        return detail(order, activities.recentItemNotes(id));
    }
    @Transactional
    public OrderViews.Detail removeItem(UUID id, UUID itemId, OrderCommands.RemoveItem command, Operator operator) {
        var actor = actor(operator); long expected = nonNegativeInteger(command.expectedVersion());
        var order = requireOrder(id);
        requireItemEdit(order, "OTHER");
        if (order.version() != expected) throw new OrderFailure("CONCURRENT_MODIFICATION");
        var now = now(); var changed = order.removeItem(itemId, now);
        if (changed.isEmpty()) orders.verifyVersion(id, expected);
        else {
            orders.removeItem(order, expected, itemId);
            activities.append(OrderActivity.append(id, itemId, "ITEM_REMOVED", "移除商品", changed, actor, now));
            changed(order, itemId, OrderChanged.Type.ITEM_REMOVED);
            if (changed.get("before") instanceof Map<?, ?> before && before.containsKey("status"))
                notice(order, actor.accountId(), OrderChanged.Type.ORDER_PRODUCTION_CHANGED);
        }
        return detail(order, activities.recentItemNotes(id));
    }
    @Transactional
    public OrderViews.Detail addItem(UUID id, OrderCommands.AddItem command, Operator operator) {
        return addItem(id, command, operator, null);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public OrderViews.AdditionReceipt additionReceipt(UUID id, UUID requestId, String productType, boolean priced, Operator operator) {
        var order = orders.lock(id).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND"));
        OrderReadAccess.requireReadable(order, identity);
        boolean added = activities.itemAdditionFingerprint(id, actor(operator).accountId(), requestId) != null;
        var access = identity.me().access();
        boolean canRetry = !added && order.canAddItem() && canEditItem(order, productType, access)
                && (!priced || (access.allows(ORDER_AMOUNT_READ) && (access.allows(ORDER_EDIT) || access.allows(ORDER_ITEM_EDIT))));
        return new OrderViews.AdditionReceipt(added, canRetry, order.version(), order.orderNo());
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public OrderViews.Detail addItem(UUID id, OrderCommands.AddItem command, Operator operator, UUID requestId) {
        var actor = actor(operator);
        long expected = nonNegativeInteger(command.expectedVersion());
        var input = command.item();
        if (input == null) throw invalid();

        var order = requestId == null ? requireOrder(id) : orders.lock(id).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND"));
        String fingerprint = null;
        if (requestId != null) {
            OrderReadAccess.requireReadable(order, identity);
            fingerprint = OrderCreationService.fingerprint(input, json);
            var previous = activities.itemAdditionFingerprint(id, actor.accountId(), requestId);
            if (previous != null) {
                if (!previous.equals(fingerprint)) throw new OrderFailure("IDEMPOTENCY_KEY_CONFLICT");
                return detail(order, activities.recentItemNotes(id));
            }
            order.requireWritable();
        }
        requireItemEdit(order, input.productType());
        if (order.version() != expected) throw new OrderFailure("CONCURRENT_MODIFICATION");
        var now = now();
        var item = createItem(input, input.itemId() == null ? ids.nextId() : input.itemId(), now, false, "ITEM_SUM".equals(order.pricingMode()));
        if (item.unitPriceCents() != null || item.memberPriceCents() != null) {
            var access = identity.me().access();
            if (!access.allows(ORDER_EDIT) && !access.allows(ORDER_ITEM_EDIT)) throw new OrderFailure("FORBIDDEN");
        }
        var previousItems = order.activeItems();
        var changed = order.addItem(item, now);
        checkOrderSpecSize(order.activeItems());
        orders.addItem(order, expected, item.itemId(), changedProductionItems(previousItems, order));
        var activity = OrderActivity.append(id, item.itemId(), "ITEM_ADDED", "追加商品", changed, actor, now);
        if (requestId == null) activities.append(activity);
        else activities.appendItemAddition(activity, requestId, fingerprint);
        changed(order, item.itemId(), OrderChanged.Type.ITEM_ADDED);
        if (productionChanged(changed))
            notice(order, actor.accountId(), OrderChanged.Type.ORDER_PRODUCTION_CHANGED);
        return detail(order, activities.recentItemNotes(id));
    }
    private OrderItem createItem(OrderCommands.Item input, UUID itemId, Instant now, boolean customerSubmission, boolean itemSum) {
        var legacy = org.xaspire.WuhouCake.order.domain.model.valobj.LegacyDraftQuote.extract(input.attributes());
        var item = OrderItem.create(itemId, input.name(), input.productType(), input.quantity(), null, null, legacy.attributes(), now);
        checkItemSpecSize(specificationBytes(item.attributes()));
        if (itemSum) return item.retainHistoricalPrices(
                money(input.referenceUnitPriceCents() != null ? input.referenceUnitPriceCents() : input.unitPriceCents()),
                money(input.referenceMemberPriceCents() != null ? input.referenceMemberPriceCents() : input.memberPriceCents()));
        if (customerSubmission) return item.retainHistoricalPrices(money(input.unitPriceCents()), money(input.memberPriceCents()));
        boolean quoted = input.referenceUnitPriceCents() != null || input.referenceMemberPriceCents() != null;
        if (!quoted && legacy.unitPriceCents() == null && legacy.memberPriceCents() == null) return item;
        if (!identity.me().access().allows(org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission.ORDER_AMOUNT_READ)) {
            if (quoted) throw new OrderFailure("FORBIDDEN");
            return item;
        }
        return item.retainHistoricalPrices(
                input.referenceUnitPriceCents() == null ? legacy.unitPriceCents() : money(input.referenceUnitPriceCents()),
                input.referenceMemberPriceCents() == null ? legacy.memberPriceCents() : money(input.referenceMemberPriceCents()));
    }

    @Transactional
    public OrderViews.Detail reviseInformation(UUID id, OrderCommands.Information command, Operator operator) {
        var actor = actor(operator); long expected = nonNegativeInteger(command.expectedVersion());
        var order = requireOrder(id);
        requireInformationEdit(order, command.changes().keySet());
        if (order.version() != expected) throw new OrderFailure("CONCURRENT_MODIFICATION");
        var employee = order.creditedEmployee();
        if (command.changes().containsKey("creditedEmployeeId")) {
            UUID selected;
            try { selected = UUID.fromString((String) command.changes().get("creditedEmployeeId")); }
            catch (RuntimeException failure) { throw invalid(); }
            if (employee == null || !employee.accountId().equals(selected)) employee = selectEmployee(selected);
        }
        var oldGroup = duplicateGroup(order);
        var previousAddress = order.fulfillment().address();
        var now = now(); var changed = order.reviseInformation(command.changes(), now, employee);
        checkAddress(order.fulfillment().address(), previousAddress);
        if (changed.isEmpty()) orders.verifyVersion(id, expected);
        else {
            var newGroup = duplicateGroup(order);
            if (!oldGroup.equals(newGroup)) {
                var groups = new TreeSet<>(List.of(oldGroup, newGroup));
                groups.forEach(submissions::lockOrderDuplicateGroup);
            }
            orders.reviseInformation(order, expected);
            activities.append(OrderActivity.append(id, null, "ORDER_INFORMATION_CHANGED", "更正订单资料", changed, actor, now));
            changed(order, null, OrderChanged.Type.ORDER_INFORMATION_CHANGED);
        }
        return detail(order, activities.recentItemNotes(id));
    }
    private static void checkAddress(String address, String previous) {
        if (address != null && address.length() > MAX_ADDRESS_LENGTH && !address.equals(previous)
                && (previous == null || address.length() >= previous.length()))
            throw new OrderFailure("ORDER_ADDRESS_TOO_LONG");
    }

    private int specificationBytes(Map<String, Object> attributes) {
        return json.write(attributes).getBytes(StandardCharsets.UTF_8).length;
    }

    private static void checkItemSpecSize(int bytes) {
        if (bytes > MAX_ITEM_SPEC_BYTES) throw new OrderFailure("ORDER_ITEM_SPEC_TOO_LARGE");
    }

    private void checkOrderSpecSize(List<OrderItem> items) {
        long bytes = 0;
        for (var item : items) {
            bytes += specificationBytes(item.attributes());
            if (bytes > MAX_ORDER_SPEC_BYTES) throw new OrderFailure("ORDER_SPEC_TOO_LARGE");
        }
    }

    @Transactional
    public OrderViews.Detail changePaymentStatus(UUID id, OrderCommands.PaymentStatus command, Operator operator) {
        var actor = actor(operator); long expected = nonNegativeInteger(command.expectedVersion());
        var order = requireOrder(id);
        if (order.version() != expected) throw new OrderFailure("CONCURRENT_MODIFICATION");
        var now = now();
        var previousStatus = order.paymentStatus();
        var changed = order.changePaymentStatus(command.paymentStatus(), command.paymentMethod(), command.paymentMethods(), now);
        if (changed.isEmpty()) orders.verifyVersion(id, expected);
        else {
            orders.changePaymentStatus(order, expected);
            activities.append(OrderActivity.append(id, null, "PAYMENT_STATUS_CHANGED", "修改付款状态", changed, actor, now));
            changed(order, null, OrderChanged.Type.PAYMENT_STATUS_CHANGED);
            if (!previousStatus.equals(order.paymentStatus())) notice(order, actor.accountId(), OrderChanged.Type.PAYMENT_STATUS_CHANGED);
        }
        return detail(order, activities.recentItemNotes(id));
    }
    @Transactional
    public OrderViews.Detail productionAction(UUID id, OrderCommands.ProductionAction command, Operator operator) {
        var actor = actor(operator); long expected = nonNegativeInteger(command.expectedVersion());
        var order = requireOrder(id);
        var access = identity.me().access();
        requireProductionAccess(order, access);
        if (order.version() != expected) throw new OrderFailure("CONCURRENT_MODIFICATION");
        var previousItems = order.activeItems(); var now = now();
        var changed = order.applyProductionAction(command.action(), now);
        orders.changeProduction(order, expected, changedProductionItems(previousItems, order));
        activities.append(OrderActivity.append(id, null, "ORDER_PRODUCTION_CHANGED", "修改整单制作进度", changed, actor, now));
        changed(order, null, OrderChanged.Type.ORDER_PRODUCTION_CHANGED);
        notice(order, actor.accountId(), OrderChanged.Type.ORDER_PRODUCTION_CHANGED);
        return detail(order, activities.recentItemNotes(id));
    }
    @Transactional
    public OrderViews.Detail restartCancelled(UUID id, OrderCommands.Restart command, Operator operator) {
        var actor = actor(operator); long expected = nonNegativeInteger(command.expectedVersion());
        var order = requireOrder(id);
        if (order.version() != expected) throw new OrderFailure("CONCURRENT_MODIFICATION");
        var previousItems = order.activeItems(); var now = now();
        submissions.lockOrderDuplicateGroup(duplicateGroup(order));
        var changed = order.restartCancelled(now);
        orders.changeProduction(order, expected, changedProductionItems(previousItems, order));
        activities.append(OrderActivity.append(id, null, "ORDER_PRODUCTION_CHANGED", "恢复已取消订单至出胚", changed, actor, now));
        changed(order, null, OrderChanged.Type.ORDER_PRODUCTION_CHANGED);
        notice(order, actor.accountId(), OrderChanged.Type.ORDER_PRODUCTION_CHANGED);
        return detail(order, activities.recentItemNotes(id));
    }
    private static List<UUID> changedProductionItems(List<OrderItem> previousItems, Order order) {
        return previousItems.stream()
                .filter(item -> !Objects.equals(item.productionStatus(), order.requireActiveItem(item.itemId()).productionStatus()))
                .map(OrderItem::itemId).toList();
    }
    @Transactional
    public OrderViews.Detail fulfillmentAction(UUID id, OrderCommands.FulfillmentAction command, Operator operator) {
        var actor = actor(operator); long expected = nonNegativeInteger(command.expectedVersion());
        var order = requireOrder(id);
        var account = identity.me();
        boolean forward = "COMPLETE_DELIVERY".equals(command.action()) || "CONFIRM_PICKUP".equals(command.action());
        if (!account.access().allows(ORDER_FULFILLMENT_UPDATE) || (forward && account.jobRoles().equals(Set.of("DECORATOR"))))
            requireOtherOnly(order, account.access(), forward);
        if (order.version() != expected) throw new OrderFailure("CONCURRENT_MODIFICATION");
        var now = now(); var changed = order.applyFulfillmentAction(command.action(), now);
        orders.changeStatus(order, expected);
        activities.append(OrderActivity.append(id, null, "ORDER_FULFILLMENT_CHANGED", "修改整单交接状态", changed, actor, now));
        changed(order, null, OrderChanged.Type.ORDER_FULFILLMENT_CHANGED);
        notice(order, actor.accountId(), OrderChanged.Type.ORDER_FULFILLMENT_CHANGED);
        return detail(order, activities.recentItemNotes(id));
    }
    @Transactional
    public OrderViews.Detail completeSimpleItem(UUID id, UUID itemId, OrderCommands.SimpleItemCompletion command, Operator operator) {
        var actor = actor(operator); long expected = nonNegativeInteger(command.expectedVersion());
        var order = requireOrder(id);
        var access = identity.me().access();
        requireProductionAccess(order, access);
        if (order.version() != expected) throw new OrderFailure("CONCURRENT_MODIFICATION");
        if (command.completed() == null) throw invalid();
        var now = now(); var details = order.completeSimpleItem(itemId, command.completed(), now);
        if (details.isEmpty()) orders.verifyVersion(id, expected);
        else {
            orders.changeProduction(order, expected, List.of(itemId));
            activities.append(OrderActivity.append(id, itemId, "ORDER_PRODUCTION_CHANGED", "更新商品制作确认", details, actor, now));
            changed(order, itemId, OrderChanged.Type.ORDER_PRODUCTION_CHANGED);
            notice(order, actor.accountId(), OrderChanged.Type.ORDER_PRODUCTION_CHANGED);
        }
        return detail(order, activities.recentItemNotes(id));
    }
    @Transactional
    public OrderViews.Detail cancel(UUID id, OrderCommands.Cancel command, Operator operator) {
        var actor = actor(operator); long expected = nonNegativeInteger(command.expectedVersion());
        var order = requireOrder(id);
        if (order.version() != expected) throw new OrderFailure("CONCURRENT_MODIFICATION");
        submissions.lockOrderDuplicateGroup(duplicateGroup(order));
        var now = now(); var changed = order.cancel(command.reason(), now);
        orders.changeStatus(order, expected);
        activities.append(OrderActivity.append(id, null, "ORDER_CANCELLED", command.reason(), changed, actor, now));
        changed(order, null, OrderChanged.Type.ORDER_CANCELLED);
        notice(order, actor.accountId(), OrderChanged.Type.ORDER_CANCELLED);
        return detail(order, activities.recentItemNotes(id));
    }
    @Transactional
    public OrderViews.Detail delete(UUID id, OrderCommands.Delete command, Operator operator) {
        if (!identity.me().access().allows(org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission.ORDER_DELETE))
            throw new OrderFailure("ORDER_DELETED_FORBIDDEN");
        long expected = nonNegativeInteger(command.expectedVersion());
        var actor = actor(operator);
        var beforeLock = orders.find(id).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND"));
        submissions.lockOrderDuplicateGroup(duplicateGroup(beforeLock));
        var order = orders.lock(id).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND"));
        if (order.deletion() != null) {
            return detail(order, activities.recentItemNotes(id));
        }
        if (order.version() != expected || beforeLock.version() != order.version()) throw new OrderFailure("CONCURRENT_MODIFICATION");
        var now = now(); order.delete(command.reason(), actor, now);
        orders.delete(order, expected);
        activities.append(OrderActivity.append(id, null, "ORDER_DELETED", order.deletion().reason(), Map.of(), actor, now));
        changed(order, null, OrderChanged.Type.ORDER_DELETED);
        notice(order, actor.accountId(), OrderChanged.Type.ORDER_DELETED);
        return detail(order, activities.recentItemNotes(id));
    }
    @Transactional
    public OrderViews.Detail restore(UUID id, OrderCommands.Restore command, Operator operator) {
        var access = identity.me().access();
        if (!access.allows(org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission.ORDER_DELETE)
                || !access.allows(org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission.ORDER_DELETED_READ))
            throw new OrderFailure("ORDER_DELETED_FORBIDDEN");
        long expected = nonNegativeInteger(command.expectedVersion());
        var actor = actor(operator);
        var beforeLock = orders.find(id).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND"));
        submissions.lockOrderDuplicateGroup(duplicateGroup(beforeLock));
        var order = orders.lock(id).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND"));
        if (order.version() != expected || beforeLock.version() != order.version()) throw new OrderFailure("CONCURRENT_MODIFICATION");
        var deletion = order.deletion();
        var now = now();
        order.restore(now);
        orders.restore(order, expected);
        activities.append(OrderActivity.append(id, null, "ORDER_RESTORED", "恢复订单",
                Map.of("deletedAt", deletion.deletedAt().toString(), "reason", deletion.reason()), actor, now));
        changed(order, null, OrderChanged.Type.ORDER_RESTORED);
        notice(order, actor.accountId(), OrderChanged.Type.ORDER_RESTORED);
        return detail(order, activities.recentItemNotes(id));
    }

    @Transactional
    public OrderViews.Activity note(UUID id, OrderCommands.Note command, Operator operator) {
        return note(id, command, operator, null);
    }
    @Transactional
    public OrderViews.Activity note(UUID id, OrderCommands.Note command, Operator operator, UUID requestId) {
        var actor = actor(operator);
        orders.lock(id).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND"));
        var order = requireOrder(id);
        var activity = OrderActivity.append(id, command.itemId(), "NOTE", command.content(), Map.of(), actor, now());
        if (requestId != null) {
            var existing = activities.findNote(id, actor.accountId(), requestId);
            if (existing != null) {
                if (!Objects.equals(existing.itemId(), activity.itemId()) || !existing.content().equals(activity.content()))
                    throw new OrderFailure("IDEMPOTENCY_KEY_CONFLICT");
                return activity(existing);
            }
        }
        if (command.itemId() != null) order.requireActiveItem(command.itemId());
        var note = requestId == null ? activities.append(activity) : activities.appendNote(activity, requestId);
        changed(order, command.itemId(), OrderChanged.Type.NOTE);
        return activity(note);
    }
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public Page<OrderViews.Activity> activities(UUID id, UUID itemId, String type, int page, int size) {
        if (page < 1 || size < 1 || size > 100 || (type != null && !OrderActivity.TYPES.contains(type))) throw invalid();
        var order = readOrder(id);
        if (itemId != null) order.requireItem(itemId);
        return new Page<>(activities.search(id, itemId, type, size, (long) (page - 1) * size).stream().map(OrderService::activity).toList(),
                activities.count(id, itemId, type), page, size);
    }
    private static void requireOtherOnly(Order order, EmployeeAccess access, boolean allowedAction) {
        if (!allowedAction || !canManageOtherOnly(order, access))
            throw new OrderFailure("FORBIDDEN");
    }

    private static void requireProductionAccess(Order order, EmployeeAccess access) {
        if (!access.allows(ORDER_PRODUCTION_UPDATE) && !(access.allows(ORDER_READ) && hasOnlyOtherItems(order)))
            throw new OrderFailure("FORBIDDEN");
    }

    private static boolean hasOnlyOtherItems(Order order) {
        var items = order.activeItems();
        return !items.isEmpty() && items.stream().allMatch(item -> "OTHER".equals(item.productType()));
    }

    private static boolean canManageOtherOnly(Order order, EmployeeAccess access) {
        return access.allows(ORDER_OTHER_ONLY_MANAGE) && access.allows(ORDER_READ)
                && hasOnlyOtherItems(order);
    }

    private static boolean canEditItem(Order order, Object targetType, EmployeeAccess access) {
        return access.allows(ORDER_EDIT) || access.allows(ORDER_ITEM_EDIT)
                || targetType instanceof String type && "OTHER".equals(ProductCategories.normalize(type)) && canManageOtherOnly(order, access);
    }

    private void requireItemEdit(Order order, Object targetType) {
        if (!canEditItem(order, targetType, identity.me().access())) throw new OrderFailure("FORBIDDEN");
    }

    private void requireInformationEdit(Order order, Set<String> fields) {
        var access = identity.me().access();
        if (access.allows(ORDER_EDIT)) return;
        requireOtherOnly(order, access, true);
        for (var field : fields) {
            boolean allowed = switch (field) {
                case "customerName", "memberPhone", "address", "fulfillmentType" -> access.allows(ORDER_CUSTOMER_READ);
                case "phone" -> access.allows(ORDER_PHONE_READ) || access.allows(ORDER_CUSTOMER_READ);
                case "buyerName" -> access.allows(ORDER_ORDERING_DETAILS_READ) || access.allows(ORDER_CUSTOMER_READ);
                case "orderingMethod" -> access.allows(ORDER_ORDERING_DETAILS_READ) || access.allows(ORDER_BUSINESS_DETAILS_READ);
                case "creditedEmployeeId" -> access.allows(ORDER_BUSINESS_DETAILS_READ);
                case "requestedReceiveDate", "requestedReceiveAt", "plannedHandoffAt", "plannedFinishAt" -> true;
                default -> false;
            };
            if (!allowed) throw new OrderFailure("FORBIDDEN");
        }
    }

    private Order requireOrder(UUID id) {
        var order = orders.find(id).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND"));
        order.requireWritable();
        return order;
    }
    private Order readOrder(UUID id) {
        var order = orders.find(id).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND"));
        OrderReadAccess.requireReadable(order, identity);
        return order;
    }
    private static boolean productionChanged(Map<String, Object> changes) {
        if (!(changes.get("before") instanceof Map<?, ?> before) || !(changes.get("after") instanceof Map<?, ?> after)) return false;
        return !Objects.equals(before.get("status"), after.get("status"))
                || !Objects.equals(before.get("productionStatus"), after.get("productionStatus"));
    }
    private void notice(Order order, UUID actorId, OrderChanged.Type type) {
        events.publishEvent(new org.xaspire.WuhouCake.order.application.event.OrderNotice(order.id(), order.orderNo(), type, order.version(), actorId));
    }
    private void changed(Order order, UUID itemId, OrderChanged.Type type) {
        events.publishEvent(new OrderChanged(order.id(), itemId, type, order.version(), order.orderNo()));
    }
    private Instant now() { return clock.instant().truncatedTo(ChronoUnit.MICROS); }
    private static Actor actor(Operator operator) { return new Actor(operator.accountId(), operator.nickname()); }
    private static DuplicateGroup duplicateGroup(Order order) {
        return new DuplicateGroup(order.customer().phone(), order.fulfillment().pickupDate());
    }
    Attribution selectEmployee(UUID id) {
        var employee = identity.selectEmployeeForOrder(id);
        return new Attribution(employee.accountId(), employee.employeeNumber(), employee.nickname());
    }
    private static OrderViews.Activity activity(OrderActivity activity) {
        return new OrderViews.Activity(activity.id(), activity.orderId(), activity.itemId(), activity.type(), activity.content(), activity.details(),
                activity.actorId(), activity.actorNameSnapshot(), activity.createdAt());
    }
    private static OrderViews.Detail detail(Order order, List<OrderActivity> notes) {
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

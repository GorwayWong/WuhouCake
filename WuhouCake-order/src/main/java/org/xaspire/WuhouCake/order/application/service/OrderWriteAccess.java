package org.xaspire.WuhouCake.order.application.service;

import java.util.Set;
import org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess;
import org.xaspire.WuhouCake.order.api.command.OrderCommands;
import org.xaspire.WuhouCake.order.domain.model.aggregate.Order;
import org.xaspire.WuhouCake.order.domain.model.valobj.OrderFailure;
import org.xaspire.WuhouCake.order.domain.model.valobj.ProductCategories;

import static org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission.*;

public final class OrderWriteAccess {
    private static final Set<String> ITEM_PRICES = Set.of("unitPriceCents", "memberPriceCents",
            "referenceUnitPriceCents", "referenceMemberPriceCents");

    private OrderWriteAccess() { }

    public static void requireItemPriceAccess(EmployeeAccess access, Set<String> fields) {
        if (fields.stream().anyMatch(ITEM_PRICES::contains)) requireItemPriceAccess(access);
    }

    static void requireItemPriceAccess(EmployeeAccess access) {
        if (!access.allows(ORDER_AMOUNT_READ) || !(access.allows(ORDER_EDIT) || access.allows(ORDER_ITEM_EDIT)))
            throw new OrderFailure("FORBIDDEN");
    }

    public static boolean hasItemPrice(OrderCommands.Item item) {
        return item.unitPriceCents() != null || item.memberPriceCents() != null
                || item.referenceUnitPriceCents() != null || item.referenceMemberPriceCents() != null;
    }

    public static void requireCreation(OrderCommands.Create command, EmployeeAccess access) {
        boolean paid = command.paymentMethods() != null && !command.paymentMethods().isEmpty()
                || command.paymentMethod() != null && !"UNPAID".equals(command.paymentMethod());
        boolean priced = paid || command.totalAmountCents() != null || command.originalAmountCents() != null
                || command.memberAmountCents() != null || command.items().stream().anyMatch(OrderWriteAccess::hasItemPrice);
        if (!access.allows(ORDER_CREATE) || priced && !access.allows(ORDER_AMOUNT_READ)
                || paid && !access.allows(ORDER_PAYMENT_UPDATE)) throw new OrderFailure("FORBIDDEN");
    }

    static void requireOtherOnly(Order order, EmployeeAccess access, boolean allowedAction) {
        if (!allowedAction || !canManageOtherOnly(order, access))
            throw new OrderFailure("FORBIDDEN");
    }

    static void requireProductionAccess(Order order, EmployeeAccess access) {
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

    static boolean canEditItem(Order order, Object targetType, EmployeeAccess access) {
        return access.allows(ORDER_EDIT) || access.allows(ORDER_ITEM_EDIT)
                || targetType instanceof String type && "OTHER".equals(ProductCategories.normalize(type)) && canManageOtherOnly(order, access);
    }

    static void requireItemEdit(Order order, Object targetType, EmployeeAccess access) {
        if (!canEditItem(order, targetType, access)) throw new OrderFailure("FORBIDDEN");
    }

    static void requireInformationEdit(Order order, Set<String> fields, EmployeeAccess access) {
        boolean edit = access.allows(ORDER_EDIT);
        if (!edit) requireOtherOnly(order, access, true);
        for (var field : fields) {
            boolean allowed = switch (field) {
                case "customerName", "memberPhone", "address", "fulfillmentType" -> access.allows(ORDER_CUSTOMER_READ);
                case "phone" -> access.allows(ORDER_PHONE_READ) || access.allows(ORDER_CUSTOMER_READ);
                case "buyerName" -> access.allows(ORDER_ORDERING_DETAILS_READ) || access.allows(ORDER_CUSTOMER_READ);
                case "orderingMethod" -> access.allows(ORDER_ORDERING_DETAILS_READ) || access.allows(ORDER_BUSINESS_DETAILS_READ);
                case "creditedEmployeeId" -> access.allows(ORDER_BUSINESS_DETAILS_READ);
                case "requestedReceiveDate", "requestedReceiveAt", "plannedHandoffAt", "plannedFinishAt" -> true;
                case "totalAmountCents", "originalAmountCents", "memberAmountCents" -> edit && access.allows(ORDER_AMOUNT_READ);
                default -> edit;
            };
            if (!allowed) throw new OrderFailure("FORBIDDEN");
        }
    }
}

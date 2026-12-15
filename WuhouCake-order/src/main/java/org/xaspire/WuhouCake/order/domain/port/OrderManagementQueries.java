package org.xaspire.WuhouCake.order.domain.port;

import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.xaspire.WuhouCake.order.domain.model.valobj.CakeSpecifications;
import static org.xaspire.WuhouCake.order.domain.model.valobj.OrderValues.ORDER_STATUSES;
import static org.xaspire.WuhouCake.order.domain.model.valobj.OrderValues.invalid;

public interface OrderManagementQueries {
    record ReviewRow(String orderId, String orderNo, LocalDate receiveDate, long total) { }
    List<ReviewRow> review(String issue, long offset);
    record Filter(LocalDate from, LocalDate to, String status, String paymentStatus, String fulfillmentType,
            String size, UUID creditedEmployeeId, boolean unassigned, boolean includeCancelled, String keyword, String dateBasis, boolean allUnpaid, boolean deleted, String productName, String orderingMethod, String paymentMethod, boolean hasWorkNotes) {
        public Filter(LocalDate from, LocalDate to, String status, String paymentStatus, String fulfillmentType,
            String size, UUID creditedEmployeeId, boolean unassigned, boolean includeCancelled, String keyword, String dateBasis, boolean allUnpaid, boolean deleted, String productName, String orderingMethod, String paymentMethod) {
            this(from, to, status, paymentStatus, fulfillmentType, size, creditedEmployeeId, unassigned, includeCancelled, keyword, dateBasis, allUnpaid, deleted, productName, orderingMethod, paymentMethod, false);
        }
        public Filter(LocalDate from, LocalDate to, String status, String paymentStatus, String fulfillmentType,
            String size, UUID creditedEmployeeId, boolean unassigned, boolean includeCancelled, String keyword, String dateBasis, boolean allUnpaid, boolean deleted, String productName, String orderingMethod) {
            this(from, to, status, paymentStatus, fulfillmentType, size, creditedEmployeeId, unassigned, includeCancelled, keyword, dateBasis, allUnpaid, deleted, productName, orderingMethod, null);
        }
        public Filter(LocalDate from, LocalDate to, String status, String paymentStatus, String fulfillmentType,
                String size, UUID creditedEmployeeId, boolean unassigned, boolean includeCancelled, String keyword, String dateBasis, boolean allUnpaid, boolean deleted, String productName) {
            this(from, to, status, paymentStatus, fulfillmentType, size, creditedEmployeeId, unassigned, includeCancelled, keyword, dateBasis, allUnpaid, deleted, productName, null);
        }
        public Filter(LocalDate from, LocalDate to, String status, String paymentStatus, String fulfillmentType,
                String size, UUID creditedEmployeeId, boolean unassigned, boolean includeCancelled, String keyword, String dateBasis, boolean allUnpaid, boolean deleted) {
            this(from, to, status, paymentStatus, fulfillmentType, size, creditedEmployeeId, unassigned, includeCancelled, keyword, dateBasis, allUnpaid, deleted, null);
        }
        public Filter(LocalDate from, LocalDate to, String status, String paymentStatus, String fulfillmentType,
                String size, UUID creditedEmployeeId, boolean unassigned, boolean includeCancelled, String keyword, String dateBasis, boolean allUnpaid) {
            this(from, to, status, paymentStatus, fulfillmentType, size, creditedEmployeeId, unassigned, includeCancelled, keyword, dateBasis, allUnpaid, false);
        }
        public Filter(LocalDate from, LocalDate to, String status, String paymentStatus, String fulfillmentType,
                String size, UUID creditedEmployeeId, boolean unassigned, boolean includeCancelled, String keyword, String dateBasis) {
            this(from, to, status, paymentStatus, fulfillmentType, size, creditedEmployeeId, unassigned, includeCancelled, keyword, dateBasis, false);
        }
        public Filter {
            if (deleted) {
                allUnpaid = false; includeCancelled = true;
            }
            if (allUnpaid) {
                from = null; to = null; status = null; paymentStatus = "UNPAID"; fulfillmentType = null; size = null;
                creditedEmployeeId = null; unassigned = false; includeCancelled = true; keyword = null; productName = null; orderingMethod = null; paymentMethod = null; hasWorkNotes = false; dateBasis = "CREATED";
            } else if (from == null || to == null || from.getYear() < 1 || to.getYear() > 9999 || !from.isBefore(to) || ChronoUnit.DAYS.between(from, to) > 366) throw invalid();
            if (!"DELIVERY_VIEW".equals(status)) status = option(status, ORDER_STATUSES);
            if (!"UNKNOWN".equals(paymentMethod)) paymentMethod = option(paymentMethod, org.xaspire.WuhouCake.order.domain.model.valobj.OrderValues.PAYMENT_METHODS);
            paymentStatus = option(paymentStatus, Set.of("PAID", "UNPAID"));
            fulfillmentType = option(fulfillmentType, Set.of("DELIVERY", "PICKUP"));
            dateBasis = option(dateBasis, Set.of("RECEIVE", "CREATED"));
            if (dateBasis == null) dateBasis = "RECEIVE";
            size = CakeSpecifications.size(size);
            if (creditedEmployeeId != null && unassigned) throw invalid();
            if (keyword != null) { keyword = keyword.strip(); if (keyword.isEmpty()) keyword = null; else if (keyword.length() > 100) throw invalid(); }
            if (productName != null) { productName = productName.strip(); if (productName.isEmpty()) productName = null; else if (productName.length() > 100) throw invalid(); }
            if (orderingMethod != null) { orderingMethod = orderingMethod.strip(); if (orderingMethod.isEmpty()) orderingMethod = null; else if (orderingMethod.length() > 80) throw invalid(); }
        }
        private static String option(String value, Set<String> values) {
            if (value == null || value.isBlank()) return null;
            value = value.strip().toUpperCase(Locale.ROOT);
            if (!values.contains(value)) throw invalid();
            return value;
        }
    }
    record Row(String orderId, String orderNo, LocalDate receiveDate, String status, String paymentStatus, String fulfillmentType,
            String phone, String customerName, String employeeNumber, String employeeName, String createdBy,
            Long totalAmountCents, long matchingQuantity, long cakeQuantity, String products, String productTypes, String paymentMethod, String channels,
            String orderingMethod) { }
    record Totals(long orderCount, long matchingQuantity, long cakeQuantity, long unclassifiedCakeQuantity, String totalAmountCents,
            String paidAmountCents, String unpaidAmountCents, long missingAmountOrders) { }
    record SizeSummary(String size, long orderCount, long cakeQuantity) { }
    record EmployeeSummary(String employeeId, String employeeNumber, String employeeName, long orderCount, long matchingQuantity,
            long cakeQuantity, String totalAmountCents, String paidAmountCents, String unpaidAmountCents, long missingAmountOrders) { }
    record ProductRow(String orderNo, String name, String productType, long quantity, String size, String flavor, String base,
            String filling, String message, String requirements, String specification, Long unitPriceCents, Long memberPriceCents) { }
    record ReportProductBudget(long productCount, long textBytes) { }
    List<Row> search(Filter filter, int limit, long offset);
    default long count(Filter filter) { return totals(filter).orderCount(); }
    Totals totals(Filter filter);
    List<SizeSummary> sizes(Filter filter);
    List<EmployeeSummary> employees(Filter filter);
    long reportOrderTextBytes(Filter filter);
    ReportProductBudget reportProductBudget(Filter filter, int limit);
    List<ProductRow> products(Filter filter, int limit);
}

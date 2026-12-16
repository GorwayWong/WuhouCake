package org.xaspire.WuhouCake.order.adapter.web;

import java.time.LocalDate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import java.util.List;
import java.util.UUID;
import static org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission.ORDER_AMOUNT_READ;
import static org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission.ORDER_CUSTOMER_READ;
import static org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission.ORDER_PHONE_READ;
import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.*;
import org.springframework.security.core.Authentication;
import org.xaspire.WuhouCake.identity.api.facade.IdentityFacade;
import org.xaspire.WuhouCake.order.application.service.OrderViewAccess;
import org.xaspire.WuhouCake.order.api.dto.OrderQueryViews;
import org.xaspire.WuhouCake.order.application.service.OrderQueryService;
import org.xaspire.WuhouCake.shared.response.ApiResponse;

@RestController
@RequestMapping("/api/orders")
public class OrderQueryController {
    private final OrderQueryService queries;
    public OrderQueryController(OrderQueryService queries) { this.queries = queries; }
    @GetMapping("/workbench/production-summary")
    public ApiResponse<OrderQueryViews.ProductionSummary> productionSummary(
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to,
            @RequestParam(required = false) String stage) {
        return ApiResponse.success(queries.productionSummary(from, to, stage));
    }

    @GetMapping("/workbench/production-orders")
    public ApiResponse<OrderQueryViews.ProductionOrders> productionOrders(
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date,
            @RequestParam(defaultValue = "false") boolean unscheduled, @RequestParam(required = false) String stage,
            @RequestParam(defaultValue = "1") int page) {
        return ApiResponse.success(queries.productionOrders(date, unscheduled, stage, page));
    }

    @GetMapping("/workbench/production-reminders")
    public ApiResponse<OrderQueryViews.ProductionReminders> productionReminders() {
        return ApiResponse.success(queries.productionReminders());
    }

    @GetMapping(value = "/workbench/production-reminder-orders", params = "view=summary")
    public ApiResponse<OrderQueryViews.ProductionReminderOrders<OrderQueryViews.Card>> productionReminderCards(
            @RequestParam String group, @RequestParam(defaultValue = "1") int page, Authentication authentication) {
        var account = (IdentityFacade.AccountView) authentication.getDetails();
        return ApiResponse.success(queries.productionReminderCards(group, page, account.access().allows(ORDER_AMOUNT_READ)));
    }

    @GetMapping(value = "/workbench/production-reminder-orders", params = "!view")
    public ApiResponse<OrderQueryViews.ProductionReminderOrders<OrderQueryViews.PendingOrder>> productionReminderOrders(
            @RequestParam String group, @RequestParam(defaultValue = "1") int page, Authentication authentication) {
        var account = (IdentityFacade.AccountView) authentication.getDetails();
        var result = queries.productionReminderOrders(group, page);
        return ApiResponse.success(new OrderQueryViews.ProductionReminderOrders<>(result.date(), result.page(), result.total(),
                OrderViewAccess.pending(result.orders(), account.access())));
    }

    @GetMapping("/workbench/payment-orders")
    public ApiResponse<OrderQueryViews.PaymentOrders> paymentOrders(
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date,
            @RequestParam String kind, @RequestParam(defaultValue = "1") int page, Authentication authentication) {
        var account = (IdentityFacade.AccountView) authentication.getDetails();
        return ApiResponse.success(OrderViewAccess.paymentOrders(queries.paymentOrders(date, kind, page), account.access()));
    }
    @GetMapping("/workbench/payment-orders/export")
    public ResponseEntity<byte[]> exportPaymentOrders(
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date, @RequestParam String kind) {
        var file = queries.exportPaymentOrders(date, kind);
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=" + kind + "-" + date + ".xlsx")
                .header(HttpHeaders.CONTENT_TYPE, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
                .body(file);
    }

    @GetMapping("/workbench/receipt-summary")
    public ApiResponse<OrderQueryViews.ReceiptSummary> receiptSummary(@RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date) {
        return ApiResponse.success(queries.receiptSummary(date));
    }
    @GetMapping("/workbench/cake-bases")
    public ApiResponse<OrderQueryViews.CakeBaseSummary> cakeBases(@RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date) {
        return ApiResponse.success(queries.cakeBases(date));
    }

    @GetMapping("/workbench/payment-summary")
    public ApiResponse<OrderQueryViews.PaymentSummary> paymentSummary(
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date) {
        return ApiResponse.success(queries.paymentSummary(date));
    }

    @GetMapping("/calendar/days")
    public ApiResponse<List<OrderQueryViews.CalendarDay>> calendar(
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate from,
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate to, Authentication authentication) {
        var account = (IdentityFacade.AccountView) authentication.getDetails();
        return ApiResponse.success(OrderViewAccess.calendar(queries.calendar(from, to), account.access()));
    }

    @GetMapping("/workbench/cards")
    public ApiResponse<OrderQueryViews.WorkbenchCards> cards(
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date,
            @RequestParam(required = false) String status, @RequestParam(required = false) String paymentStatus,
            @RequestParam(required = false) String cursor, @RequestParam(required = false) UUID focusOrderId,
            @RequestParam(required = false) String fulfillmentType, @RequestParam(required = false) String view,
            Authentication authentication) {
        var account = (IdentityFacade.AccountView) authentication.getDetails();
        var access = account.access();
        return ApiResponse.success(queries.cards(date, status, paymentStatus, fulfillmentType, view, cursor, focusOrderId,
                access.allows(ORDER_AMOUNT_READ), access.allows(ORDER_PHONE_READ) || access.allows(ORDER_CUSTOMER_READ),
                access.allows(ORDER_CUSTOMER_READ)));
    }

    @GetMapping("/workbench")
    public ApiResponse<OrderQueryViews.Workbench> workbench(
            @RequestParam(required = false) @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date,
            @RequestParam(defaultValue = "true") boolean includeMetrics, Authentication authentication) {
        var account = (IdentityFacade.AccountView) authentication.getDetails();
        return ApiResponse.success(OrderViewAccess.workbench(queries.workbench(date, includeMetrics), account.access()));
    }
}

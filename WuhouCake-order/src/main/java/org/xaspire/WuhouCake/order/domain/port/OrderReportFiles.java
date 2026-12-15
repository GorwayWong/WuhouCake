package org.xaspire.WuhouCake.order.domain.port;

import java.util.List;
import org.xaspire.WuhouCake.order.domain.port.OrderManagementQueries.*;

public interface OrderReportFiles {
    byte[] paymentOrders(boolean receipt, List<OrderQueries.PaymentOrder> orders, Runnable checkDeadline);

    long MAX_TEXT_BYTES = 8 * 1024 * 1024L;

    default byte[] generate(Filter filter, List<Row> rows, Totals totals, List<SizeSummary> sizes, List<EmployeeSummary> employees, List<ProductRow> products) {
        return generate(filter, rows, totals, sizes, employees, products, () -> { });
    }
    byte[] generate(Filter filter, List<Row> rows, Totals totals, List<SizeSummary> sizes, List<EmployeeSummary> employees,
            List<ProductRow> products, Runnable checkDeadline);
}

package org.xaspire.WuhouCake.order.infrastructure.files;

final class OrderExportStatus {
    private OrderExportStatus() { }

    static String order(String status, String fulfillmentType) {
        return switch (status) {
            case "DELIVERY_VIEW" -> "需配送";
            case "CAKE_BASE" -> "出胚";
            case "LAYER" -> "夹层";
            case "FROSTING" -> "抹面";
            case "DECORATING" -> "装饰";
            case "WAITING_DELIVERY" -> switch (fulfillmentType) {
                case "PICKUP" -> "待自提";
                case "DELIVERY" -> "待配送";
                case null, default -> "待交接";
            };
            case "COMPLETED" -> switch (fulfillmentType) {
                case "PICKUP" -> "已自提";
                case "DELIVERY" -> "已送达";
                case null, default -> "已交接";
            };
            case "CANCELLED" -> "已取消";
            default -> status;
        };
    }

    static String item(String status) {
        if (status == null || status.isBlank()) return "未填写";
        return switch (status) {
            case "NOT_STARTED" -> "未开始";
            case "IN_PROGRESS" -> "制作中";
            case "COMPLETED" -> "已完成";
            default -> status;
        };
    }
}

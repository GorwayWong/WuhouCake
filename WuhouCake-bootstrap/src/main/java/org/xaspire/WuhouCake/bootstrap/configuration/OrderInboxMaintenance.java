package org.xaspire.WuhouCake.bootstrap.configuration;

import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.xaspire.WuhouCake.order.application.service.OrderInboxService;

public record OrderInboxMaintenance(OrderInboxService inbox) {
    @Scheduled(cron = "0 30 4 * * *", zone = "Asia/Shanghai", scheduler = "taskScheduler")
    public void clean() {
        int removed = 0;
        var log = LoggerFactory.getLogger(OrderInboxMaintenance.class);
        try {
            for (int batch = 0; batch < 100; batch++) {
                int count = inbox.purgeExpired();
                removed += count;
                if (count < OrderInboxService.CLEANUP_BATCH) break;
            }
            // SKIP LOCKED 可能返回不足一批，只有确认无积压后才报告完成。
            if (inbox.hasExpired()) log.warn("inbox_cleanup deferred removed={}", removed);
            else log.info("inbox_cleanup completed removed={}", removed);
        } catch (RuntimeException failure) {
            log.error("inbox_cleanup failed removed={} type={}", removed, failure.getClass().getSimpleName());
        }
    }
}

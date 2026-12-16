package org.xaspire.WuhouCake.bootstrap.configuration;

import java.time.Clock;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.concurrent.*;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.context.annotation.*;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.springframework.web.servlet.AsyncHandlerInterceptor;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
import org.xaspire.WuhouCake.bootstrap.security.ApiErrors;
import org.xaspire.WuhouCake.order.adapter.web.*;
import org.xaspire.WuhouCake.order.application.service.OrderService;
import org.xaspire.WuhouCake.order.application.service.OrderQueryService;
import org.xaspire.WuhouCake.order.application.service.OrderImageService;
import org.xaspire.WuhouCake.order.application.service.OrderExportService;
import org.xaspire.WuhouCake.identity.api.facade.IdentityFacade;

@Configuration(proxyBeanMethods = false)
@ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
public class OrderWebComposition implements WebMvcConfigurer {
    @Override public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(new AsyncHandlerInterceptor() {
            @Override public void afterConcurrentHandlingStarted(HttpServletRequest request, HttpServletResponse response, Object handler) {
                // Spring 先写初始化前缓存的帧，再绑定回调。首帧必须等绑定完成，才能处理立即断开的客户端。
                if (request.getAttribute(OrderStreamController.READY) instanceof Runnable ready) {
                    request.removeAttribute(OrderStreamController.READY);
                    try { ready.run(); }
                    catch (RuntimeException failure) { ApiErrors.logStreamFailure(request, failure); }
                }
            }
        }).addPathPatterns("/api/orders/stream");
    }

    @Bean OrderPackageController orderPackageController(org.xaspire.WuhouCake.order.application.service.OrderPackageService service) { return new OrderPackageController(service); }
    @Bean org.xaspire.WuhouCake.order.adapter.web.OrderManagementController orderManagementController(org.xaspire.WuhouCake.order.application.service.OrderManagementService service, OrderExportService exports) {
        return new org.xaspire.WuhouCake.order.adapter.web.OrderManagementController(service, exports);
    }
    @Bean OrderFileController orderFileController(OrderImageService images, OrderExportService exports) { return new OrderFileController(images, exports); }
    @Bean OrderController orderController(OrderService orders, org.xaspire.WuhouCake.order.application.service.OrderCreationService creations) { return new OrderController(orders, creations); }
    @Bean OrderQueryController orderQueryController(OrderQueryService queries) { return new OrderQueryController(queries); }
    // 后台维护可能连续执行多批数据库操作，不能占用 SSE 心跳和连接到期的计时线程。
    @Bean ThreadPoolTaskScheduler taskScheduler() {
        var scheduler = new ThreadPoolTaskScheduler();
        scheduler.setThreadNamePrefix("maintenance-");
        return scheduler;
    }
    @Bean(destroyMethod = "shutdownNow") ScheduledExecutorService orderStreamScheduler() {
        var scheduler = new ScheduledThreadPoolExecutor(1, Thread.ofPlatform().name("order-stream-timer-", 0).factory());
        scheduler.setRemoveOnCancelPolicy(true);
        return scheduler;
    }
    @Bean(destroyMethod = "shutdownNow") ExecutorService orderStreamSender() {
        return new ThreadPoolExecutor(2, 2, 0, TimeUnit.SECONDS,
                new ArrayBlockingQueue<>(OrderStreams.MAX_CONNECTIONS), Thread.ofPlatform().name("order-stream-send-", 0).factory());
    }
    @Bean(destroyMethod = "close") OrderStreams orderStreams(Clock clock,
            @Qualifier("orderStreamScheduler") ScheduledExecutorService scheduler,
            @Qualifier("orderStreamSender") ExecutorService sender,
            io.micrometer.core.instrument.MeterRegistry metrics) {
        var streams = new OrderStreams(clock, scheduler, sender);
        metrics.gauge("wuhou.sse.connections", streams, OrderStreams::connectionCount);
        io.micrometer.core.instrument.FunctionCounter.builder("wuhou.sse.rejected", streams, OrderStreams::rejectedCount).register(metrics);
        io.micrometer.core.instrument.FunctionCounter.builder("wuhou.sse.send.failures", streams, OrderStreams::sendFailureCount).register(metrics);
        io.micrometer.core.instrument.FunctionCounter.builder("wuhou.sse.queue.overflows", streams, OrderStreams::overflowCount).register(metrics);
        for (var reason : OrderStreams.Rejection.values()) {
            io.micrometer.core.instrument.FunctionCounter.builder("wuhou.sse.refusals", streams, s -> s.rejectedCount(reason))
                    .tag("reason", reason.name().toLowerCase(java.util.Locale.ROOT)).register(metrics);
        }
        for (var reason : OrderStreams.End.values()) {
            io.micrometer.core.instrument.FunctionCounter.builder("wuhou.sse.ended", streams, s -> s.endedCount(reason))
                    .tag("reason", reason.name().toLowerCase(java.util.Locale.ROOT)).register(metrics);
        }
        io.micrometer.core.instrument.FunctionCounter.builder("wuhou.sse.lifetime.seconds", streams, OrderStreams::lifetimeSeconds).register(metrics);
        return streams;
    }
    @Bean OrderInboxController orderInboxController(org.xaspire.WuhouCake.order.application.service.OrderInboxService service) { return new OrderInboxController(service); }
    @Bean OrderStreamController orderStreamController(OrderStreams streams, IdentityFacade identity) { return new OrderStreamController(streams, identity); }
}

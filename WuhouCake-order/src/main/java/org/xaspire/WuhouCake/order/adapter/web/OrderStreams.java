package org.xaspire.WuhouCake.order.adapter.web;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.LongAdder;
import java.util.function.Function;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import org.slf4j.*;
import org.springframework.transaction.event.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import org.xaspire.WuhouCake.order.application.event.OrderChanged;
import org.xaspire.WuhouCake.order.application.event.OrderPackageChanged;
import org.xaspire.WuhouCake.identity.api.facade.IdentityFacade.CredentialsRevoked;

public final class OrderStreams implements AutoCloseable {
    private static final Logger LOG = LoggerFactory.getLogger(OrderStreams.class);
    private static final Duration MAX_LIFETIME = Duration.ofMinutes(10);
    public static final int MAX_CONNECTIONS = 24;
    private static final int MAX_CONNECTIONS_PER_ACCOUNT = 6;
    private static final int MAX_PENDING = 64;
    private final Object membership = new Object();
    public enum Rejection { ACCOUNT_LIMIT, GLOBAL_LIMIT, SHUTDOWN }
    public static final class CapacityException extends RejectedExecutionException {
        final Rejection reason;
        CapacityException(Rejection reason) { super(reason.name()); this.reason = reason; }
    }
    private final java.util.concurrent.atomic.AtomicLongArray rejections =
            new java.util.concurrent.atomic.AtomicLongArray(Rejection.values().length);
    public enum End { COMPLETION, EXPIRED, AUTHORIZATION, SEND_FAILURE, OVERFLOW, SHUTDOWN }
    private final java.util.concurrent.atomic.AtomicLongArray endings =
            new java.util.concurrent.atomic.AtomicLongArray(End.values().length);
    private final LongAdder lifetimeMillis = new LongAdder();
    private final LongAdder sendFailures = new LongAdder();
    private final LongAdder overflows = new LongAdder();
    private final Set<Connection> connections = ConcurrentHashMap.newKeySet();
    private final Clock clock;
    private final ScheduledExecutorService scheduler;
    private final Executor sender;
    private final Function<Long, SseEmitter> emitters;
    private final ScheduledFuture<?> heartbeat;
    private boolean closed;

    public OrderStreams(Clock clock, ScheduledExecutorService scheduler, Executor sender) {
        this(clock, scheduler, sender, SseEmitter::new);
    }
    OrderStreams(Clock clock, ScheduledExecutorService scheduler, Executor sender, Function<Long, SseEmitter> emitters) {
        this.clock = clock; this.scheduler = scheduler; this.sender = sender; this.emitters = emitters;
        heartbeat = scheduler.scheduleWithFixedDelay(this::heartbeat, 15, 15, TimeUnit.SECONDS);
    }
    public int connectionCount() { return connections.size(); }
    public long rejectedCount() { return Arrays.stream(Rejection.values()).mapToLong(this::rejectedCount).sum(); }
    public long rejectedCount(Rejection reason) { return rejections.get(reason.ordinal()); }
    public long endedCount(End reason) { return endings.get(reason.ordinal()); }
    public double lifetimeSeconds() { return lifetimeMillis.sum() / 1000.0; }
    private CapacityException reject(Rejection reason) {
        rejections.incrementAndGet(reason.ordinal());
        return new CapacityException(reason);
    }
    public long sendFailureCount() { return sendFailures.sum(); }
    public long overflowCount() { return overflows.sum(); }

    /**
     * 注册连接并暂存事件。afterInitialization 接收首帧发送任务，由 MVC 绑定回调后执行一次。
     * @return 交给 MVC 初始化的事件流
     * @throws IllegalArgumentException 令牌过期或会话失效
     * @throws RejectedExecutionException 无可用名额或无法调度连接到期任务
     */
    public SseEmitter subscribe(UUID accountId, long credentialVersion, Instant expiresAt, BooleanSupplier authorized,
            Consumer<Runnable> afterInitialization) {
        var now = clock.instant();
        if (expiresAt == null || !expiresAt.isAfter(now)) throw new IllegalArgumentException("Expired token");
        var deadline = expiresAt.isBefore(now.plus(MAX_LIFETIME)) ? expiresAt : now.plus(MAX_LIFETIME);
        long timeout = Duration.between(now, deadline).toMillis();
        if (timeout < 1) throw new IllegalArgumentException("Expired token");
        Connection connection;
        synchronized (membership) {
            if (closed) throw reject(Rejection.SHUTDOWN);
            if (connections.size() >= MAX_CONNECTIONS) throw reject(Rejection.GLOBAL_LIMIT);
            if (connections.stream().filter(current -> current.accountId.equals(accountId)).count() >= MAX_CONNECTIONS_PER_ACCOUNT)
                throw reject(Rejection.ACCOUNT_LIMIT);
            connection = new Connection(emitters.apply(timeout), deadline, Objects.requireNonNull(accountId),
                    credentialVersion, Objects.requireNonNull(authorized));
            connection.emitter.onCompletion(() -> connection.close(false, End.COMPLETION));
            connection.emitter.onTimeout(() -> connection.close(true, End.EXPIRED));
            connection.emitter.onError(failure -> connection.sendFailed(false));
            // Establish the ready event before any queued change can be sent.
            connection.sending = true;
            connections.add(connection);
        }
        try {
            if (!connection.authorized()) throw new IllegalArgumentException("Inactive session");
            long remaining = Math.max(0, Duration.between(clock.instant(), deadline).toNanos());
            connection.expire(scheduler.schedule(() -> { connection.close(true, End.EXPIRED); }, remaining, TimeUnit.NANOSECONDS));
            afterInitialization.accept(connection::ready);
        } catch (RejectedExecutionException failure) {
            connection.close(true, End.SHUTDOWN); throw failure;
        } catch (IllegalArgumentException failure) {
            connection.close(true, End.AUTHORIZATION); throw failure;
        } catch (RuntimeException failure) {
            connection.sendFailed(true);
            LOG.debug("order_stream_open_failed failureType={}", failure.getClass().getSimpleName());
            throw new RejectedExecutionException("Order stream unavailable", failure);
        }
        return connection.emitter;
    }
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    public synchronized void inboxRead(org.xaspire.WuhouCake.order.application.event.OrderNotice.Read event) {
        for (var connection : connections)
            if (connection.accountId.equals(event.accountId())) connection.enqueue(SseEmitter.event().name("inbox.changed").data(Map.of()));
    }
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    public synchronized void changed(OrderChanged event) {
        for (var connection : connections) connection.enqueue(SseEmitter.event().name("order.changed").data(event));
    }
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    public synchronized void packageChanged(OrderPackageChanged event) {
        for (var connection : connections) connection.enqueue(SseEmitter.event().name("package.changed").data(event));
    }
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    public void credentialsRevoked(CredentialsRevoked event) {
        for (var connection : connections)
            if (connection.accountId.equals(event.accountId()) && connection.credentialVersion < event.credentialVersion()) connection.revoke();
    }
    private synchronized void heartbeat() {
        for (var connection : connections) connection.enqueue(SseEmitter.event().comment("heartbeat"));
    }
    @Override public void close() {
        synchronized (membership) {
            if (closed) return;
            closed = true;
        }
        heartbeat.cancel(false);
        for (var connection : connections) connection.close(true, End.SHUTDOWN);
    }

    private final class Connection {
        private final long started = System.nanoTime();
        private final SseEmitter emitter;
        private final Instant deadline;
        private final UUID accountId;
        private final long credentialVersion;
        private final BooleanSupplier authorized;
        private final Object delivery = new Object();
        private final ArrayDeque<SseEmitter.SseEventBuilder> pending = new ArrayDeque<>();
        private ScheduledFuture<?> expiry;
        private boolean sending;
        private boolean delivering;
        private boolean completeAfterDelivery;
        private volatile boolean closed;

        private Connection(SseEmitter emitter, Instant deadline, UUID accountId, long credentialVersion, BooleanSupplier authorized) {
            this.emitter = emitter; this.deadline = deadline; this.accountId = accountId;
            this.credentialVersion = credentialVersion; this.authorized = authorized;
        }
        private boolean authorized() {
            if (closed || !clock.instant().isBefore(deadline)) return false;
            try { return authorized.getAsBoolean() && !closed && clock.instant().isBefore(deadline); }
            catch (RuntimeException failure) {
                LOG.warn("order_stream_authentication_failed failureType={}", failure.getClass().getSimpleName()); return false;
            }
        }
        private synchronized void expire(ScheduledFuture<?> task) {
            if (closed) task.cancel(false); else expiry = task;
        }
        private void enqueue(SseEmitter.SseEventBuilder event) {
            boolean start = false, overflow;
            synchronized (this) {
                if (closed) return;
                overflow = pending.size() >= MAX_PENDING;
                if (!overflow) {
                    pending.addLast(event);
                    if (!sending) { sending = true; start = true; }
                }
            }
            if (overflow) {
                overflows.increment();
                close(true, End.OVERFLOW);
                return;
            }
            if (start) dispatch();
        }

        private void ready() {
            synchronized (delivery) {
                if (closed) return;
                try {
                    if (!deliver(SseEmitter.event().name("ready").data(Map.of()))) {
                        close(true, End.EXPIRED);
                        return;
                    }
                } catch (IOException failure) {
                    sendFailed(false);
                    throw new UncheckedIOException(failure);
                } catch (RuntimeException failure) {
                    sendFailed(true);
                    throw failure;
                }
            }
            synchronized (this) {
                if (closed || pending.isEmpty()) {
                    sending = false;
                    return;
                }
            }
            dispatch();
        }

        private void dispatch() {
            try { sender.execute(this::drain); }
            catch (RejectedExecutionException failure) { sendFailed(true); }
        }
        private void drain() {
            while (true) {
                SseEmitter.SseEventBuilder event;
                synchronized (this) {
                    if (closed) return;
                    event = pending.pollFirst();
                    if (event == null) { sending = false; return; }
                }
                synchronized (delivery) {
                    if (!authorized()) { close(true, clock.instant().isBefore(deadline) ? End.AUTHORIZATION : End.EXPIRED); return; }
                    try {
                        if (!deliver(event)) { close(true, End.EXPIRED); return; }
                    } catch (IOException failure) {
                        // The servlet container completes an emitter after a write I/O failure.
                        sendFailed(false);
                        return;
                    } catch (RuntimeException failure) {
                        sendFailed(true);
                        return;
                    }
                }
            }
        }
        // ready 和后续消息共用写入屏障，避免超时、关闭或队列溢出时并发 complete。
        private boolean deliver(SseEmitter.SseEventBuilder event) throws IOException {
            synchronized (this) {
                if (closed || !clock.instant().isBefore(deadline)) return false;
                delivering = true;
            }
            try {
                emitter.send(event);
                return !closed;
            } finally {
                boolean finish;
                synchronized (this) {
                    delivering = false;
                    finish = completeAfterDelivery;
                }
                if (finish) complete();
            }
        }
        private boolean invalidate(End reason) {
            synchronized (this) {
                if (closed) return false;
                closed = true; pending.clear(); connections.remove(this);
                endings.incrementAndGet(reason.ordinal());
                lifetimeMillis.add(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started));
                if (expiry != null) expiry.cancel(false);
                return true;
            }
        }
        private void complete() {
            try { emitter.complete(); }
            catch (RuntimeException failure) { LOG.debug("order_stream_close_failed failureType={}", failure.getClass().getSimpleName()); }
        }
        private void revoke() {
            boolean removed = invalidate(End.AUTHORIZATION);
            // Revocation waits for an in-flight write; ordinary queue cleanup must not wait on this barrier.
            synchronized (delivery) {
                if (removed) complete();
            }
        }
        private void sendFailed(boolean complete) {
            if (close(complete, End.SEND_FAILURE)) sendFailures.increment();
        }

        private boolean close(boolean complete, End reason) {
            synchronized (this) {
                if (!invalidate(reason)) return false;
                if (complete && delivering) {
                    // Spring's emitter completion takes the same write lock as send.
                    completeAfterDelivery = true;
                    return true;
                }
            }
            if (complete) complete();
            return true;
        }
    }
}

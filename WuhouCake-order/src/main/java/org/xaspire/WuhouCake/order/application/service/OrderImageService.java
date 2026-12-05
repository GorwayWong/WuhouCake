package org.xaspire.WuhouCake.order.application.service;

import java.time.Clock;
import java.time.temporal.ChronoUnit;
import java.util.*;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.transaction.support.TransactionOperations;
import org.xaspire.WuhouCake.order.api.command.OrderCommands.Operator;
import org.xaspire.WuhouCake.order.api.command.OrderCommands.PackageImage;
import org.xaspire.WuhouCake.order.api.dto.OrderViews;
import org.xaspire.WuhouCake.order.api.dto.OrderFileViews;
import org.xaspire.WuhouCake.order.application.event.OrderChanged;
import org.xaspire.WuhouCake.order.domain.model.entity.OrderActivity;
import org.xaspire.WuhouCake.order.domain.model.valobj.*;
import org.xaspire.WuhouCake.order.domain.model.valobj.OrderValues.Actor;
import org.xaspire.WuhouCake.order.domain.port.*;
import org.xaspire.WuhouCake.order.domain.repository.Orders;
import org.xaspire.WuhouCake.order.domain.repository.OrderActivities;
import org.xaspire.WuhouCake.shared.id.IdGenerator;
import static org.xaspire.WuhouCake.order.domain.model.valobj.OrderFileLimits.*;

public class OrderImageService {
    public static final int MAX_IMAGE_BYTES = IMAGE_BYTES;
    public static void requireUploadSize(long size) {
        if (size > MAX_IMAGE_BYTES) throw new OrderFailure("IMAGE_TOO_LARGE");
    }

    private final Orders orders;
    private final OrderImages images;
    private final OrderImageValidator validator;
    private final TransactionOperations writes;
    private final IdGenerator ids;
    private final Clock clock;
    private final OrderActivities activities;
    private final ApplicationEventPublisher events;
    private final org.xaspire.WuhouCake.identity.api.facade.IdentityFacade identity;
    public OrderImageService(Orders orders, OrderImages images, OrderImageValidator validator, TransactionOperations writes,
            IdGenerator ids, Clock clock, OrderActivities activities, ApplicationEventPublisher events) {
        this(orders, images, validator, writes, ids, clock, activities, events, null);
    }
    public OrderImageService(Orders orders, OrderImages images, OrderImageValidator validator, TransactionOperations writes,
            IdGenerator ids, Clock clock, OrderActivities activities, ApplicationEventPublisher events,
            org.xaspire.WuhouCake.identity.api.facade.IdentityFacade identity) {
        this.orders = orders; this.images = images; this.validator = validator; this.writes = writes; this.ids = ids; this.clock = clock;
        this.activities = activities; this.events = events;
        this.identity = identity;
    }
    public OrderFileViews.Image upload(UUID orderId, UUID itemId, byte[] content, String filename, Operator operator) {
        return upload(orderId, itemId, content, filename, operator, null);
    }
    public OrderFileViews.Image upload(UUID orderId, UUID itemId, byte[] content, String filename, Operator operator, UUID requestId) {
        if (itemId == null) throw new OrderFailure("IMAGE_ITEM_REQUIRED");
        var actor = new Actor(operator.accountId(), operator.nickname());
        var checked = validator.validate(content, filename);
        var fingerprint = fingerprint(itemId, checked.filename(), content);
        byte[] stored = checked.content() == null ? content : checked.content();
        return writes.execute(transaction -> {
            if (!images.lockOrder(orderId)) throw new OrderFailure("ORDER_NOT_FOUND");
            orders.find(orderId).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND")).requireWritable();
            if (!images.activeItem(orderId, itemId)) throw new OrderFailure("ORDER_NOT_FOUND");
            if (requestId != null) {
                var previous = images.findUpload(orderId, requestId);
                if (previous.isPresent()) {
                    if (!previous.get().fingerprint().equals(fingerprint)) throw new OrderFailure("IDEMPOTENCY_KEY_CONFLICT");
                    return view(images.find(orderId, previous.get().imageId()).orElseThrow(() -> new OrderFailure("IMAGE_UPLOAD_REMOVED")));
                }
            }
            if (images.countItem(orderId, itemId) >= IMAGES_PER_ITEM) throw new OrderFailure("ORDER_IMAGE_LIMIT_EXCEEDED");
            if (images.count(orderId) >= IMAGES_PER_ORDER) throw new OrderFailure("ORDER_IMAGE_COUNT_EXCEEDED");
            // Soft-removed rows still contain BYTEA and count against retained storage.
            if (images.storedBytes(orderId) > STORED_IMAGE_BYTES_PER_ORDER - stored.length)
                throw new OrderFailure("ORDER_IMAGE_STORAGE_EXCEEDED");
            var image = new OrderImage(ids.nextId(), orderId, itemId, checked.contentType(), checked.filename(), stored.length,
                    checked.width(), checked.height(), actor.accountId(), actor.nickname(), clock.instant().truncatedTo(ChronoUnit.MICROS));
            images.insert(image, stored);
            if (requestId != null) images.recordUpload(orderId, requestId, image.imageId(), fingerprint);
            changed(image, actor, OrderChanged.Type.IMAGE_ADDED);
            return view(image);
        });
    }
    void copyForNewOrder(OrderViews.Detail order, Map<UUID, PackageImage> selections, Operator operator) {
        if (selections.size() > IMAGES_PER_ORDER) throw new OrderFailure("ORDER_IMAGE_COUNT_EXCEEDED");
        var items = new HashMap<UUID, String>();
        order.items().forEach(item -> items.put(item.itemId(), item.name()));
        if (!items.keySet().containsAll(selections.keySet())) throw new OrderFailure("VALIDATION_FAILED");
        var actor = new Actor(operator.accountId(), operator.nickname());
        // 套餐更新先锁主行再清理旧图。等锁后用新的 READ COMMITTED 语句快照读取图片。
        var livePackages = selections.values().stream().filter(source -> source.importId() == null)
                .map(PackageImage::packageId).distinct().toList();
        if (!livePackages.isEmpty()) images.lockPackagesForCopy(livePackages);
        long bytes = 0;
        for (var entry : selections.entrySet()) {
            var target = entry.getKey();
            var source = entry.getValue();
            var image = images.copyPackageImage(order.orderId(), target, ids.nextId(), source.packageId(), source.itemId(),
                    source.imageId(), source.packageVersion(), source.importId(), actor, clock.instant().truncatedTo(ChronoUnit.MICROS))
                    .orElseThrow(() -> new PackageImageChanged(target, items.get(target)));
            bytes += image.size();
            if (bytes > STORED_IMAGE_BYTES_PER_ORDER) throw new OrderFailure("ORDER_IMAGE_STORAGE_EXCEEDED");
            recordActivity(image, actor, OrderChanged.Type.IMAGE_ADDED,
                    Map.of("imageId", image.imageId().toString(), "filename", image.filename(), "packageId", source.packageId().toString(),
                            "sourceImageId", source.imageId().toString(), "size", image.size()));
        }
    }
    public static final class PackageImageChanged extends RuntimeException {
        public final UUID itemId;
        public PackageImageChanged(UUID itemId, String name) {
            super("「" + name + "」的套餐图已更换或删除。请移除这张图，核对款式后再创建订单。");
            this.itemId = itemId;
        }
    }
    static String fingerprint(UUID itemId, String filename, byte[] content) {
        try {
            var hash = java.security.MessageDigest.getInstance("SHA-256");
            hash.update((itemId + "\0" + filename + "\0").getBytes(java.nio.charset.StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(hash.digest(content));
        } catch (java.security.NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }
    public void remove(UUID orderId, UUID imageId, Operator operator) {
        var actor = new Actor(operator.accountId(), operator.nickname());
        writes.executeWithoutResult(transaction -> {
            if (!images.lockOrder(orderId)) throw new OrderFailure("ORDER_NOT_FOUND");
            orders.find(orderId).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND")).requireWritable();
            var image = images.find(orderId, imageId);
            if (image.isEmpty()) {
                if (!images.contains(orderId, imageId)) throw new OrderFailure("IMAGE_NOT_FOUND");
                return;
            }
            images.remove(orderId, imageId);
            changed(image.get(), actor, OrderChanged.Type.IMAGE_REMOVED);
        });
    }
    private void changed(OrderImage image, Actor actor, OrderChanged.Type type) {
        var order = orders.find(image.orderId()).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND"));
        recordActivity(image, actor, type,
                Map.of("imageId", image.imageId().toString(), "filename", image.filename()));
        events.publishEvent(new OrderChanged(image.orderId(), image.itemId(), type, order.version(), order.orderNo()));
    }
    private void recordActivity(OrderImage image, Actor actor, OrderChanged.Type type, Map<String, Object> details) {
        activities.append(OrderActivity.append(image.orderId(), image.itemId(), type.name(),
                type == OrderChanged.Type.IMAGE_ADDED ? "添加参考图片" : "移除参考图片",
                details, actor,
                clock.instant().truncatedTo(ChronoUnit.MICROS)));
    }
    public List<OrderFileViews.Image> list(UUID orderId) {
        requireReadable(orderId);
        return images.list(orderId).stream().map(OrderImageService::view).toList();
    }
    @org.springframework.transaction.annotation.Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Map<UUID, UUID> uploadReceipts(UUID orderId, List<UUID> requestIds) {
        if (requestIds.isEmpty() || requestIds.size() > IMAGES_PER_ORDER || requestIds.stream().anyMatch(Objects::isNull))
            throw new OrderFailure("VALIDATION_FAILED");
        requireReadable(orderId);
        var receipts = new LinkedHashMap<UUID, UUID>();
        for (UUID requestId : new LinkedHashSet<>(requestIds)) {
            images.findUpload(orderId, requestId).flatMap(upload -> images.find(orderId, upload.imageId()))
                    .map(OrderImage::itemId).ifPresent(itemId -> receipts.put(requestId, itemId));
        }
        return receipts;
    }
    @org.springframework.transaction.annotation.Transactional(readOnly = true, isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Content content(UUID orderId, UUID imageId) {
        requireReadable(orderId);
        var image = images.find(orderId, imageId).orElseThrow(() -> new OrderFailure("IMAGE_NOT_FOUND"));
        return new Content(view(image), images.content(orderId, imageId).orElseThrow(() -> new OrderFailure("IMAGE_NOT_FOUND")));
    }
    private void requireReadable(UUID orderId) {
        var order = orders.find(orderId).orElseThrow(() -> new OrderFailure("ORDER_NOT_FOUND"));
        OrderReadAccess.requireReadable(order, identity);
    }
    private static OrderFileViews.Image view(OrderImage image) {
        return new OrderFileViews.Image(image.imageId(), image.orderId(), image.itemId(), image.contentType(), image.filename(), image.size(),
                image.width(), image.height(), image.uploadedBy(), image.uploaderNameSnapshot(), image.uploadedAt());
    }
    public record Content(OrderFileViews.Image image, byte[] bytes) { }
}

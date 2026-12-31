package org.xaspire.WuhouCake.order.infrastructure.persistence.repository;

import java.util.*;
import java.time.Instant;
import org.xaspire.WuhouCake.order.domain.model.valobj.OrderValues.Actor;
import org.xaspire.WuhouCake.order.domain.model.valobj.OrderImage;
import org.xaspire.WuhouCake.order.domain.port.OrderImages;
import org.xaspire.WuhouCake.order.infrastructure.persistence.mapper.OrderImageMapper;

public final class PostgresOrderImages implements OrderImages {
    private final OrderImageMapper mapper;
    public PostgresOrderImages(OrderImageMapper mapper) { this.mapper = mapper; }
    @Override public boolean lockOrder(UUID id) { return mapper.lockOrder(id.toString()) != null; }
    @Override public Optional<Boolean> orderDeleted(UUID orderId) {
        return Optional.ofNullable(mapper.orderDeleted(orderId.toString()));
    }
    @Override public Usage usage(UUID orderId, UUID itemId) {
        var row = mapper.usage(orderId.toString(), itemId.toString());
        return new Usage(row.itemCount(), row.orderCount(), row.storedBytes());
    }
    @Override public Map<UUID, UUID> uploadReceipts(UUID orderId, List<UUID> requestIds) {
        if (requestIds.isEmpty()) return Map.of();
        var ids = requestIds.stream().distinct().map(UUID::toString).toList();
        var items = new HashMap<UUID, UUID>();
        for (var row : mapper.uploadReceipts(orderId.toString(), ids))
            items.put(UUID.fromString(row.requestId()), UUID.fromString(row.itemId()));
        var receipts = new LinkedHashMap<UUID, UUID>();
        for (UUID id : requestIds) {
            if (items.containsKey(id)) receipts.put(id, items.get(id));
        }
        return receipts;
    }
    @Override public Optional<Upload> findUpload(UUID orderId, UUID requestId) {
        return Optional.ofNullable(mapper.findUpload(orderId.toString(), requestId.toString()))
                .map(row -> new Upload(UUID.fromString(row.imageId()), row.fingerprint()));
    }
    @Override public void recordUpload(UUID orderId, UUID requestId, UUID imageId, String fingerprint) {
        mapper.recordUpload(orderId.toString(), requestId.toString(), imageId.toString(), fingerprint);
    }
    @Override public void remove(UUID orderId, UUID imageId) { mapper.remove(orderId.toString(), imageId.toString()); }
    @Override public boolean contains(UUID orderId, UUID imageId) { return mapper.contains(orderId.toString(), imageId.toString()); }
    @Override public void insert(OrderImage image, byte[] content) {
        mapper.insert(new OrderImageMapper.Row(image.imageId().toString(), image.orderId().toString(), string(image.itemId()),
                image.contentType(), image.filename(), image.size(), image.width(), image.height(), image.uploadedBy().toString(),
                image.uploaderNameSnapshot(), image.uploadedAt(), image.processingVersion()), content);
    }
    @Override public void lockPackagesForCopy(List<UUID> packageIds) {
        mapper.lockPackagesForCopy(packageIds.stream().map(UUID::toString).toList());
    }
    @Override public Optional<OrderImage> copyPackageImage(UUID orderId, UUID targetItemId, UUID newImageId,
            UUID packageId, UUID sourceItemId, UUID sourceImageId, long selectedVersion, UUID importId,
            Actor actor, Instant now) {
        var row = mapper.copyPackageImage(orderId.toString(), targetItemId.toString(), newImageId.toString(),
                packageId.toString(), sourceItemId.toString(), sourceImageId.toString(), selectedVersion, string(importId),
                actor.accountId().toString(), actor.nickname(), now);
        return Optional.ofNullable(row).map(PostgresOrderImages::image);
    }
    @Override public List<OrderImage> list(UUID orderId) { return mapper.list(orderId.toString()).stream().map(PostgresOrderImages::image).toList(); }
    @Override public List<OrderImage> listForOrders(List<UUID> ids) {
        if (ids.isEmpty()) return List.of();
        return mapper.listForOrders(ids.stream().map(UUID::toString).toList()).stream().map(PostgresOrderImages::image).toList();
    }
    @Override public Optional<OrderImage> find(UUID orderId, UUID imageId) {
        return Optional.ofNullable(mapper.find(orderId.toString(), imageId.toString())).map(PostgresOrderImages::image);
    }
    @Override public Optional<Integer> processingVersion(UUID orderId, UUID imageId) {
        return Optional.ofNullable(mapper.processingVersion(orderId.toString(), imageId.toString()));
    }
    @Override public Optional<byte[]> content(UUID orderId, UUID imageId) {
        return Optional.ofNullable(mapper.content(orderId.toString(), imageId.toString())).map(OrderImageMapper.ContentRow::content);
    }
    private static String string(UUID id) { return id == null ? null : id.toString(); }
    private static OrderImage image(OrderImageMapper.Row row) {
        return new OrderImage(UUID.fromString(row.imageId()), UUID.fromString(row.orderId()),
                row.itemId() == null ? null : UUID.fromString(row.itemId()), row.contentType(), row.filename(), row.size(), row.width(), row.height(),
                UUID.fromString(row.uploadedBy()), row.uploaderNameSnapshot(), row.uploadedAt(), row.processingVersion());
    }
}

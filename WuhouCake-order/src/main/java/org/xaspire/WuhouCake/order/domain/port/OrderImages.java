package org.xaspire.WuhouCake.order.domain.port;

import java.util.*;
import java.time.Instant;
import org.xaspire.WuhouCake.order.domain.model.valobj.OrderValues.Actor;
import org.xaspire.WuhouCake.order.domain.model.valobj.OrderImage;

public interface OrderImages {
    /** 在当前写事务中锁定订单行；订单不存在时返回 false。 */
    boolean lockOrder(UUID orderId);
    /** 返回订单删除标记，订单不存在时返回空。 */
    Optional<Boolean> orderDeleted(UUID orderId);
    /** 数量只统计有效图片，存储用量包含已移除的图片。 */
    record Usage(int itemCount, int orderCount, long storedBytes) { }
    Usage usage(UUID orderId, UUID itemId);
    Optional<Integer> processingVersion(UUID orderId, UUID imageId);
    record Upload(UUID imageId, String fingerprint) { }
    Optional<Upload> findUpload(UUID orderId, UUID requestId);
    /** 按请求顺序返回本单仍有效的上传请求及对应商品。 */
    Map<UUID, UUID> uploadReceipts(UUID orderId, List<UUID> requestIds);
    void recordUpload(UUID orderId, UUID requestId, UUID imageId, String fingerprint);
    void insert(OrderImage image, byte[] content);
    /** 在建单事务内取得来源套餐共享锁，后续语句据此读取已提交的图片。 */
    void lockPackagesForCopy(List<UUID> packageIds);
    Optional<OrderImage> copyPackageImage(UUID orderId, UUID targetItemId, UUID newImageId, UUID packageId,
            UUID sourceItemId, UUID sourceImageId, long selectedVersion, UUID importId, Actor actor,
            Instant now);
    List<OrderImage> list(UUID orderId);
    List<OrderImage> listForOrders(List<UUID> ids);
    Optional<OrderImage> find(UUID orderId, UUID imageId);
    boolean contains(UUID orderId, UUID imageId);
    /** 按稳定 ID 读取原始内容，供已取得的导出快照使用；公开读取须先检查有效元数据。 */
    Optional<byte[]> content(UUID orderId, UUID imageId);
    void remove(UUID orderId, UUID imageId);
}

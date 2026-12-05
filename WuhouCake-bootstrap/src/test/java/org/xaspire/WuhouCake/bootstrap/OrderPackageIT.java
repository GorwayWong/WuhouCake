package org.xaspire.WuhouCake.bootstrap;

import com.fasterxml.jackson.databind.*;
import java.net.*;
import java.net.http.*;
import java.util.*;
import java.util.concurrent.*;
import java.io.*;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.*;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.xaspire.WuhouCake.bootstrap.integration.JwtTestKeys;
import org.xaspire.WuhouCake.identity.application.service.IdentityService;
import org.xaspire.WuhouCake.audit.domain.repository.Operations;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("integration")
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class OrderPackageIT {
    private static final String SCHEMA = "package_it_" + UUID.randomUUID().toString().replace("-", "");
    private static final String NAMESPACE = "wuhoucake:package-it:" + UUID.randomUUID();
    private static final String INITIAL = "Initial package test password!", PASSWORD = "Permanent package test password!";
    @DynamicPropertySource static void properties(DynamicPropertyRegistry r) {
        JwtTestKeys.properties(r); r.add("spring.flyway.default-schema", () -> SCHEMA); r.add("spring.flyway.schemas", () -> SCHEMA);
        r.add("spring.datasource.hikari.schema", () -> SCHEMA); r.add("wuhoucake.identity.redis-namespace", () -> NAMESPACE);
    }
    @LocalServerPort int port;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired StringRedisTemplate redis;
    @Autowired IdentityService identity;
    @Autowired javax.sql.DataSource dataSource;
    @MockitoSpyBean Operations operations;
    @MockitoSpyBean java.time.Clock clock;
    @MockitoSpyBean org.xaspire.WuhouCake.order.domain.port.OrderImageValidator imageValidator;
    @MockitoSpyBean org.xaspire.WuhouCake.order.domain.port.OrderPackages packageStore;
    Client manager, staff;
    @BeforeEach void setup() throws Exception {
        reset(operations, imageValidator, packageStore);
        jdbc.execute("TRUNCATE cake_order_package,audit_operation,identity_account_role,identity_account CASCADE"); clearRedis();
        identity.initializeAdministrator("MANAGER", "套餐店长", INITIAL);
        manager = new Client(); manager.login("MANAGER", INITIAL); manager.changePassword(INITIAL); manager.login("MANAGER", PASSWORD);
        staff = employee("STAFF", List.of("FRONT_DESK"), "STAFF");
    }
    @AfterAll void cleanup() { reset(operations); clearRedis(); jdbc.execute("DROP SCHEMA " + SCHEMA + " CASCADE"); }
    private void clearRedis() { var keys = redis.keys(NAMESPACE + ":*"); if (keys != null && !keys.isEmpty()) redis.delete(keys); }

    @Test void packageWritesNotifyOtherAccountsAndFailedOrRepeatedWritesDoNotNotify() throws Exception {
        try (var stream = staff.stream()) {
            String key = UUID.randomUUID().toString(); var body = bundle("协作套餐", 1);
            var created = manager.raw("POST", "/api/order-packages", body, key); assertEquals(201, created.statusCode(), created.body());
            String id = json.readTree(created.body()).at("/data/id").asText(); stream.changed(id, 0, false);
            assertEquals(201, manager.raw("POST", "/api/order-packages", body, key).statusCode()); stream.none();
            manager.data("PUT", "/api/order-packages/" + id, revised("协作套餐新版", 2, 0)); stream.changed(id, 1, false);
            assertEquals(409, manager.raw("PUT", "/api/order-packages/" + id, revised("旧覆盖", 1, 0)).statusCode()); stream.none();
            doThrow(new org.springframework.dao.DataAccessResourceFailureException("synthetic package audit unavailable")).when(operations).append(argThat(op -> op.action().startsWith("order.package_")));
            assertEquals(503, manager.raw("POST", "/api/order-packages", bundle("应回滚的套餐", 1)).statusCode());
            assertEquals(503, manager.raw("PUT", "/api/order-packages/" + id, revised("应回滚的修改", 3, 1)).statusCode());
            assertEquals(503, manager.raw("DELETE", "/api/order-packages/" + id + "?expectedVersion=1", null).statusCode()); stream.none();
            reset(operations);
            manager.data("DELETE", "/api/order-packages/" + id + "?expectedVersion=1", null); stream.changed(id, 2, true);
            manager.data("DELETE", "/api/order-packages/" + id + "?expectedVersion=1", null); stream.none();
        }
    }

    @Test void packageTotalsPreserveTheSubmittedValuesIndependentlyOfItems() throws Exception {
        var first = Map.of("itemId", UUID.randomUUID(), "name", "点心", "productType", "OTHER", "quantity", 2,
                "unitPriceCents", 1001, "memberPriceCents", 900, "attributes", Map.of("specification", "少糖"));
        var second = Map.of("itemId", UUID.randomUUID(), "name", "果汁", "productType", "OTHER", "quantity", 3, "unitPriceCents", 301);
        var command = Map.of("name", "汇总套餐", "items", List.of(first, second), "originalAmountCents", 999, "memberAmountCents", 999);
        var saved = manager.data("POST", "/api/order-packages", command);
        String id = saved.path("id").asText();
        assertEquals(999, saved.path("originalAmountCents").asLong()); assertEquals(999, saved.path("memberAmountCents").asLong());
        assertEquals(saved, manager.data("GET", "/api/order-packages/" + id, null));
        var updated = manager.data("PUT", "/api/order-packages/" + id, Map.of("name", "汇总套餐", "items", List.of(second), "expectedVersion", 0, "originalAmountCents", 0));
        assertEquals(0, updated.path("originalAmountCents").asLong()); assertTrue(updated.path("memberAmountCents").isNull());
        assertEquals(updated, manager.data("GET", "/api/order-packages/" + id, null));
    }

    @Test void packagePageKeepsItsTotalWhenAPackageIsDeletedDuringTheRead() throws Exception {
        String id = manager.data("POST", "/api/order-packages", bundle("套餐快照", 1)).path("id").asText();
        String path = "/api/order-packages?keyword=" + encode("套餐快照") + "&page=1&size=1";
        doAnswer(read -> {
            manager.data("DELETE", "/api/order-packages/" + id + "?expectedVersion=0", null);
            return read.callRealMethod();
        }).doCallRealMethod().when(packageStore).count("套餐快照");

        var before = staff.data("GET", path, null);
        assertEquals(id, before.at("/items/0/id").asText());
        assertEquals(1, before.path("total").asInt());

        var after = staff.data("GET", path, null);
        assertEquals(0, after.path("items").size());
        assertEquals(0, after.path("total").asInt());
    }

    @Test void managerMaintainsTemplatesAndStaffCanOnlyReadThem() throws Exception {
        var body = bundle("  下午茶  ", 1);
        assertEquals(401, new Client().raw("GET", "/api/order-packages", null).statusCode());
        assertEquals(403, staff.raw("POST", "/api/order-packages", body).statusCode());
        var created = manager.data("POST", "/api/order-packages", body); String id = created.path("id").asText();
        assertEquals("下午茶", created.path("name").asText()); assertEquals(0, created.path("version").asLong());
        assertEquals(0, created.at("/items/0/attributes").size()); assertTrue(created.at("/items/0/unitPriceCents").isNull()); assertTrue(created.at("/items/0/memberPriceCents").isNull());
        assertEquals(created, staff.data("GET", "/api/order-packages/" + id, null));
        assertEquals(1, staff.data("GET", "/api/order-packages?keyword=" + encode("下午") + "&size=1", null).path("total").asInt());
        var update = revised("新下午茶", 2, 0);
        assertEquals(403, staff.raw("PUT", "/api/order-packages/" + id, update).statusCode());
        assertEquals(403, staff.raw("DELETE", "/api/order-packages/" + id + "?expectedVersion=0", null).statusCode());
        var adminWithoutManager = employee("SYSADMIN", List.of("FRONT_DESK"), "SUPER_ADMIN");
        assertEquals(403, adminWithoutManager.raw("POST", "/api/order-packages", bundle("越权", 1)).statusCode());
        var saved = manager.data("PUT", "/api/order-packages/" + id, update);
        assertEquals(1, saved.path("version").asLong()); assertEquals(2, saved.at("/items/0/quantity").asInt());
        assertEquals(409, manager.raw("PUT", "/api/order-packages/" + id, revised("旧覆盖", 3, 0)).statusCode());
        assertEquals(409, manager.raw("DELETE", "/api/order-packages/" + id + "?expectedVersion=0", null).statusCode());
        assertEquals(saved, staff.data("GET", "/api/order-packages/" + id, null));
        manager.data("DELETE", "/api/order-packages/" + id + "?expectedVersion=1", null);
        assertEquals(404, staff.raw("GET", "/api/order-packages/" + id, null).statusCode());
        assertEquals(0, staff.data("GET", "/api/order-packages", null).path("total").asInt());
        assertEquals(true, jdbc.queryForObject("SELECT deleted_at IS NOT NULL FROM cake_order_package WHERE id=?::uuid", Boolean.class, id));
        manager.data("DELETE", "/api/order-packages/" + id + "?expectedVersion=1", null);
        assertEquals(3, jdbc.queryForObject("SELECT count(*) FROM audit_operation WHERE action LIKE 'order.package_%'", Integer.class));
        manager.data("POST", "/api/order-packages", bundle("新下午茶", 1));
    }
    @Test void uniqueNamesAndCreationKeysPreventDuplicatesIncludingConcurrentRequests() throws Exception {
        String key = UUID.randomUUID().toString(); var body = bundle("固定套餐", 1);
        var first = manager.raw("POST", "/api/order-packages", body, key); assertEquals(201, first.statusCode(), first.body());
        var retry = manager.raw("POST", "/api/order-packages", body, key); assertEquals(201, retry.statusCode(), retry.body());
        assertEquals(json.readTree(first.body()).at("/data/id"), json.readTree(retry.body()).at("/data/id"));
        assertEquals(409, manager.raw("POST", "/api/order-packages", bundle("固定套餐", 2), key).statusCode());
        assertCode("PACKAGE_NAME_CONFLICT", manager.raw("POST", "/api/order-packages", bundle(" 固定套餐 ", 1)));
        var other = manager.data("POST", "/api/order-packages", bundle("另一套餐", 1));
        assertCode("PACKAGE_NAME_CONFLICT", manager.raw("PUT", "/api/order-packages/" + other.path("id").asText(), revised("固定套餐", 1, 0)));
        assertEquals("另一套餐", staff.data("GET", "/api/order-packages/" + other.path("id").asText(), null).path("name").asText());
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var ready = new CountDownLatch(2); var go = new CountDownLatch(1);
            Callable<Integer> create = () -> { ready.countDown(); assertTrue(go.await(5, TimeUnit.SECONDS)); return manager.raw("POST", "/api/order-packages", bundle("并发套餐", 1)).statusCode(); };
            var a = executor.submit(create); var b = executor.submit(create); assertTrue(ready.await(5, TimeUnit.SECONDS)); go.countDown();
            assertEquals(Set.of(201, 409), Set.of(a.get(10, TimeUnit.SECONDS), b.get(10, TimeUnit.SECONDS)));
        }
        assertEquals(1, staff.data("GET", "/api/order-packages?keyword=" + encode("并发套餐"), null).path("total").asInt());
        String concurrentKey = UUID.randomUUID().toString();
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var a = executor.submit(() -> manager.raw("POST", "/api/order-packages", bundle("并发幂等套餐", 1), concurrentKey));
            var b = executor.submit(() -> manager.raw("POST", "/api/order-packages", bundle("并发幂等套餐", 1), concurrentKey));
            var firstResult = a.get(10, TimeUnit.SECONDS); var secondResult = b.get(10, TimeUnit.SECONDS);
            assertEquals(201, firstResult.statusCode(), firstResult.body()); assertEquals(201, secondResult.statusCode(), secondResult.body());
            assertEquals(json.readTree(firstResult.body()).at("/data/id"), json.readTree(secondResult.body()).at("/data/id"));
        }
        assertEquals(4, jdbc.queryForObject("SELECT count(*) FROM audit_operation WHERE action='order.package_created'", Integer.class));
    }
    @Test void validatesOptionalSpecificationsAndPaginatesWithoutLimitingPackageCount() throws Exception {
        assertEquals(400, manager.raw("POST", "/api/order-packages", bundle(" ", 1)).statusCode());
        assertEquals(400, manager.raw("POST", "/api/order-packages", Map.of("name", "空套餐", "items", List.of())).statusCode());
        for (var count : List.of(0, -1, 1.5)) assertEquals(400, manager.raw("POST", "/api/order-packages", bundle("无效数量", count)).statusCode());
        assertEquals(400, manager.raw("POST", "/api/order-packages", Map.of("name", "无类型", "items", List.of(Map.of("name", "蛋糕", "quantity", 1)))).statusCode());
        assertEquals(400, manager.raw("POST", "/api/order-packages", Map.of("name", "无效规格", "items", List.of(Map.of("name", "蛋糕", "productType", "CAKE", "quantity", 1, "attributes", Map.of("size", "8寸"))))).statusCode());
        assertEquals(400, manager.raw("POST", "/api/order-packages", Map.of("name", "不能保存蛋糕类型", "originalAmountCents", 0,
                "items", List.of(Map.of("itemId", UUID.randomUUID(), "name", "蛋糕", "productType", "CAKE", "quantity", 1)))).statusCode());
        for (int i = 0; i < 23; i++) manager.data("POST", "/api/order-packages", bundle("分页套餐" + i, 1));
        var first = staff.data("GET", "/api/order-packages?size=20", null); var second = staff.data("GET", "/api/order-packages?size=20&page=2", null);
        assertEquals(23, first.path("total").asInt()); assertEquals(20, first.path("items").size()); assertEquals(3, second.path("items").size());
        var ids = new HashSet<String>(); for (var row : first.path("items")) assertTrue(ids.add(row.path("id").asText()));
        for (var row : second.path("items")) assertTrue(ids.add(row.path("id").asText()));
        assertEquals(0, staff.data("GET", "/api/order-packages?keyword=%25", null).path("total").asInt());
    }
    @Test void auditFailureRollsBackCreatesUpdatesAndDeletesWithBeforeAfterEvidence() throws Exception {
        var created = manager.data("POST", "/api/order-packages", bundle("审计套餐", 1)); String id = created.path("id").asText();
        manager.data("PUT", "/api/order-packages/" + id, revised("新审计套餐", 2, 0));
        var log = manager.data("GET", "/api/admin/audit-logs?action=order.package_updated", null).at("/items/0");
        assertEquals(manager.id, log.path("actorId").asText());
        assertEquals("审计套餐", json.readTree(log.at("/details/before").asText()).path("name").asText());
        assertEquals("新审计套餐", json.readTree(log.at("/details/after").asText()).path("name").asText());
        String changeId = log.at("/details/changeId").asText();
        assertEquals(2, jdbc.queryForObject("SELECT (after_content->'items'->0->>'quantity')::int FROM cake_order_package_change WHERE id=?::uuid", Integer.class, changeId));
        var before = staff.data("GET", "/api/order-packages/" + id, null);
        doThrow(new org.springframework.dao.DataAccessResourceFailureException("synthetic package audit unavailable")).when(operations).append(argThat(op -> op.action().startsWith("order.package_")));
        assertEquals(503, manager.raw("POST", "/api/order-packages", bundle("应回滚", 1)).statusCode());
        assertEquals(503, manager.raw("PUT", "/api/order-packages/" + id, revised("应回滚", 3, 1)).statusCode());
        assertEquals(503, manager.raw("DELETE", "/api/order-packages/" + id + "?expectedVersion=1", null).statusCode());
        assertEquals(before, staff.data("GET", "/api/order-packages/" + id, null));
        assertEquals(1, staff.data("GET", "/api/order-packages", null).path("total").asInt());
        assertEquals(2, jdbc.queryForObject("SELECT count(*) FROM cake_order_package_change", Integer.class));
    }
    @Test void multipartPicturesAreAtomicIdempotentAndBoundToStableRows() throws Exception {
        var row = UUID.randomUUID(); var image = UUID.randomUUID(); var key = UUID.randomUUID().toString();
        var first = Map.of("itemId", row, "imageId", image, "productType", "OTHER", "name", "纸杯蛋糕", "quantity", 6, "unitPriceCents", 2000, "memberPriceCents", 0,
                "attributes", Map.of("specification", "香草\n六只装"));
        var second = Map.of("itemId", UUID.randomUUID(), "productType", "OTHER", "name", "果汁", "quantity", 2);
        var body = Map.of("name", "图文茶歇", "items", List.of(first, second), "originalAmountCents", 20000, "memberAmountCents", 18000);
        var picture = new ByteArrayOutputStream();
        javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(10, 10, java.awt.image.BufferedImage.TYPE_INT_RGB), "png", picture);
        var invalid = manager.multipart(body, image, new byte[]{1, 2, 3}, key);
        assertEquals(415, invalid.statusCode(), invalid.body());
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM cake_order_package", Integer.class));
        assertEquals(403, staff.multipart(body, image, picture.toByteArray(), key).statusCode());
        var created = manager.multipart(body, image, picture.toByteArray(), key);
        assertEquals(201, created.statusCode(), created.body());
        var saved = json.readTree(created.body()).path("data");
        assertEquals(saved, json.readTree(manager.multipart(body, image, picture.toByteArray(), key).body()).path("data"));
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM cake_order_package_image", Integer.class));
        assertEquals(18000, saved.path("memberAmountCents").asLong());
        assertEquals(20000, saved.path("originalAmountCents").asLong());
        var baker = employee("BAKER", List.of("BAKER"), "STAFF");
        var hidden = baker.data("GET", "/api/order-packages/" + saved.path("id").asText(), null);
        assertTrue(hidden.path("originalAmountCents").isNull());
        assertTrue(hidden.path("memberAmountCents").isNull());
        assertTrue(hidden.at("/items/0/unitPriceCents").isNull());
        assertTrue(hidden.at("/items/0/memberPriceCents").isNull());
        assertEquals(2000, saved.at("/items/0/unitPriceCents").asInt());
        assertEquals(0, saved.at("/items/0/memberPriceCents").asInt());
        String path = "/api/order-packages/" + saved.path("id").asText();
        String imagePath = path + "/items/" + row + "/images/" + image;
        assertEquals(401, new Client().raw("GET", imagePath, null).statusCode());
        assertEquals(404, staff.raw("GET", path + "/items/" + second.get("itemId") + "/images/" + image, null).statusCode());
        assertEquals(200, staff.raw("GET", imagePath, null).statusCode());
        var update = new LinkedHashMap<String, Object>(body); update.put("expectedVersion", 0); update.put("items", List.of(second, first));
        var reordered = manager.data("PUT", path, update);
        assertEquals(row.toString(), reordered.at("/items/1/itemId").asText());
        assertEquals(200, staff.raw("GET", imagePath, null).statusCode());
        update.put("expectedVersion", 1); update.put("items", List.of(second));
        manager.data("PUT", path, update);
        assertEquals(404, staff.raw("GET", imagePath, null).statusCode());
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM cake_order_package_image", Integer.class));
        update.put("expectedVersion", 2); update.put("items", List.of(first, second));
        var restored = manager.multipart("PUT", path, update, Map.of(image, picture.toByteArray()), key);
        assertEquals(200, restored.statusCode(), restored.body());
        assertEquals(404, staff.raw("GET", imagePath + "?selectedVersion=0", null).statusCode());
        assertEquals(200, staff.raw("GET", imagePath + "?selectedVersion=3", null).statusCode());
    }

    @Test void sixPackageImagesCommitWithOrderAndReplayIndependentlyOfTemplate() throws Exception {
        var pictures = new LinkedHashMap<UUID, byte[]>();
        var rows = new ArrayList<Map<String, Object>>();
        var targets = new ArrayList<Map<String, Object>>();
        var selections = new LinkedHashMap<UUID, Map<String, Object>>();
        for (int i = 0; i < 6; i++) {
            var image = UUID.randomUUID();
            var bytes = new ByteArrayOutputStream();
            javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(12+i, 10, java.awt.image.BufferedImage.TYPE_INT_RGB), "png", bytes);
            pictures.put(image, bytes.toByteArray());
            rows.add(Map.of("itemId", UUID.randomUUID(), "imageId", image, "name", "套餐商品" + i, "productType", "OTHER", "quantity", 1));
            targets.add(Map.of("itemId", UUID.randomUUID(), "name", "订单款式" + i, "productType", "OTHER", "quantity", 1));
        }
        var saved = manager.multipart(Map.of("name", "六图套餐", "items", rows), pictures, UUID.randomUUID().toString());
        assertEquals(201, saved.statusCode(), saved.body());
        String packageId = json.readTree(saved.body()).at("/data/id").asText();
        for (int i = 0; i < rows.size(); i++) {
            var row = rows.get(i);
            selections.put((UUID) targets.get(i).get("itemId"), Map.of("packageId", packageId,
                    "itemId", row.get("itemId"), "imageId", row.get("imageId"), "packageVersion", 0));
        }
        manager.data("PUT", "/api/order-packages/" + packageId, Map.of("expectedVersion", 0, "name", "调价套餐", "originalAmountCents", 12000, "items", rows));
        Collections.reverse(targets);
        var order = Map.of("customer", Map.of("phone", "13800003321"), "fulfillment",
                Map.of("type", "PICKUP", "requestedReceiveDate", "2026-12-05"), "items", targets, "packageImages", selections);
        var key = UUID.randomUUID().toString();
        var last = selections.lastEntry();
        selections.put(last.getKey(), Map.of("packageId", packageId, "itemId", rows.getFirst().get("itemId"),
                "imageId", last.getValue().get("imageId"), "packageVersion", 0));
        var rejected = manager.raw("POST", "/api/orders", order, key);
        assertEquals(409, rejected.statusCode(), rejected.body());
        assertEquals("PACKAGE_IMAGE_CHANGED", json.readTree(rejected.body()).path("code").asText());
        assertEquals(last.getKey().toString(), json.readTree(rejected.body()).at("/data/itemId").asText());
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM cake_order_item WHERE id=?::uuid", Integer.class, last.getKey()));
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM cake_order_creation WHERE request_id=?::uuid", Integer.class, key));
        selections.put(last.getKey(), last.getValue());
        String id;
        try (var stream = staff.stream()) {
            var created = manager.raw("POST", "/api/orders", order, key);
            assertEquals(201, created.statusCode(), created.body());
            id = json.readTree(created.body()).at("/data/orderId").asText();
            var event = stream.events.poll(5, TimeUnit.SECONDS);
            assertNotNull(event);
            assertEquals("order.changed", event.name());
            assertEquals(id, event.data().path("orderId").asText());
            assertEquals("CREATED", event.data().path("changeType").asText());
            stream.none();
        }
        manager.data("DELETE", "/api/order-packages/" + packageId + "?expectedVersion=1", null);
        var replay = manager.raw("POST", "/api/orders", order, key);
        assertEquals(201, replay.statusCode(), replay.body());
        assertEquals(id, json.readTree(replay.body()).at("/data/orderId").asText());
        var images = staff.data("GET", "/api/orders/" + id + "/images", null);
        assertEquals(6, images.size());
        for (var image : images) {
            int index = image.path("width").asInt() - 12;
            assertEquals(10, image.path("height").asInt());
            assertEquals(targets.get(5-index).get("itemId").toString(), image.path("itemId").asText());
            assertEquals(200, staff.raw("GET", "/api/orders/" + id + "/images/" + image.path("imageId").asText(), null).statusCode());
        }
        assertEquals(6, jdbc.queryForObject("SELECT count(*) FROM cake_order_activity WHERE order_id=?::uuid AND type='IMAGE_ADDED'", Integer.class, id));
        assertEquals(200, manager.raw("POST", "/api/orders/" + id + "/exports/xlsx", null).statusCode());
        selections.remove(last.getKey());
        assertCode("IDEMPOTENCY_KEY_CONFLICT", manager.raw("POST", "/api/orders", order, key));
    }

    @Test void snapshotVersionsShareBytesUntilImageContentChanges() throws Exception {
        var item = UUID.randomUUID();
        var firstImage = UUID.randomUUID();
        var row = new LinkedHashMap<String,Object>(Map.of("itemId", item, "imageId", firstImage,
                "name", "点心", "productType", "OTHER", "quantity", 1));
        var body = new LinkedHashMap<String,Object>(Map.of("name", "下午茶", "items", List.of(row), "originalAmountCents", 100));
        var file = new ByteArrayOutputStream();
        javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(10, 8, java.awt.image.BufferedImage.TYPE_INT_RGB), "png", file);
        var created = manager.multipart(body, firstImage, file.toByteArray(), UUID.randomUUID().toString());
        assertEquals(201, created.statusCode(), created.body());
        var id = UUID.fromString(json.readTree(created.body()).at("/data/id").asText());
        String path = "/api/order-packages/" + id;
        var draft = UUID.randomUUID();
        var key = UUID.randomUUID().toString();
        assertEquals(200, staff.raw("POST", path + "/imports", Map.of("draftId", draft, "version", 0), key).statusCode());
        String oldPath = path + "/items/" + item + "/images/" + firstImage + "?importId=" + key;
        var original = staff.raw("GET", oldPath, null);
        assertEquals(200, original.statusCode());
        body.put("name", "周末下午茶"); body.put("originalAmountCents", 200); body.put("expectedVersion", 0);
        row.put("attributes", Map.of("specification", "分开装"));
        manager.data("PUT", path, body);
        staff.data("POST", path + "/imports", Map.of("draftId", draft, "version", 1));
        assertEquals(2, jdbc.queryForObject("SELECT count(*) FROM cake_package_snapshot_image WHERE package_id=?", Integer.class, id));
        String blobs = "SELECT count(*) FROM cake_package_snapshot_blob b WHERE EXISTS (SELECT FROM cake_package_snapshot_image i WHERE i.package_id=? AND i.content_hash=b.content_hash)";
        assertEquals(1, jdbc.queryForObject(blobs, Integer.class, id));

        // 重选相同文件会产生新的图片 ID，仍可共用内容。
        var reselected = UUID.randomUUID();
        row.put("imageId", reselected); body.put("expectedVersion", 1);
        assertEquals(200, manager.multipart("PUT", path, body, Map.of(reselected, file.toByteArray()), UUID.randomUUID().toString(), "renamed.png").statusCode());
        var renamedKey = UUID.randomUUID().toString();
        assertEquals(200, staff.raw("POST", path + "/imports", Map.of("draftId", draft, "version", 2), renamedKey).statusCode());
        var renamed = staff.raw("GET", path + "/items/" + item + "/images/" + reselected + "?importId=" + renamedKey, null);
        assertEquals(200, renamed.statusCode());
        assertTrue(renamed.headers().firstValue("Content-Disposition").orElseThrow().contains("renamed.png"));
        assertEquals(original.body(), renamed.body());
        assertEquals(1, jdbc.queryForObject(blobs, Integer.class, id));
        var replacement = UUID.randomUUID();
        row.put("imageId", replacement); body.put("expectedVersion", 2); file.reset();
        javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(16, 8, java.awt.image.BufferedImage.TYPE_INT_RGB), "png", file);
        assertEquals(200, manager.multipart("PUT", path, body, Map.of(replacement, file.toByteArray()), UUID.randomUUID().toString()).statusCode());
        var newKey = UUID.randomUUID().toString();
        assertEquals(200, staff.raw("POST", path + "/imports", Map.of("draftId", draft, "version", 3), newKey).statusCode());
        assertEquals(2, jdbc.queryForObject(blobs, Integer.class, id));
        manager.data("DELETE", path + "?expectedVersion=3", null);
        assertEquals(original.body(), staff.raw("GET", oldPath, null).body());
        var newer = staff.raw("GET", path + "/items/" + item + "/images/" + replacement + "?importId=" + newKey, null);
        assertEquals(200, newer.statusCode()); assertNotEquals(original.body(), newer.body());
    }

    @Test void simultaneousImportsOfDifferentPackagesCanShareTheSameImage() throws Exception {
        var picture = new java.awt.image.BufferedImage(18, 12, java.awt.image.BufferedImage.TYPE_INT_RGB);
        picture.setRGB(1, 1, UUID.randomUUID().hashCode());
        var file = new ByteArrayOutputStream();
        javax.imageio.ImageIO.write(picture, "png", file);
        var paths = new ArrayList<String>();
        var ids = new ArrayList<UUID>();
        for (var name : List.of("茶点", "茶会")) {
            var image = UUID.randomUUID();
            var row = Map.of("itemId", UUID.randomUUID(), "imageId", image, "productType", "OTHER", "quantity", 1, "name", name);
            var created = manager.multipart(Map.of("name", name, "items", List.of(row)), image, file.toByteArray(), UUID.randomUUID().toString());
            assertEquals(201, created.statusCode(), created.body());
            var id = UUID.fromString(json.readTree(created.body()).at("/data/id").asText());
            ids.add(id); paths.add("/api/order-packages/" + id + "/imports");
        }
        var start = new CyclicBarrier(2);
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var jobs = paths.stream().map(path -> pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return staff.raw("POST", path, Map.of("draftId", UUID.randomUUID(), "version", 0));
            })).toList();
            for (var job : jobs) {
                var response = job.get(10, TimeUnit.SECONDS);
                assertEquals(200, response.statusCode(), response.body());
            }
        }
        assertEquals(2, jdbc.queryForObject("SELECT count(*) FROM cake_package_snapshot_image_data WHERE package_id IN (?,?)",
                Integer.class, ids.get(0), ids.get(1)));
        assertEquals(1, jdbc.queryForObject("SELECT count(DISTINCT content_hash) FROM cake_package_snapshot_image WHERE package_id IN (?,?)",
                Integer.class, ids.get(0), ids.get(1)));
    }

    @Test void deletingANeverEditedPackageShowsTheDeletingEmployee() throws Exception {
        var id = manager.data("POST", "/api/order-packages", bundle("直接删除", 1)).path("id").asText();
        var draft = UUID.randomUUID();
        staff.data("POST", "/api/order-packages/" + id + "/imports", Map.of("draftId", draft, "version", 0));
        manager.data("DELETE", "/api/order-packages/" + id + "?expectedVersion=0", null);
        var change = staff.data("GET", "/api/order-packages/imports/" + draft + "/changes", null).get(0);
        assertTrue(change.path("deleted").asBoolean());
        assertEquals("套餐店长", change.path("actorName").asText());
    }

    @Test void confirmedImportsUseOneCommittedSnapshotWhileManagerWithdrawsAnImage() throws Exception {
        var itemId = UUID.randomUUID();
        var imageId = UUID.randomUUID();
        var png = new ByteArrayOutputStream();
        javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(12, 8, java.awt.image.BufferedImage.TYPE_INT_RGB), "png", png);
        var item = Map.of("name", "少糖点心", "itemId", itemId, "imageId", imageId, "productType", "OTHER", "quantity", 1);
        var saved = manager.multipart(Map.of("name", "旧套餐", "items", List.of(item), "originalAmountCents", 800),
                imageId, png.toByteArray(), UUID.randomUUID().toString());
        assertEquals(201, saved.statusCode(), saved.body());
        var id = UUID.fromString(json.readTree(saved.body()).at("/data/id").asText());
        var path = "/api/order-packages/" + id;
        var draft = UUID.randomUUID();
        var key = UUID.randomUUID().toString();
        var input = Map.of("version", 0, "draftId", draft);
        var changePath = "/api/order-packages/imports/" + draft + "/changes";
        var imagePath = path + "/items/" + itemId + "/images/" + imageId + "?importId=" + key;
        var unchanged = manager.data("PUT", path, Map.of("name", "旧套餐", "expectedVersion", 0,
                "originalAmountCents", 800, "items", List.of(item)));
        assertEquals(0, unchanged.path("version").asInt());
        var writing = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        doAnswer(call -> {
            call.callRealMethod(); writing.countDown();
            assertTrue(release.await(15, TimeUnit.SECONDS)); return null;
        }).when(packageStore).cleanImages(id);
        var target = UUID.randomUUID();
        var order = Map.of("customer", Map.of("phone", "13800003876"), "fulfillment",
                Map.of("type", "PICKUP", "requestedReceiveDate", "2026-12-05"),
                "items", List.of(Map.of("itemId", target, "name", "少糖点心", "productType", "OTHER", "quantity", 1)),
                "packageImages", Map.of(target, Map.of("packageId", id, "itemId", itemId, "imageId", imageId,
                        "packageVersion", 0, "importId", key)), "packageImportIds", List.of(key));
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var edit = pool.submit(() -> manager.raw("PUT", path, Map.of("name", "新版", "expectedVersion", 0,
                    "items", List.of(Map.of("name", "新商品", "itemId", itemId, "productType", "OTHER", "quantity", 2)))));
            try {
                assertTrue(writing.await(5, TimeUnit.SECONDS));
                var first = pool.submit(() -> staff.raw("POST", path + "/imports", input, key));
                var replay = staff.raw("POST", path + "/imports", input, key);
                assertEquals(200, replay.statusCode(), replay.body());
                assertEquals(json.readTree(replay.body()).path("data"), json.readTree(first.get().body()).path("data"));
                assertEquals("旧套餐", json.readTree(replay.body()).at("/data/name").asText());
                var anotherCopy = staff.raw("POST", path + "/imports", input);
                assertEquals(200, anotherCopy.statusCode(), anotherCopy.body());
                assertEquals(0, staff.data("GET", changePath, null).size());
                var created = staff.raw("POST", "/api/orders", order);
                assertEquals(201, created.statusCode(), created.body());
            } finally { release.countDown(); }
            assertEquals(200, edit.get().statusCode());
        }
        var update = staff.data("GET", changePath, null).get(0);
        assertEquals("套餐店长", update.path("actorName").asText());
        assertEquals(1, update.path("version").asInt());
        assertFalse(update.path("updatedAt").asText().isBlank());
        var deletingManager = employee("SECOND", List.of("STORE_MANAGER"), "STAFF");
        deletingManager.data("DELETE", path + "?expectedVersion=1", null);
        var deletion = staff.data("GET", changePath, null).get(0);
        assertTrue(deletion.path("deleted").asBoolean());
        assertEquals("SECOND", deletion.path("actorName").asText());
        assertEquals(200, staff.raw("POST", path + "/imports", input, key).statusCode());
        assertEquals(404, staff.raw("POST", path + "/imports", input).statusCode());
        assertEquals(200, staff.raw("GET", imagePath, null).statusCode());
        assertEquals(404, manager.raw("GET", imagePath, null).statusCode());
        assertEquals(0, manager.data("GET", changePath, null).size());
        assertEquals(2, jdbc.queryForObject("SELECT count(*) FROM cake_order_package_import WHERE draft_id=?", Integer.class, draft));
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM cake_package_snapshot_image WHERE package_id=?", Integer.class, id));
        assertArrayEquals(jdbc.queryForObject("SELECT content FROM cake_package_snapshot_image_data WHERE package_id=?", byte[].class, id),
                jdbc.queryForObject("SELECT content FROM cake_order_image WHERE item_id=?", byte[].class, target));
        var next = new HashMap<String,Object>(order);
        var second = UUID.randomUUID();
        next.put("items", List.of(Map.of("itemId", second, "name", "旧款", "productType", "OTHER", "quantity", 1)));
        next.put("customer", Map.of("phone", "13800003976"));
        next.put("packageImages", Map.of(second, ((Map<?,?>)order.get("packageImages")).get(target)));
        next.put("packageImportIds", List.of(UUID.randomUUID()));
        var invalidSource = staff.raw("POST", "/api/orders", next);
        assertEquals(400, invalidSource.statusCode(), invalidSource.body());
        assertEquals("VALIDATION_FAILED", json.readTree(invalidSource.body()).path("code").asText());
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM cake_order_item WHERE id=?", Integer.class, second));
        next.put("packageImportIds", List.of(key));
        assertEquals(201, staff.raw("POST", "/api/orders", next).statusCode());
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {true, false})
    void orderWaitingForPackageEditUsesCommittedImageSelection(boolean withdrawImage) throws Exception {
        var sourceItem = UUID.randomUUID();
        var sourceImage = UUID.randomUUID();
        var target = UUID.randomUUID();
        var item = new LinkedHashMap<String, Object>(Map.of("name", "点心", "itemId", sourceItem,
                "imageId", sourceImage, "productType", "OTHER", "quantity", 1));
        var png = new ByteArrayOutputStream();
        javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(12, 8, java.awt.image.BufferedImage.TYPE_INT_RGB), "png", png);
        var saved = manager.multipart(Map.of("name", "点心套餐", "items", List.of(item)), sourceImage, png.toByteArray(), UUID.randomUUID().toString());
        assertEquals(201, saved.statusCode(), saved.body());
        var id = UUID.fromString(json.readTree(saved.body()).at("/data/id").asText());
        var writerPid = new CompletableFuture<Integer>();
        var commit = new CountDownLatch(1);
        doAnswer(call -> {
            call.callRealMethod();
            writerPid.complete(jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class));
            assertTrue(commit.await(10, TimeUnit.SECONDS));
            return null;
        }).when(packageStore).cleanImages(id);
        var source = Map.of("packageId", id, "itemId", sourceItem, "imageId", sourceImage, "packageVersion", 0);
        var order = Map.of("customer", Map.of("phone", "13800003456"), "fulfillment",
                Map.of("type", "PICKUP", "requestedReceiveDate", "2026-12-05"),
                "items", List.of(Map.of("itemId", target, "name", "点心", "productType", "OTHER", "quantity", 1)),
                "packageImages", Map.of(target, source));
        if (withdrawImage) item.remove("imageId");
        try (var clients = Executors.newVirtualThreadPerTaskExecutor()) {
            var edit = clients.submit(() -> manager.raw("PUT", "/api/order-packages/" + id, Map.of(
                    "expectedVersion", 0, "name", "点心套餐", "originalAmountCents", 15000, "items", List.of(item))));
            var pid = writerPid.get(5, TimeUnit.SECONDS);
            var create = clients.submit(() -> staff.raw("POST", "/api/orders", order));
            try {
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
                while (!jdbc.queryForObject("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE ?=ANY(pg_blocking_pids(pid)))", Boolean.class, pid)) {
                    assertTrue(System.nanoTime() < deadline, "建单应在套餐编辑事务提交前等待");
                    Thread.sleep(20);
                }
            } finally { commit.countDown(); }
            assertEquals(200, edit.get(5, TimeUnit.SECONDS).statusCode());
            var result = create.get(5, TimeUnit.SECONDS);
            if (withdrawImage) {
                assertEquals(409, result.statusCode(), result.body());
                assertCode("PACKAGE_IMAGE_CHANGED", result);
                assertEquals(target.toString(), json.readTree(result.body()).at("/data/itemId").asText());
                assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM cake_order_item WHERE id=?", Integer.class, target));
            } else {
                assertEquals(201, result.statusCode(), result.body());
                assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM cake_order_image WHERE item_id=?", Integer.class, target));
            }
        } finally { commit.countDown(); }
    }

    @Test void copiesToDifferentProductsShareTheOrderCountAndStorageLimits() throws Exception {
        var sourceItem = UUID.randomUUID();
        var imageId = UUID.randomUUID();
        var row = Map.of("name", "点心", "itemId", sourceItem, "imageId", imageId, "productType", "OTHER", "quantity", 1);
        var raster = new java.awt.image.BufferedImage(512, 512, java.awt.image.BufferedImage.TYPE_INT_ARGB);
        var pixels = new Random(1).ints(512 * 512).toArray();
        raster.setRGB(0, 0, 512, 512, pixels, 0, 512);
        var png = new ByteArrayOutputStream();
        javax.imageio.ImageIO.write(raster, "png", png);
        var saved = manager.multipart(Map.of("name", "带图点心", "items", List.of(row)), imageId, png.toByteArray(), UUID.randomUUID().toString());
        assertEquals(201, saved.statusCode(), saved.body());
        var source = Map.of("packageId", json.readTree(saved.body()).at("/data/id").asText(), "itemId", sourceItem, "imageId", imageId, "packageVersion", 0);
        var selections = new LinkedHashMap<UUID, Object>();
        var items = new ArrayList<Map<String, Object>>();
        for (int i = 0; i < 41; i++) {
            var id = UUID.randomUUID();
            selections.put(id, source);
            items.add(Map.of("name", "独立款式" + i, "itemId", id, "quantity", 1, "productType", "OTHER"));
        }
        var order = Map.of("customer", Map.of("phone", "13800003322"), "fulfillment", Map.of("type", "PICKUP",
                "requestedReceiveDate", "2026-12-05"), "items", items, "packageImages", selections);
        var key = UUID.randomUUID().toString();
        assertCode("ORDER_IMAGE_COUNT_EXCEEDED", manager.raw("POST", "/api/orders", order, key));
        selections.pollLastEntry();
        assertCode("ORDER_IMAGE_STORAGE_EXCEEDED", manager.raw("POST", "/api/orders", order, key));
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM cake_order WHERE customer_phone='13800003322'", Integer.class));
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM cake_order_creation WHERE request_id=?::uuid", Integer.class, key));
        while (selections.size() > 1) selections.pollLastEntry();
        assertEquals(201, manager.raw("POST", "/api/orders", order, key).statusCode());
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM cake_order WHERE customer_phone='13800003322'", Integer.class));
    }

    @Test void onlyAuthorizedRequestsReachAdmissionAndSixteenPartsCanBeSaved() throws Exception {
        var picture = new ByteArrayOutputStream();
        javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(10, 10, java.awt.image.BufferedImage.TYPE_INT_RGB), "png", picture);
        var images = new LinkedHashMap<UUID, byte[]>();
        var items = new ArrayList<Map<String, Object>>();
        for (int i = 0; i < 16; i++) {
            var image = UUID.randomUUID();
            images.put(image, picture.toByteArray());
            items.add(Map.of("itemId", UUID.randomUUID(), "imageId", image, "name", "商品" + i, "productType", "OTHER", "quantity", 1));
        }
        var entered = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        doAnswer(invocation -> {
            entered.countDown();
            assertTrue(resume.await(10, TimeUnit.SECONDS));
            return invocation.callRealMethod();
        }).when(imageValidator).validate(any(), any());
        var command = Map.of("name", "十六图套餐", "items", items);
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var first = executor.submit(() -> manager.multipart(command, images, UUID.randomUUID().toString()));
            try {
                assertTrue(entered.await(5, TimeUnit.SECONDS));
                assertEquals(401, new Client().multipart(command, Map.of(), UUID.randomUUID().toString()).statusCode());
                assertEquals(403, staff.multipart(command, Map.of(), UUID.randomUUID().toString()).statusCode());
                var busy = manager.multipart(command, Map.of(), UUID.randomUUID().toString());
                assertEquals(503, busy.statusCode(), busy.body());
                assertEquals("IMAGE_PROCESSING_BUSY", json.readTree(busy.body()).path("code").asText());
            } finally { resume.countDown(); }
            assertEquals(201, first.get(10, TimeUnit.SECONDS).statusCode());
        }
        assertEquals(16, jdbc.queryForObject("SELECT count(*) FROM cake_order_package_image", Integer.class));
        var oversized = manager.multipart(Map.of("name", "x".repeat(256 * 1024), "items", items), Map.of(), UUID.randomUUID().toString());
        assertEquals(413, oversized.statusCode(), oversized.body());
        assertEquals("UPLOAD_PART_TOO_LARGE", json.readTree(oversized.body()).path("code").asText());
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM cake_order_package", Integer.class));
        assertEquals(201, manager.multipart(bundle("拒绝后继续", 1), Map.of(), UUID.randomUUID().toString()).statusCode());
    }

    @Test void sevenPicturesPrepareOutsideTransactionsAndFailedBatchDoesNotPartiallyCommit() throws Exception {
        var images = new LinkedHashMap<UUID, byte[]>();
        var items = new ArrayList<Map<String, Object>>();
        var bytes = new ByteArrayOutputStream();
        javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(20, 10, java.awt.image.BufferedImage.TYPE_INT_RGB), "png", bytes);
        for (int i = 0; i < 7; i++) {
            var id = UUID.randomUUID(); images.put(id, bytes.toByteArray());
            items.add(Map.of("itemId", UUID.randomUUID(), "imageId", id, "name", "商品" + i, "productType", "OTHER", "quantity", 1));
        }
        var body = Map.of("name", "七图套餐", "items", items);
        var calls = new java.util.concurrent.atomic.AtomicInteger();
        doAnswer(invocation -> {
            assertFalse(org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive());
            if (calls.incrementAndGet() == 7) throw new org.xaspire.WuhouCake.order.domain.model.valobj.OrderFailure("IMAGE_PROCESSING_TIMEOUT");
            return invocation.callRealMethod();
        }).when(imageValidator).validate(any(), any());
        String key = UUID.randomUUID().toString();
        var failure = manager.multipart(body, images, key);
        assertEquals(503, failure.statusCode(), failure.body()); assertEquals(7, calls.get());
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM cake_order_package", Integer.class));
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM cake_order_package_image", Integer.class));
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM cake_order_package_change", Integer.class));
        reset(imageValidator); calls.set(0);
        var timestamp = java.time.Instant.now().truncatedTo(java.time.temporal.ChronoUnit.MICROS).plusNanos(879);
        doReturn(timestamp).when(clock).instant();
        doAnswer(invocation -> {
            assertFalse(org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive());
            calls.incrementAndGet(); return invocation.callRealMethod();
        }).when(imageValidator).validate(any(), any());
        var created = manager.multipart(body, images, key); assertEquals(201, created.statusCode(), created.body());
        assertEquals(7, calls.get());
        var replay = manager.multipart(body, images, key); assertEquals(201, replay.statusCode(), replay.body());
        assertEquals(created.body(), replay.body()); assertEquals(7, calls.get(), "committed retry must not decode again");
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM cake_order_package", Integer.class));
        assertEquals(7, jdbc.queryForObject("SELECT count(*) FROM cake_order_package_image", Integer.class));
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM cake_order_package WHERE updated_at < created_at", Integer.class));
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM cake_order_package_change", Integer.class));
        images.put(images.keySet().iterator().next(), new byte[]{1, 2, 3});
        assertCode("PACKAGE_CREATION_CONFLICT", manager.multipart(body, images, key));
        assertEquals(7, calls.get());
        verify(packageStore, never()).image(any(), any(), any(), any());
    }

    @Test void largePackageChangesKeepFullAuditSnapshots() throws Exception {
        String requirements = "通用商品要求".repeat(300);
        var content = Map.of("name", "大型套餐", "originalAmountCents", 10000, "items", java.util.stream.IntStream.range(0, 25).mapToObj(i ->
                Map.of("itemId", UUID.randomUUID(), "name", "商品" + i, "productType", "OTHER", "quantity", 1, "attributes", Map.of("specification", requirements))).toList());
        var saved = manager.data("POST", "/api/order-packages", content);
        var log = manager.data("GET", "/api/admin/audit-logs?action=order.package_created", null).at("/items/0");
        String snapshot = jdbc.queryForObject("SELECT after_content::text FROM cake_order_package_change WHERE id=?::uuid", String.class, log.at("/details/changeId").asText());
        assertEquals(saved.path("items"), json.readTree(snapshot).path("items"));
        assertEquals(25, saved.path("items").size());
    }
    @Test void migrationPreservesHistoricalPackagesAndStopsOnDuplicateNames() {
        String schema = "package_upgrade_" + UUID.randomUUID().toString().replace("-", "");
        try {
            org.flywaydb.core.Flyway.configure().dataSource(dataSource).locations("classpath:db/migration").schemas(schema).defaultSchema(schema).target("17").load().migrate();
            String originalId = UUID.randomUUID().toString();
            String content = "[{\"name\":\"面包\",\"productType\":\"BREAD\",\"quantity\":6,\"attributes\":{\"specification\":\"小份\"}}]";
            jdbc.update("INSERT INTO " + schema + ".cake_order_package(id,name,items) VALUES (?::uuid,?,?::jsonb)", originalId, "旧套餐", content);
            jdbc.update("INSERT INTO " + schema + ".cake_order_package(id,name,items) VALUES (?::uuid,?,?::jsonb)", UUID.randomUUID().toString(), " 旧套餐 ", content);
            var upgrade = org.flywaydb.core.Flyway.configure().dataSource(dataSource).locations("classpath:db/migration").schemas(schema).defaultSchema(schema).load();
            assertThrows(org.flywaydb.core.api.FlywayException.class, upgrade::migrate);
            assertEquals(2, jdbc.queryForObject("SELECT count(*) FROM " + schema + ".cake_order_package", Integer.class));
            assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM information_schema.columns WHERE table_schema=? AND table_name='cake_order_package' AND column_name='version'", Integer.class, schema));
            jdbc.update("UPDATE " + schema + ".cake_order_package SET name='旧套餐二' WHERE name=' 旧套餐 '");
            upgrade.migrate();
            assertEquals(2, jdbc.queryForObject("SELECT count(*) FROM " + schema + ".cake_order_package WHERE version=0 AND updated_at=created_at AND deleted_at IS NULL", Integer.class));
            assertEquals("OTHER", jdbc.queryForObject("SELECT items->0->>'productType' FROM " + schema + ".cake_order_package WHERE id=?::uuid", String.class, originalId));
            assertEquals("小份", jdbc.queryForObject("SELECT items->0->'attributes'->>'specification' FROM " + schema + ".cake_order_package WHERE id=?::uuid", String.class, originalId));
            assertNotNull(jdbc.queryForObject("SELECT items->0->>'itemId' FROM " + schema + ".cake_order_package WHERE id=?::uuid", String.class, originalId));
        } finally { jdbc.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE"); }
    }
    @Test void existingPackagePngAndJpegRetainTheirBytesAndDimensions() throws Exception {
        String schema = "package_dimensions_" + UUID.randomUUID().toString().replace("-", "");
        try {
            var config = org.flywaydb.core.Flyway.configure().dataSource(dataSource).locations("classpath:db/migration")
                    .schemas(schema).defaultSchema(schema);
            config.target("44").load().migrate();
            var originals = new LinkedHashMap<UUID, byte[]>();
            for (String format : List.of("png", "jpeg")) {
                var id = UUID.randomUUID();
                var itemId = UUID.randomUUID();
                var imageId = UUID.randomUUID();
                var item = Map.of("itemId", itemId, "imageId", imageId, "productType", "OTHER", "name", format, "quantity", 1);
                jdbc.update("INSERT INTO " + schema + ".cake_order_package(id,name,items,updated_at) VALUES (?,?,?::jsonb,now())",
                        id, format, json.writeValueAsString(List.of(item)));
                var output = new ByteArrayOutputStream();
                javax.imageio.ImageIO.write(new java.awt.image.BufferedImage(29, 13, java.awt.image.BufferedImage.TYPE_INT_RGB), format, output);
                originals.put(imageId, output.toByteArray());
                jdbc.update("INSERT INTO " + schema + ".cake_order_package_image(package_id,item_id,image_id,filename,content_type,content,fingerprint) VALUES (?,?,?,?,?,?,?)",
                        id, itemId, imageId, "old." + format, "image/" + format, output.toByteArray(), "old");
            }
            config.target("45").load().migrate();
            for (var original : originals.entrySet())
                assertArrayEquals(original.getValue(), jdbc.queryForObject("SELECT content FROM " + schema +
                        ".cake_order_package_image WHERE image_id=? AND width=29 AND height=13 AND introduced_version=0", byte[].class, original.getKey()));
            var legacyWrite = assertThrows(org.springframework.dao.DataIntegrityViolationException.class, () -> jdbc.update(
                    "INSERT INTO " + schema + ".cake_order_package_image(package_id,item_id,image_id,filename,content_type,content,fingerprint) " +
                    "SELECT package_id,?,?,'replacement.png',content_type,content,fingerprint FROM " + schema +
                    ".cake_order_package_image WHERE content_type='image/png'", UUID.randomUUID(), UUID.randomUUID()));
            var constraint = assertInstanceOf(java.sql.SQLException.class, legacyWrite.getMostSpecificCause());
            assertEquals("23502", constraint.getSQLState(), "V45 requires dimensions on new image writes");
            config.target("46").load().migrate();
            jdbc.update("INSERT INTO " + schema + ".cake_package_snapshot(package_id,version,name,items,updated_at) " +
                    "SELECT id,v,name,items,updated_at FROM " + schema + ".cake_order_package CROSS JOIN generate_series(0,1) v");
            jdbc.update("INSERT INTO " + schema + ".cake_package_snapshot_image(package_id,version,item_id,image_id,filename,content_type,width,height,content) " +
                    "SELECT package_id,v,item_id,image_id,filename,content_type,width,height,content FROM " + schema +
                    ".cake_order_package_image CROSS JOIN generate_series(0,1) v");
            config.target("47").load().migrate();
            assertEquals(2, jdbc.queryForObject("SELECT count(*) FROM " + schema + ".cake_package_snapshot_blob", Integer.class));
            for (var original : originals.entrySet()) {
                var copies = jdbc.queryForList("SELECT content FROM " + schema + ".cake_package_snapshot_image_data WHERE image_id=?", byte[].class, original.getKey());
                assertEquals(2, copies.size());
                copies.forEach(bytes -> assertArrayEquals(original.getValue(), bytes));
            }
        } finally { jdbc.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE"); }
    }

    @Test void categoryMigrationPreservesOriginalsAttributesAndHistoricalSnapshots() throws Exception {
        String schema = "category_upgrade_" + UUID.randomUUID().toString().replace("-", "");
        try {
            org.flywaydb.core.Flyway.configure().dataSource(dataSource).locations("classpath:db/migration").schemas(schema).defaultSchema(schema).target("21").load().migrate();
            String order = UUID.randomUUID().toString(), actor = UUID.randomUUID().toString(), entry = UUID.randomUUID().toString(), submission = UUID.randomUUID().toString();
            jdbc.update("INSERT INTO " + schema + ".cake_order(id,order_no,status,customer_phone,fulfillment_type,requested_receive_date,created_by,created_at,confirmed_at,updated_at) VALUES (?::uuid,'0000001','PROCESSING','13800000000','PICKUP',DATE '2026-10-25',?::uuid,now(),now(),now())", order, actor);
            String attributes = "{\"flavor\":\"旧奶油\",\"filling\":\"香草\",\"specification\":\"六只装\"}";
            for (var type : List.of("DONUT", "CUPCAKE", "OTHER", "BREAD", "CUSTOM")) jdbc.update("INSERT INTO " + schema + ".cake_order_item(id,order_id,name,product_type,quantity,attributes,created_at,updated_at) VALUES (?::uuid,?::uuid,?,?,6,?::jsonb,now(),now())", UUID.randomUUID().toString(), order, type, type, attributes);
            String items = "[{\"name\":\"纸杯\",\"productType\":\"CUPCAKE\",\"quantity\":6,\"attributes\":" + attributes + "}]";
            jdbc.update("INSERT INTO " + schema + ".cake_order_package(id,name,items,updated_at) VALUES (?::uuid,'旧套餐',?::jsonb,now())", UUID.randomUUID().toString(), items);
            jdbc.update("INSERT INTO " + schema + ".customer_order_entry(id,owner_id,owner_name,token,enabled) VALUES (?::uuid,?::uuid,'客服','synthetic-category-token',true)", entry, actor);
            String original = "{\"items\":" + items + "}", reviewed = "{\"content\":" + original + "}";
            jdbc.update("INSERT INTO " + schema + ".customer_order_submission(id,entry_id,owner_id,owner_name,request_id,fingerprint,original,reviewed,original_phone,requested_date,status,created_at,updated_at) VALUES (?::uuid,?::uuid,?::uuid,'客服',?::uuid,'synthetic',?::jsonb,?::jsonb,'13800000000',DATE '2026-10-25','PENDING',now(),now())", submission, entry, actor, UUID.randomUUID().toString(), original, reviewed);
            jdbc.update("INSERT INTO " + schema + ".cake_order_activity(order_id,type,content,details,actor_id,actor_name_snapshot,created_at) VALUES (?::uuid,'CREATED','创建订单',?::jsonb,?::uuid,'客服',now())", order, original, actor);
            var flyway = org.flywaydb.core.Flyway.configure().dataSource(dataSource).locations("classpath:db/migration").schemas(schema).defaultSchema(schema);
            flyway.target("27").load().migrate();
            jdbc.update("UPDATE " + schema + ".cake_order_item SET attributes=jsonb_set(attributes,'{specification}',to_jsonb(attributes->>'specification' || ?::text)) WHERE name='CUPCAKE'",
                    "\n原商品单价：12.30 元（仅供参考）\n原会员单价：0 元（仅供参考）");
            var latest = flyway.target("28").load();
            latest.migrate();
            assertEquals(0, latest.migrate().migrationsExecuted);
            assertEquals(1230L, jdbc.queryForObject("SELECT unit_price_cents FROM " + schema + ".cake_order_item WHERE name='CUPCAKE'", Long.class));
            assertEquals(0L, jdbc.queryForObject("SELECT member_price_cents FROM " + schema + ".cake_order_item WHERE name='CUPCAKE'", Long.class));
            assertEquals(5, jdbc.queryForObject("SELECT count(*) FROM " + schema + ".cake_order_item WHERE product_type='OTHER'", Integer.class));
            String spec = "六只装\n夹馅：香草\n奶油：旧奶油";
            assertEquals(5, jdbc.queryForObject("SELECT count(*) FROM " + schema + ".cake_order_item WHERE attributes->>'specification'=?", Integer.class, spec));
            assertEquals("OTHER", jdbc.queryForObject("SELECT items->0->>'productType' FROM " + schema + ".cake_order_package", String.class));
            assertEquals(spec, jdbc.queryForObject("SELECT items->0->'attributes'->>'specification' FROM " + schema + ".cake_order_package", String.class));
            assertEquals("OTHER", jdbc.queryForObject("SELECT reviewed->'content'->'items'->0->>'productType' FROM " + schema + ".customer_order_submission", String.class));
            assertEquals(spec, jdbc.queryForObject("SELECT original->'items'->0->'attributes'->>'specification' FROM " + schema + ".customer_order_submission", String.class));
            assertTrue(jdbc.queryForObject("SELECT details=?::jsonb FROM " + schema + ".cake_order_activity", Boolean.class, original));
        } finally { jdbc.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE"); }
    }

    private void assertCode(String code, HttpResponse<String> response) throws Exception {
        assertEquals(409, response.statusCode(), response.body()); assertEquals(code, json.readTree(response.body()).path("code").asText());
    }
    private static String encode(String value) { return URLEncoder.encode(value, java.nio.charset.StandardCharsets.UTF_8); }
    private Map<String, Object> bundle(String name, Number quantity) { return Map.of("name", name, "originalAmountCents", 10000, "items", List.of(Map.of("itemId", UUID.nameUUIDFromBytes("test-package-item".getBytes(java.nio.charset.StandardCharsets.UTF_8)), "name", "纸杯蛋糕", "productType", "OTHER", "quantity", quantity, "attributes", Map.of()))); }
    private Map<String, Object> revised(String name, int quantity, long version) { var value = new LinkedHashMap<>(bundle(name, quantity)); value.put("expectedVersion", version); return value; }
    private Client employee(String number, List<String> roles, String systemRole) throws Exception {
        var provisioned = manager.data("POST", "/api/admin/employees", Map.of("employeeNumber", number, "nickname", number, "jobRoles", roles, "systemRole", systemRole));
        String temporary = provisioned.path("temporaryPassword").asText(); var employee = new Client();
        employee.login(number, temporary); employee.changePassword(temporary); employee.login(number, PASSWORD); return employee;
    }
    final class Client {
        private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        private final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();
        String token, id;
        PackageStream stream() throws Exception {
            var request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/orders/stream"))
                    .header("Authorization", "Bearer " + token).header("Accept", "text/event-stream").GET().build();
            return new PackageStream(client.send(request, HttpResponse.BodyHandlers.ofInputStream()));
        }
        void login(String number, String password) throws Exception { token = data("POST", "/api/auth/login", Map.of("employeeNumber", number, "password", password)).path("accessToken").asText(); id = data("GET", "/api/me", null).path("accountId").asText(); }
        void changePassword(String password) throws Exception { data("POST", "/api/me/password", Map.of("currentPassword", password, "newPassword", PASSWORD)); }
        JsonNode data(String method, String path, Object body) throws Exception {
            var response = raw(method, path, body); assertTrue(response.statusCode() >= 200 && response.statusCode() < 300, method + " " + path + " " + response.statusCode() + " " + response.body());
            return json.readTree(response.body()).path("data");
        }
        HttpResponse<String> multipart(Object body, UUID imageId, byte[] image, String key) throws Exception {
            return multipart(body, Map.of(imageId, image), key);
        }
        HttpResponse<String> multipart(Object body, Map<UUID, byte[]> images, String key) throws Exception {
            return multipart("POST", "/api/order-packages", body, images, key);
        }
        HttpResponse<String> multipart(String method, String path, Object body, Map<UUID, byte[]> images, String key) throws Exception {
            return multipart(method, path, body, images, key, "item.png");
        }
        HttpResponse<String> multipart(String method, String path, Object body, Map<UUID, byte[]> images, String key, String filename) throws Exception {
            String boundary = "wuhou-" + UUID.randomUUID();
            var utf8 = java.nio.charset.StandardCharsets.UTF_8;
            var parts = new ArrayList<HttpRequest.BodyPublisher>();
            parts.add(HttpRequest.BodyPublishers.ofString("--" + boundary + "\r\nContent-Disposition: form-data; name=\"package\"; filename=\"manifest.json\"\r\nContent-Type: application/json\r\n\r\n" + json.writeValueAsString(body), utf8));
            for (var image : images.entrySet()) {
                parts.add(HttpRequest.BodyPublishers.ofString("\r\n--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + image.getKey() + "\"; filename=\"" + filename + "\"\r\nContent-Type: image/png\r\n\r\n", utf8));
                parts.add(HttpRequest.BodyPublishers.ofByteArray(image.getValue()));
            }
            parts.add(HttpRequest.BodyPublishers.ofString("\r\n--" + boundary + "--\r\n", utf8));
            var content = HttpRequest.BodyPublishers.concat(parts.toArray(HttpRequest.BodyPublisher[]::new));
            var request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
                    .timeout(java.time.Duration.ofSeconds(15)).header("Idempotency-Key", key)
                    .header("Content-Type", "multipart/form-data; boundary=" + boundary).method(method, content);
            if (token != null) request.header("Authorization", "Bearer " + token);
            return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }
        HttpResponse<String> raw(String method, String path, Object body) throws Exception { return raw(method, path, body, UUID.randomUUID().toString()); }
        HttpResponse<String> raw(String method, String path, Object body, String key) throws Exception {
            boolean auth = path.startsWith("/api/auth/"); if (auth && !method.equals("GET")) raw("GET", "/api/auth/csrf", null);
            var request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path)).header("Content-Type", "application/json").timeout(java.time.Duration.ofSeconds(15));
            if (method.equals("POST") && path.equals("/api/orders"))
                request.header("Idempotency-Key", key).header("X-Wuhou-Order-Submission", body instanceof Map<?,?> fields && fields.containsKey("packageImportIds") ? "3+package-imports" : "3+package-images");
            if (method.equals("POST") && (path.equals("/api/order-packages") || path.endsWith("/imports"))) request.header("Idempotency-Key", key);
            if (!auth && token != null) request.header("Authorization", "Bearer " + token);
            if (auth && !method.equals("GET")) cookies.getCookieStore().getCookies().stream().filter(c -> c.getName().equals("XSRF-TOKEN")).findFirst().ifPresent(c -> request.header("X-XSRF-TOKEN", c.getValue()));
            request.method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)));
            return client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }
    }
    record StreamEvent(String name, JsonNode data) { }
    final class PackageStream implements AutoCloseable {
        private final InputStream body;
        private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
        private final BlockingQueue<StreamEvent> events = new LinkedBlockingQueue<>();
        PackageStream(HttpResponse<InputStream> response) throws Exception {
            assertEquals(200, response.statusCode()); body = response.body();
            executor.submit(() -> {
                try (var reader = new BufferedReader(new InputStreamReader(body, java.nio.charset.StandardCharsets.UTF_8))) {
                    String name = null; var data = new StringBuilder(); String line;
                    while ((line = reader.readLine()) != null) {
                        if (line.isEmpty()) {
                            if (name != null) events.add(new StreamEvent(name, json.readTree(data.toString())));
                            name = null; data.setLength(0);
                        } else if (line.startsWith("event:")) name = line.substring(6).strip();
                        else if (line.startsWith("data:")) data.append(line.substring(5).strip());
                    }
                } catch (IOException ignored) { }
            });
            var ready = events.poll(5, TimeUnit.SECONDS); assertNotNull(ready); assertEquals("ready", ready.name());
        }
        void changed(String id, long version, boolean deleted) throws Exception {
            var event = events.poll(5, TimeUnit.SECONDS); assertNotNull(event, "missing package notification"); assertEquals("package.changed", event.name());
            assertEquals(id, event.data().path("packageId").asText()); assertEquals(version, event.data().path("version").asLong()); assertEquals(deleted, event.data().path("deleted").asBoolean());
            var fields = new HashSet<String>(); event.data().fieldNames().forEachRemaining(fields::add); assertEquals(Set.of("packageId", "version", "deleted"), fields);
        }
        void none() throws Exception { assertNull(events.poll(150, TimeUnit.MILLISECONDS), "unexpected package notification"); }
        @Override public void close() throws Exception { body.close(); executor.shutdownNow(); assertTrue(executor.awaitTermination(5, TimeUnit.SECONDS)); }
    }
}

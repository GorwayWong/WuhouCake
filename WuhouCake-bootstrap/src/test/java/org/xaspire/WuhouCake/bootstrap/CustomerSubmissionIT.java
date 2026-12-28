package org.xaspire.WuhouCake.bootstrap;

import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.net.*;
import java.net.http.*;
import java.util.*;
import java.util.concurrent.*;
import java.time.Instant;
import java.io.ByteArrayInputStream;
import javax.sql.DataSource;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.apache.poi.ss.usermodel.DataFormatter;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.test.context.*;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.xaspire.WuhouCake.bootstrap.integration.JwtTestKeys;
import org.xaspire.WuhouCake.identity.application.service.IdentityService;
import org.xaspire.WuhouCake.order.domain.port.CustomerSubmissions;
import org.xaspire.WuhouCake.audit.domain.repository.Operations;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("integration")
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class CustomerSubmissionIT {
    private static final String SCHEMA = "customer_it_" + UUID.randomUUID().toString().replace("-", "");
    private static final String NAMESPACE = "wuhoucake:customer-it:" + UUID.randomUUID();
    private static final String INITIAL = "Initial password for test!", PASSWORD = "Permanent password for test!";
    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry) {
        JwtTestKeys.properties(registry);
        registry.add("spring.flyway.default-schema", () -> SCHEMA); registry.add("spring.flyway.schemas", () -> SCHEMA);
        registry.add("spring.datasource.hikari.schema", () -> SCHEMA); registry.add("wuhoucake.identity.redis-namespace", () -> NAMESPACE);
        registry.add("wuhoucake.authorization.job-permissions.PASTRY_SUPERVISOR", () -> "ORDER_CREATE,ORDER_READ");
        registry.add("wuhoucake.authorization.job-permissions.BAKER", () -> "ORDER_READ,ORDER_CUSTOMER_READ");
    }
    @LocalServerPort int port;
    @Autowired ObjectMapper json; @Autowired JdbcTemplate jdbc; @Autowired StringRedisTemplate redis; @Autowired IdentityService identity;
    @MockitoSpyBean org.xaspire.WuhouCake.order.domain.port.OrderImageValidator imageValidator;
    @MockitoSpyBean CustomerSubmissions store;
    @MockitoSpyBean Operations auditOperations;
    @Autowired DataSource dataSource;
    @Autowired PlatformTransactionManager transactions;
    @Autowired org.xaspire.WuhouCake.order.application.service.CustomerSubmissionService customerSubmissions;
    @Autowired org.xaspire.WuhouCake.bootstrap.configuration.SubmissionImageMaintenance imageMaintenance;
    @Autowired io.micrometer.core.instrument.MeterRegistry meters;
    @BeforeEach void clean() {
        reset(store, auditOperations); jdbc.execute("TRUNCATE customer_order_entry,customer_order_submission,customer_submission_activity,cake_order,identity_account,audit_operation CASCADE");
        clearRedis();
    }
    @AfterAll void cleanup() { reset(store, auditOperations); clearRedis(); jdbc.execute("DROP SCHEMA " + SCHEMA + " CASCADE"); }
    private void clearRedis() { var keys = redis.keys(NAMESPACE + ":*"); if (keys != null && !keys.isEmpty()) redis.delete(keys); }

    @Test void textSizesParticipateInNewSubmissionFingerprints() throws Exception {
        String token = entry(admin());
        var key = UUID.randomUUID();
        var input = json.createObjectNode().put("phone", "13800000000").put("fulfillmentType", "PICKUP")
                .put("requestedReceiveAt", "2026-11-02T19:00:00+08:00");
        var attributes = input.putArray("items").addObject().put("name", "蛋糕").put("quantity", 1)
                .put("productType", "CAKE").putObject("attributes");
        attributes.put("size", "8");
        String id = submit(token, input, key).at("/data/submissionId").asText();
        assertEquals(2, jdbc.queryForObject("SELECT fingerprint_version FROM customer_order_submission WHERE id=?::uuid", Integer.class, id));
        attributes.put("size", " 8 ");
        assertEquals(id, submit(token, input, key).at("/data/submissionId").asText());
        attributes.put("size", "8.00");
        var conflict = new Client().request("POST", submitPath(token), input, key.toString());
        assertEquals(409, conflict.status);
        assertEquals("IDEMPOTENCY_KEY_CONFLICT", conflict.body.path("code").asText());
        assertEquals(1, count("customer_order_submission"));
    }

    @Test void v39RepairsFingerprintVersionsUsingTheVerifiedInstantAcrossTimeZones() throws Exception {
        String token = entry(admin());
        UUID key = UUID.randomUUID();
        var input = json.createObjectNode().put("phone", "13800000000").put("fulfillmentType", "PICKUP")
                .put("requestedReceiveAt", "2026-11-02T19:00:00+08:00");
        var attributes = input.putArray("items").addObject().put("name", "蛋糕").put("quantity", 1)
                .put("productType", "CAKE").putObject("attributes");
        attributes.put("size", "8");
        String existingId = submit(token, input, key).at("/data/submissionId").asText();
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM flyway_schema_history WHERE version='39' AND success", Integer.class));

        for (String originalZone : List.of("UTC", "Asia/Shanghai")) {
            String migrationZone = originalZone.equals("UTC") ? "Asia/Shanghai" : "UTC";
            String schema = "fingerprint_upgrade_" + UUID.randomUUID().toString().replace("-", "");
            try {
                var flyway = Flyway.configure().dataSource(dataSource).schemas(schema).defaultSchema(schema).locations("classpath:db/migration");
                flyway.initSql("SET TIME ZONE '" + originalZone + "'").target("37").load().migrate();
                Instant cutover = jdbc.queryForObject("SELECT installed_on AT TIME ZONE ? FROM " + schema
                        + ".flyway_schema_history WHERE version='37' AND success", java.sql.Timestamp.class, originalZone).toInstant();
                jdbc.update("INSERT INTO " + schema + ".customer_order_entry SELECT e.* FROM customer_order_entry e"
                        + " JOIN customer_order_submission s ON s.entry_id=e.id WHERE s.id=?::uuid", existingId);
                for (int delta : List.of(-1, 0, 1)) {
                    jdbc.update("INSERT INTO " + schema + ".customer_order_submission"
                                    + "(id,entry_id,owner_id,owner_name,request_id,fingerprint,original,original_phone,requested_date,status,created_at,updated_at)"
                                    + " SELECT gen_random_uuid(),entry_id,owner_id,owner_name,gen_random_uuid(),fingerprint,original,original_phone,requested_date,"
                                    + "'PENDING',?,updated_at FROM customer_order_submission WHERE id=?::uuid",
                            java.sql.Timestamp.from(cutover.plusSeconds(delta)), existingId);
                }
                String timezone = "SET TIME ZONE '" + migrationZone + "'";
                flyway.initSql(timezone).target("38").load().migrate();
                String versions = "SELECT fingerprint_version FROM " + schema + ".customer_order_submission ORDER BY created_at";
                var wrong = originalZone.equals("UTC") ? List.of(2, 2, 2) : List.of(1, 1, 1);
                assertEquals(wrong, jdbc.queryForList(versions, Integer.class));

                for (String invalid : List.of("", "2026-11-02T18:00:00", "2026-02-31T18:00:00Z")) {
                    var failure = assertThrows(org.flywaydb.core.api.FlywayException.class, () -> flyway
                            .initSql(timezone + "; SET wuhou.submission_v37_cutover TO '" + invalid + "'")
                            .target("39").load().migrate());
                    assertTrue(failure.getMessage().contains("wuhou.submission_v37_cutover"));
                    assertEquals(wrong, jdbc.queryForList(versions, Integer.class));
                    assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM " + schema
                            + ".flyway_schema_history WHERE version='39' AND success", Integer.class));
                }
                var domainMismatches = Map.of(
                        fingerprintCutover(cutover.minusSeconds(1), originalZone), "does not match",
                        fingerprintCutover(cutover.plusNanos(1_000), originalZone), "does not match",
                        fingerprintCutover(cutover, migrationZone), "does not match",
                        fingerprintCutover(cutover, "invalid/zone"), "source_timezone",
                        fingerprintCutover(cutover, ""), "source_timezone");
                for (var mismatch : domainMismatches.entrySet()) {
                    var failure = assertThrows(org.flywaydb.core.api.FlywayException.class, () -> flyway
                            .initSql(timezone + "; " + mismatch.getKey()).target("39").load().migrate());
                    assertTrue(failure.getMessage().contains(mismatch.getValue()));
                    assertEquals(wrong, jdbc.queryForList(versions, Integer.class));
                    assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM " + schema
                            + ".flyway_schema_history WHERE version='39' AND success", Integer.class));
                }
                flyway.initSql(timezone + "; " + fingerprintCutover(cutover, originalZone)).target("39").load().migrate();
                assertEquals(List.of(1, 2, 2), jdbc.queryForList(versions, Integer.class));
                jdbc.update("UPDATE customer_order_submission SET fingerprint_version=(SELECT fingerprint_version FROM " + schema
                        + ".customer_order_submission WHERE created_at=?) WHERE id=?::uuid",
                        java.sql.Timestamp.from(cutover), existingId);
                assertEquals(existingId, submit(token, input, key).at("/data/submissionId").asText());
                attributes.put("size", "8.00");
                var conflict = new Client().request("POST", submitPath(token), input, key.toString());
                assertEquals(409, conflict.status);
                assertEquals("IDEMPOTENCY_KEY_CONFLICT", conflict.body.path("code").asText());
                attributes.put("size", "8");
            } finally {
                jdbc.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
            }
        }
    }

    private static String fingerprintCutover(Instant cutover, String sourceTimezone) {
        return "SET wuhou.submission_v37_cutover TO '" + cutover + "'; SET wuhou.submission_v37_source_timezone TO '" + sourceTimezone + "'";
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {false, true})
    void slowPhotoAllowsManualOrderAndRechecksEntryBeforeSaving(boolean resetEntry) throws Exception {
        var owner = admin();
        String token = entry(owner);
        byte[] photo = picture(0x7850ff);
        UUID item = UUID.randomUUID(), image = UUID.randomUUID();
        var decoding = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        doAnswer(call -> {
            assertFalse(org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive());
            decoding.countDown();
            await(resume);
            return call.callRealMethod();
        }).when(imageValidator).validate(any(byte[].class), eq("slow.png"));
        try (var pool = Executors.newSingleThreadExecutor()) {
            var upload = pool.submit(() -> customerSubmissions.stagePublicImage(token, item, image, photo, "slow.png"));
            try {
                assertTrue(decoding.await(5, TimeUnit.SECONDS));
                assertFalse(manualOrder(owner, "13800000000", "2026-11-02").isBlank());
                if (resetEntry) owner.data("POST", "/api/customer-submissions/entry", Map.of("action", "RESET"));
            } finally {
                resume.countDown();
            }
            if (resetEntry) {
                var failure = assertThrows(ExecutionException.class, () -> upload.get(5, TimeUnit.SECONDS));
                assertEquals("ENTRY_UNAVAILABLE", assertInstanceOf(
                        org.xaspire.WuhouCake.order.domain.model.valobj.OrderFailure.class, failure.getCause()).code());
                assertEquals(0, count("customer_submission_image"));
            } else {
                assertEquals(image, upload.get(5, TimeUnit.SECONDS));
                assertEquals(image, customerSubmissions.stagePublicImage(token, item, image, photo, "slow.png"));
                verify(imageValidator, times(1)).validate(any(byte[].class), eq("slow.png"));
            }
        }
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {false, true})
    void staffPhotoRechecksConfirmationAndEmployeeAccess(boolean revoke) throws Exception {
        var manager = admin();
        var staff = employee(manager, "0002", "FRONT_DESK");
        var content = content("13800000000", "2026-11-02T18:00:00+08:00");
        var id = submit(entry(staff), content, UUID.randomUUID()).at("/data/submissionId").asText();
        var path = "/api/customer-submissions/" + id;
        manager.data("PATCH", path, Map.of("expectedVersion", 0, "review", review(content, staff.id, 9900)));
        var decoding = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        doAnswer(call -> {
            decoding.countDown();
            await(resume);
            return call.callRealMethod();
        }).when(imageValidator).validate(any(byte[].class), eq("style.png"));
        try (var pool = Executors.newSingleThreadExecutor()) {
            var upload = pool.submit(() -> staff.upload(path + photoPath(UUID.randomUUID(), UUID.randomUUID()), picture(0xff8844)));
            try {
                assertTrue(decoding.await(5, TimeUnit.SECONDS));
                if (revoke) manager.data("POST", "/api/admin/employees/" + staff.id + "/archive", Map.of());
                else manager.data("POST", path + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1));
            } finally {
                resume.countDown();
            }
            var response = upload.get(5, TimeUnit.SECONDS);
            assertTrue(response.statusCode() >= 400 && response.statusCode() < 500, new String(response.body()));
            assertEquals(0, count("customer_submission_image"));
        }
    }

    @Test void entryUploadLimitIsAtomicAcrossTransactions() throws Exception {
        String token = entry(admin());
        UUID entry = jdbc.queryForObject("SELECT id FROM customer_order_entry WHERE token=?", UUID.class, token);
        byte[] photo = picture(0x7850ff);
        jdbc.update("""
                INSERT INTO customer_submission_image(id,item_id,entry_id,expires_at,filename,content_type,width,height,content,fingerprint)
                SELECT gen_random_uuid(),gen_random_uuid(),?,now()+interval '1 hour','test.png','image/png',40,40,?,'seed'
                FROM generate_series(1,199)
                """, entry, photo);
        var firstStaged = new CountDownLatch(1);
        var commitFirst = new CountDownLatch(1);
        try (var pool = Executors.newFixedThreadPool(2)) {
            UUID firstId = UUID.randomUUID();
            var first = pool.submit(() -> new TransactionTemplate(transactions).execute(transaction -> {
                var staged = customerSubmissions.stagePublicImage(token, UUID.randomUUID(), firstId, photo, "test.png");
                firstStaged.countDown();
                try {
                    if (!commitFirst.await(10, TimeUnit.SECONDS)) throw new AssertionError("first upload was not released");
                } catch (InterruptedException failure) {
                    Thread.currentThread().interrupt();
                    throw new AssertionError(failure);
                }
                return staged;
            }));
            try {
                assertTrue(firstStaged.await(10, TimeUnit.SECONDS));
                var second = pool.submit(() -> assertThrows(org.xaspire.WuhouCake.order.domain.model.valobj.OrderFailure.class,
                        () -> customerSubmissions.stagePublicImage(token, UUID.randomUUID(), UUID.randomUUID(), photo, "test.png")).code());
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
                boolean waiting = false;
                while (!waiting && !second.isDone() && System.nanoTime() < deadline) {
                    waiting = Boolean.TRUE.equals(jdbc.queryForObject(
                            "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted)", Boolean.class));
                    if (!waiting) Thread.sleep(20);
                }
                assertTrue(waiting, "second upload should wait for the entry quota lock");
                commitFirst.countDown();
                assertEquals(firstId, first.get(5, TimeUnit.SECONDS));
                assertEquals("IMAGE_PROCESSING_BUSY", second.get(5, TimeUnit.SECONDS));
                assertEquals(200, count("customer_submission_image"));
            } finally {
                commitFirst.countDown();
            }
        }
    }

    @Test void cleanupPublishesDeletedRowsAndCurrentStagedCapacity() throws Exception {
        String token = entry(admin());
        UUID entry = jdbc.queryForObject("SELECT id FROM customer_order_entry WHERE token=?", UUID.class, token);
        byte[] photo = picture(0x7850ff);
        jdbc.update("""
                INSERT INTO customer_submission_image(id,item_id,entry_id,expires_at,filename,content_type,width,height,content,fingerprint)
                SELECT gen_random_uuid(),gen_random_uuid(),?,expires,'test.png','image/png',40,40,?,'seed'
                FROM (SELECT now()-interval '1 hour' AS expires FROM generate_series(1,501)
                      UNION ALL SELECT now()+interval '1 hour') AS staged
                """, entry, photo);
        var deleted = meters.get("wuhou.submission.images.cleanup.deleted").counter();
        double previous = deleted.count();
        imageMaintenance.clean();
        assertEquals(500.0, deleted.count() - previous);
        assertEquals(2.0, meters.get("wuhou.submission.images.staged").gauge().value());
        assertEquals(1.0, meters.get("wuhou.submission.images.staged.expired").gauge().value());
        assertEquals(2.0 * photo.length, meters.get("wuhou.submission.images.staged.bytes").gauge().value());
        imageMaintenance.clean();
        assertEquals(501.0, deleted.count() - previous);
        assertEquals(1.0, meters.get("wuhou.submission.images.staged").gauge().value());
        assertEquals(0.0, meters.get("wuhou.submission.images.staged.expired").gauge().value());
    }

    @Test void publicImageStatusChecksExactPairsAndAllowsReuseAtFullStagingCapacity() throws Exception {
        var manager = admin();
        var clerk = employee(manager, "0002", "FRONT_DESK");
        String token = entry(clerk), other = entry(manager);
        String status = "/api/public/order-entries/" + token + "/images/status";
        UUID item = UUID.randomUUID(), image = UUID.randomUUID(), otherItem = UUID.randomUUID(), otherImage = UUID.randomUUID();
        var visitor = new Client();
        byte[] photo = picture(0x7850ff);
        assertEquals(200, visitor.upload("/api/public/order-entries/" + token + photoPath(item, image), photo).statusCode());
        assertEquals(200, visitor.upload("/api/public/order-entries/" + token + photoPath(otherItem, otherImage), photo).statusCode());
        UUID entry = jdbc.queryForObject("SELECT id FROM customer_order_entry WHERE token=?", UUID.class, token);
        jdbc.update("""
                INSERT INTO customer_submission_image(id,item_id,entry_id,expires_at,filename,content_type,width,height,content,fingerprint)
                SELECT gen_random_uuid(),gen_random_uuid(),?,now()+interval '1 hour','seed.png','image/png',40,40,?,'seed'
                FROM generate_series(1,198)
                """, entry, photo);
        var first = Map.of("itemId", item, "imageId", image);
        var second = Map.of("itemId", otherItem, "imageId", otherImage);
        var ok = visitor.request("POST", status, List.of(first, second));
        assertEquals(200, ok.status, ok.body.toString());
        assertTrue(ok.body.path("data").isArray());
        assertEquals(0, ok.body.path("data").size());
        var crossed = visitor.request("POST", status, List.of(
                Map.of("itemId", item, "imageId", otherImage), Map.of("itemId", otherItem, "imageId", image)));
        assertEquals(Set.of(image.toString(), otherImage.toString()),
                java.util.stream.StreamSupport.stream(crossed.body.path("data").spliterator(), false)
                        .map(JsonNode::asText).collect(java.util.stream.Collectors.toSet()));
        assertEquals(image.toString(), visitor.request("POST", "/api/public/order-entries/" + other + "/images/status",
                List.of(first)).body.at("/data/0").asText());
        assertEquals(400, visitor.request("POST", status, Collections.nCopies(41, first)).status);
        assertEquals(400, visitor.request("POST", status, List.of(first, first)).status);

        long hour = Instant.now().getEpochSecond() / 3_600;
        for (long at : List.of(hour, hour + 1)) {
            redis.opsForValue().set(NAMESPACE + ":customer-image-status:127.0.0.1:h:" + at, "1000", java.time.Duration.ofMinutes(5));
        }
        assertEquals(429, visitor.request("POST", status, List.of(first)).status);
        var input = json.valueToTree(content("13800000000", "2026-11-02T18:00:00+08:00"));
        ((ObjectNode) input.at("/items/0")).put("itemId", item.toString()).putArray("imageIds").add(image.toString());
        ((ObjectNode) input.at("/items/1")).put("itemId", otherItem.toString()).putArray("imageIds").add(otherImage.toString());
        submit(token, input, UUID.randomUUID());
        assertEquals(1, count("customer_order_submission"));
        assertEquals(198, jdbc.queryForObject("SELECT count(*) FROM customer_submission_image WHERE submission_id IS NULL", Integer.class));
    }

    @Test void expiredPublicUploadCanBeRestagedWithTheSameFileAndSubmissionKey() throws Exception {
        var manager = admin();
        var clerk = employee(manager, "0002", "FRONT_DESK");
        var visitor = new Client();
        String token = entry(clerk);
        String otherToken = entry(manager);
        UUID item = UUID.randomUUID(), image = UUID.randomUUID();
        UUID secondItem = UUID.randomUUID(), secondImage = UUID.randomUUID(), key = UUID.randomUUID();
        String path = "/api/public/order-entries/" + token + photoPath(item, image);
        String otherPath = "/api/public/order-entries/" + otherToken + photoPath(item, image);
        byte[] photo = picture(0x7850ff);
        assertEquals(200, visitor.upload(path, photo).statusCode());
        assertEquals(200, visitor.upload("/api/public/order-entries/" + token + photoPath(secondItem, secondImage), photo).statusCode());
        jdbc.update("UPDATE customer_submission_image SET expires_at=now()-interval '1 hour'");
        assertEquals(404, visitor.image(path).statusCode());
        assertEquals(409, visitor.upload(otherPath, photo).statusCode());
        assertEquals(409, visitor.upload(path, picture(0xffa940)).statusCode());

        var input = json.valueToTree(content("13800000000", "2026-11-02T18:00:00+08:00"));
        ((ObjectNode) input.at("/items/0")).put("itemId", item.toString()).putArray("imageIds").add(image.toString());
        ((ObjectNode) input.at("/items/1")).put("itemId", secondItem.toString()).putArray("imageIds").add(secondImage.toString());
        var rejected = visitor.request("POST", submitPath(token), input, key.toString());
        assertEquals(404, rejected.status);
        assertEquals("IMAGE_NOT_FOUND", rejected.body.path("code").asText());
        assertEquals(0, count("customer_order_submission"));

        assertEquals(200, visitor.upload(path, photo).statusCode());
        imageMaintenance.clean();
        assertEquals(1L, count("customer_submission_image"));
        assertEquals(200, visitor.upload("/api/public/order-entries/" + token + photoPath(secondItem, secondImage), photo).statusCode());
        String id = submit(token, input, key).at("/data/submissionId").asText();
        assertEquals(id, submit(token, input, key).at("/data/submissionId").asText());
        assertEquals(409, visitor.upload(path, photo).statusCode());
        assertEquals(1L, count("customer_order_submission"));
        assertEquals(2L, count("customer_submission_image"));
    }

    @Test void customerAndStaffPhotosStayWithTheirProductsAcrossReviewAndConfirmation() throws Exception {
        var manager = admin();
        var staff = employee(manager, "0002", "FRONT_DESK");
        var visitor = new Client();
        String token = entry(staff), otherToken = entry(manager);
        String entryPath = "/api/public/order-entries/" + token;
        UUID firstItem = UUID.randomUUID(), secondItem = UUID.randomUUID();
        UUID rejectedPhoto = UUID.randomUUID(), secondPhoto = UUID.randomUUID(), replacement = UUID.randomUUID();
        byte[] photo = picture(0x7850ff);
        byte[] otherPhoto = picture(0x607018);
        byte[] newPhoto = picture(0xffa940);
        String originalPath = entryPath + photoPath(firstItem, rejectedPhoto);
        assertEquals(200, visitor.upload(originalPath, photo).statusCode());
        assertEquals(200, visitor.upload(originalPath, photo).statusCode());
        assertEquals(200, visitor.image(originalPath).statusCode());
        assertEquals(404, visitor.image("/api/public/order-entries/" + otherToken + photoPath(firstItem, rejectedPhoto)).statusCode());
        assertEquals(404, visitor.image(entryPath + photoPath(secondItem, rejectedPhoto)).statusCode());
        assertEquals(200, visitor.upload(entryPath + photoPath(secondItem, secondPhoto), otherPhoto).statusCode());
        assertTrue(visitor.upload(entryPath + photoPath(firstItem, UUID.randomUUID()), new byte[] {1, 2, 3}).statusCode() >= 400);

        var input = json.valueToTree(content("13800000000", "2026-11-02T18:00:00+08:00"));
        ((ObjectNode) input.at("/items/0")).put("itemId", firstItem.toString()).putArray("imageIds").add(rejectedPhoto.toString());
        ((ObjectNode) input.at("/items/1")).put("itemId", secondItem.toString()).putArray("imageIds").add(secondPhoto.toString());
        UUID expiredPhoto = UUID.randomUUID();
        assertEquals(200, visitor.upload(entryPath + photoPath(secondItem, expiredPhoto), otherPhoto).statusCode());
        jdbc.update("UPDATE customer_submission_image SET expires_at=now()-interval '1 minute' WHERE id=?", expiredPhoto);
        var expiredInput = input.deepCopy();
        ((ObjectNode) expiredInput.at("/items/1")).putArray("imageIds").add(expiredPhoto.toString());
        var rejected = visitor.request("POST", submitPath(token), expiredInput, UUID.randomUUID().toString());
        assertEquals(404, rejected.status);
        assertEquals("IMAGE_NOT_FOUND", rejected.body.path("code").asText());
        assertEquals(0, count("customer_order_submission"));
        assertEquals(0, count("customer_submission_activity"));
        assertEquals(200, visitor.image(originalPath).statusCode());

        UUID key = UUID.randomUUID();
        String id = submit(token, input, key).at("/data/submissionId").asText();
        assertEquals(id, submit(token, input, key).at("/data/submissionId").asText());
        assertEquals(404, visitor.image(originalPath).statusCode());
        String submission = "/api/customer-submissions/" + id, supplement = submission + photoPath(firstItem, replacement);
        assertEquals(401, visitor.image(submission + photoPath(firstItem, rejectedPhoto)).statusCode());
        var decorator = employee(manager, "0003", "DECORATOR");
        assertEquals(403, decorator.image(submission + photoPath(firstItem, rejectedPhoto)).statusCode());
        assertEquals(200, staff.upload(supplement, newPhoto).statusCode());
        byte[][] selectedBytes = {staff.image(supplement).body(), staff.image(submission + photoPath(secondItem, secondPhoto)).body()};
        var detail = staff.data("GET", submission, null);
        assertEquals(rejectedPhoto.toString(), detail.at("/submission/original/items/0/imageIds/0").asText());

        var selected = input.deepCopy();
        var tooMany = ((ObjectNode) selected.at("/items/0")).putArray("imageIds");
        for (int i = 0; i < 6; i++) tooMany.add(UUID.randomUUID().toString());
        assertEquals(409, staff.request("PATCH", submission, Map.of("expectedVersion", 0, "review", review(selected, staff.id, 12300))).status);
        ((ObjectNode) selected.at("/items/0")).putArray("imageIds").add(secondPhoto.toString());
        assertEquals(404, staff.request("PATCH", submission, Map.of("expectedVersion", 0, "review", review(selected, staff.id, 12300))).status);
        ((ObjectNode) selected.at("/items/0")).putArray("imageIds").add(replacement.toString());
        staff.data("PATCH", submission, Map.of("expectedVersion", 0, "review", review(selected, staff.id, 12300)));
        assertEquals(409, staff.request("PATCH", submission, Map.of("expectedVersion", 0, "review", review(input, staff.id, 12300))).status);
        detail = manager.data("GET", submission, null);
        assertEquals(replacement.toString(), detail.at("/submission/reviewed/content/items/0/imageIds/0").asText());
        doThrow(new DataAccessResourceFailureException("log offline")).when(store).append(any(), eq("CONFIRMED"), any(), anyString(), anyMap(), any());
        assertEquals(503, staff.request("POST", submission + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).status);
        assertEquals(0L, count("cake_order"));
        assertEquals(0L, count("cake_order_image"));
        reset(store);
        String order = staff.data("POST", submission + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).at("/submission/orderId").asText();
        assertEquals(order, staff.data("POST", submission + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).at("/submission/orderId").asText());
        var items = staff.data("GET", "/api/orders/" + order, null).path("items");
        var images = decorator.data("GET", "/api/orders/" + order + "/images", null);
        assertEquals(2, images.size());
        for (int i = 0; i < 2; i++) {
            String item = items.get(i).path("itemId").asText();
            var image = java.util.stream.StreamSupport.stream(images.spliterator(), false)
                    .filter(row -> row.path("itemId").asText().equals(item)).findFirst().orElseThrow();
            var finalPhoto = decorator.image("/api/orders/" + order + "/images/" + image.path("imageId").asText());
            assertEquals(200, finalPhoto.statusCode());
            assertArrayEquals(selectedBytes[i], finalPhoto.body());
        }
        assertEquals(200, staff.image(submission + photoPath(firstItem, rejectedPhoto)).statusCode());
        assertEquals(1L, count("cake_order"));
        assertEquals(2L, count("cake_order_image"));
    }

    private static String photoPath(UUID item, UUID image) { return "/items/" + item + "/images/" + image; }

    private static byte[] picture(int color) throws Exception {
        var output = new java.io.ByteArrayOutputStream();
        var image = new java.awt.image.BufferedImage(40, 40, java.awt.image.BufferedImage.TYPE_INT_RGB);
        var graphics = image.createGraphics();
        try {
            graphics.setColor(new java.awt.Color(color));
            graphics.fillRect(0, 0, image.getWidth(), image.getHeight());
        } finally {
            graphics.dispose();
        }
        javax.imageio.ImageIO.write(image, "png", output);
        return output.toByteArray();
    }

    @Test void deletedCustomerOrderRetainsTheSubmissionAndItsIdempotentReceipt() throws Exception {
        var staff = admin(); String token = entry(staff); UUID key = UUID.randomUUID();
        var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String submission = submit(token, input, key).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + submission, Map.of("expectedVersion", 0, "review", review(input, staff.id, 12300)));
        String order = staff.data("POST", "/api/customer-submissions/" + submission + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).at("/submission/orderId").asText();
        var restricted = employee(staff, "0002", "BAKER");
        var origin = "/api/orders/" + order + "/customer-origin";
        assertEquals(submission, restricted.data("GET", origin, null).path("submissionId").asText());
        staff.data("POST", "/api/orders/" + order + "/delete", Map.of("expectedVersion", 0, "reason", "误删"));
        assertEquals(403, restricted.request("GET", origin, null).status);
        assertEquals(submission, staff.data("GET", origin, null).path("submissionId").asText());
        jdbc.update("UPDATE cake_order SET deleted_at=CURRENT_TIMESTAMP-INTERVAL '800 days' WHERE id=?::uuid", order);
        var kept = staff.data("GET", "/api/customer-submissions/" + submission, null);
        assertEquals(order, kept.at("/submission/orderId").asText());
        assertEquals("13800000000", kept.at("/submission/original/phone").asText());
        assertEquals(1, staff.data("GET", "/api/customer-submissions?status=CONFIRMED", null).path("total").asInt());
        assertEquals(submission, submit(token, input, key).at("/data/submissionId").asText());
        staff.data("POST", "/api/orders/" + order + "/restore", Map.of("expectedVersion", 1));
        assertEquals(1, count("cake_order"));
        assertEquals(1, count("customer_order_submission"));
    }

    @Test void searchMatchesPhonesAndReceiptsAcrossStatesWithConsistentPaging() throws Exception {
        var admin = admin(); var front = employee(admin, "0002", "FRONT_DESK");
        String frontEntry = entry(front), adminEntry = entry(admin);
        String pending = submit(frontEntry, content("13800001111", "2026-11-02T18:00:00+08:00"), UUID.randomUUID()).at("/data/submissionId").asText();
        String confirmed = submit(adminEntry, content("13900002222", "2026-11-03T18:00:00+08:00"), UUID.randomUUID()).at("/data/submissionId").asText();
        submit(frontEntry, content("13800004444", "2026-11-04T18:00:00+08:00"), UUID.randomUUID());
        var corrected = content("13700003333", "2026-11-03T18:00:00+08:00");
        admin.data("PATCH", "/api/customer-submissions/" + confirmed, Map.of("expectedVersion", 0, "review", review(corrected, admin.id, 12300)));
        admin.data("POST", "/api/customer-submissions/" + confirmed + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1));
        String all = "/api/customer-submissions?mine=false&status=ALL&keyword=";
        for (String keyword : List.of("13900002222", "13700003333", "3333", "F" + confirmed, confirmed.toUpperCase(Locale.ROOT), "137 0000-3333")) {
            var found = front.data("GET", all + URLEncoder.encode(keyword, java.nio.charset.StandardCharsets.UTF_8), null);
            assertEquals(1, found.path("total").asInt(), keyword);
            assertEquals(confirmed, found.at("/items/0/submission/id").asText());
        }
        assertEquals(0, front.data("GET", "/api/customer-submissions?mine=true&status=ALL&keyword=" + confirmed, null).path("total").asInt());
        assertEquals(1, admin.data("GET", "/api/customer-submissions?mine=true&status=ALL&keyword=" + confirmed, null).path("total").asInt());
        assertEquals(0, front.data("GET", "/api/customer-submissions?mine=false&keyword=" + confirmed, null).path("total").asInt());
        assertEquals(1, front.data("GET", "/api/customer-submissions?mine=false&status=CONFIRMED&keyword=" + confirmed, null).path("total").asInt());
        var first = front.data("GET", all + "0000&size=1&page=1", null);
        var second = front.data("GET", all + "0000&size=1&page=2", null);
        assertEquals(3, first.path("total").asInt()); assertEquals(3, second.path("total").asInt());
        assertEquals(1, first.path("items").size()); assertEquals(1, second.path("items").size());
        assertNotEquals(first.at("/items/0/submission/id").asText(), second.at("/items/0/submission/id").asText());
        assertEquals(0, front.data("GET", all + "not-a-receipt", null).path("total").asInt());
        front.data("DELETE", "/api/customer-submissions/" + pending, Map.of("expectedVersion", 0));
        assertEquals(0, front.data("GET", all + pending, null).path("total").asInt());
    }

    @Test void pendingLastPageReturnsRemainingOrdersAfterAnotherClerkProcessesOne() throws Exception {
        var staff = admin(); entry(staff); String last = null;
        var source = store.entryForOwner(UUID.fromString(staff.id));
        // 队列容量夹具直接入库，公开入口限流由独立测试覆盖。
        for (int i = 0; i < 21; i++) {
            var input = json.convertValue(content("1380000" + String.format("%04d", i), "2026-11-02T18:00:00+08:00"),
                    org.xaspire.WuhouCake.order.domain.model.aggregate.CustomerSubmission.Content.class);
            last = new TransactionTemplate(transactions).execute(tx ->
                    store.submit(source, UUID.randomUUID(), UUID.randomUUID().toString(), null, input, Instant.now()).id().toString());
        }
        String path = "/api/customer-submissions?view=summary&mine=true&status=PENDING&keyword=1380000&page=2&size=20";
        var before = staff.data("GET", path, null);
        assertEquals(2, before.path("page").asInt()); assertEquals(21, before.path("total").asInt());
        assertEquals(1, before.path("items").size());
        staff.data("DELETE", "/api/customer-submissions/" + last, Map.of("expectedVersion", 0));
        var after = staff.data("GET", path, null);
        assertEquals(1, after.path("page").asInt()); assertEquals(20, after.path("total").asInt());
        assertEquals(20, after.path("items").size());
        var empty = staff.data("GET", path.replace("keyword=1380000", "keyword=999999"), null);
        assertEquals(1, empty.path("page").asInt()); assertEquals(0, empty.path("total").asInt());
    }

    @Test void submissionListKeepsCountAndRowsInOneSnapshotDuringConfirmation() throws Exception {
        var staff = admin(); var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String id = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", review(input, staff.id, 12300)));
        var counted = new CountDownLatch(1); var release = new CountDownLatch(1);
        var once = new java.util.concurrent.atomic.AtomicBoolean();
        org.mockito.stubbing.Answer<Object> pause = invocation -> {
            Object result = invocation.callRealMethod();
            if (once.compareAndSet(false, true)) { counted.countDown(); await(release); }
            return result;
        };
        doAnswer(pause).when(store).count(null, "PENDING", "");
        doAnswer(pause).when(store).search(isNull(), eq("PENDING"), eq(""), anyInt(), anyLong());
        try (var pool = Executors.newSingleThreadExecutor()) {
            var read = pool.submit(() -> staff.data("GET", "/api/customer-submissions?mine=false&status=PENDING", null));
            try {
                assertTrue(counted.await(10, TimeUnit.SECONDS));
                staff.data("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1));
            } finally { release.countDown(); }
            var result = read.get(10, TimeUnit.SECONDS);
            assertEquals(1, result.path("total").asInt()); assertEquals(1, result.path("items").size());
            assertEquals("PENDING", result.at("/items/0/submission/status").asText());
            assertEquals(0, result.at("/items/0/duplicates").size());
        } finally { release.countDown(); }
        assertEquals(0, staff.data("GET", "/api/customer-submissions?status=PENDING", null).path("total").asInt());
    }

    @Test void submissionHistoryUsesStableBoundariesWhenNewReviewsArrive() throws Exception {
        var staff = admin();
        var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String id = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        var path = "/api/customer-submissions/" + id;
        for (int i = 0; i < 6; i++)
            staff.data("PATCH", path, Map.of("expectedVersion", i, "review", review(input, staff.id, 100 + i)));
        var first = staff.data("GET", path, null);
        assertEquals(5, first.path("activities").size());
        var cursor = first.path("nextBeforeId").asText();
        assertEquals(first.at("/activities/4/id").asText(), cursor);
        staff.data("PATCH", path, Map.of("expectedVersion", 6, "review", review(input, staff.id, 106)));
        var older = staff.data("GET", path + "/activities?beforeId=" + cursor, null);
        assertEquals(2, older.path("activities").size());
        assertEquals("SUBMITTED", older.at("/activities/1/type").asText());
        assertTrue(older.path("nextBeforeId").isNull());
        assertEquals(400, staff.request("GET", path + "/activities?beforeId=0", null).status);
    }

    @Test void submissionDetailKeepsStatusAndHistoryInOneSnapshotDuringConfirmation() throws Exception {
        var staff = admin(); var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String id = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", review(input, staff.id, 12300)));
        var loaded = new CountDownLatch(1); var release = new CountDownLatch(1);
        var once = new java.util.concurrent.atomic.AtomicBoolean();
        doAnswer(invocation -> {
            Object result = invocation.callRealMethod();
            if (once.compareAndSet(false, true)) { loaded.countDown(); await(release); }
            return result;
        }).when(store).find(UUID.fromString(id), false);
        try (var pool = Executors.newSingleThreadExecutor()) {
            var read = pool.submit(() -> staff.data("GET", "/api/customer-submissions/" + id, null));
            try {
                assertTrue(loaded.await(10, TimeUnit.SECONDS));
                staff.data("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1));
            } finally { release.countDown(); }
            var result = read.get(10, TimeUnit.SECONDS);
            assertEquals("PENDING", result.at("/submission/status").asText());
            assertEquals(0, result.path("duplicates").size());
            for (var activity : result.path("activities")) assertNotEquals("CONFIRMED", activity.path("type").asText());
        } finally { release.countDown(); }
        assertEquals("CONFIRMED", staff.data("GET", "/api/customer-submissions/" + id, null).at("/submission/status").asText());
    }

    @Test void newReviewPricesAreIgnoredAndLegacyPricesAreRetainedOnConfirmation() throws Exception {
        var staff = admin(); var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String id = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        var review = new LinkedHashMap<String, Object>(review(input, staff.id, 12300));
        review.put("prices", List.of(Map.of("unitPriceCents", -1, "memberPriceCents", 1.234), Map.of("unitPriceCents", 2300, "memberPriceCents", 0)));
        var saved = staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", review));
        assertTrue(saved.at("/submission/reviewed/prices/0/unitPriceCents").isNull());
        assertTrue(saved.at("/submission/reviewed/prices/0/memberPriceCents").isNull());
        assertTrue(saved.at("/submission/reviewed/prices/1/unitPriceCents").isNull());
        jdbc.update("UPDATE customer_order_submission SET reviewed=jsonb_set(jsonb_set(reviewed,'{prices,0,unitPriceCents}','12000'::jsonb),'{prices,0,memberPriceCents}','10000'::jsonb) WHERE id=?::uuid", id);
        var old = staff.data("GET", "/api/customer-submissions/" + id, null);
        assertEquals(12000, old.at("/submission/reviewed/prices/0/unitPriceCents").asInt());
        assertEquals(12000L, jdbc.queryForObject("SELECT (reviewed#>>'{prices,0,unitPriceCents}')::bigint FROM customer_order_submission WHERE id=?::uuid", Long.class, id));
        var invalid = new LinkedHashMap<>(review); invalid.put("prices", List.of(Map.of("unitPriceCents", 500), Map.of("unitPriceCents", -1)));
        assertEquals(200, staff.request("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 1, "review", invalid)).status);
        var confirmed = staff.data("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1));
        String orderId = confirmed.at("/submission/orderId").asText();
        assertEquals(12000L, jdbc.queryForObject("SELECT unit_price_cents FROM cake_order_item WHERE order_id=?::uuid AND product_type='CAKE'", Long.class, orderId));
        assertNull(jdbc.queryForObject("SELECT unit_price_cents FROM cake_order_item WHERE order_id=?::uuid AND product_type='OTHER'", Long.class, orderId));
        assertEquals(12300L, jdbc.queryForObject("SELECT total_amount_cents FROM cake_order WHERE id=?::uuid", Long.class, orderId));
    }

    @Test void actualV26SubmissionCanRetryAfterUpgradeWithoutReplacingOriginal() throws Exception {
        JsonNode fixture;
        try (var file = getClass().getResourceAsStream("/v26-submission-retry.json")) {
            fixture = json.readTree(Objects.requireNonNull(file));
        }
        UUID requestId = UUID.fromString(fixture.path("requestId").asText());
        UUID id = UUID.fromString(fixture.path("submissionId").asText());
        String fingerprint = fixture.path("fingerprint").asText();
        var staff = admin(); String token = entry(staff);
        UUID entryId = jdbc.queryForObject("SELECT id FROM customer_order_entry WHERE token=?", UUID.class, token);
        UUID owner = UUID.fromString(staff.id);
        String schema = "retry_v26_" + UUID.randomUUID().toString().replace("-", "");
        try {
            var flyway = Flyway.configure().dataSource(dataSource).schemas(schema).defaultSchema(schema).locations("classpath:db/migration")
                    .initSql("SET TIME ZONE 'UTC'");
            flyway.target("26").load().migrate();
            jdbc.update("INSERT INTO " + schema + ".customer_order_entry(id,owner_id,owner_name,token,enabled) VALUES(?,?,?,'v26-retry-fixture',true)", entryId, owner, "合成客服");
            jdbc.update("INSERT INTO " + schema + ".customer_order_submission(id,entry_id,owner_id,owner_name,request_id,fingerprint,original,original_phone,requested_date,status,created_at,updated_at)"
                            + " VALUES(?,?,?,'合成客服',?,?,?::jsonb,'13800000000',DATE '2026-11-02','PENDING',now(),now())",
                    id, entryId, owner, requestId, fingerprint, fixture.path("original").toString());
            flyway.target("37").load().migrate();
            UUID exactId = UUID.randomUUID();
            jdbc.update("INSERT INTO " + schema + ".customer_order_submission(id,entry_id,owner_id,owner_name,request_id,fingerprint,original,original_phone,requested_date,status,created_at,updated_at)"
                            + " VALUES(?,?,?,'合成客服',?,?,?::jsonb,'13800000000',DATE '2026-11-02','PENDING',now(),now())",
                    exactId, entryId, owner, UUID.randomUUID(), fingerprint, fixture.path("original").toString());
            flyway.target("38").load().migrate();
            Instant cutover = jdbc.queryForObject("SELECT installed_on AT TIME ZONE 'UTC' FROM " + schema
                    + ".flyway_schema_history WHERE version='37'", java.sql.Timestamp.class).toInstant();
            flyway.initSql(fingerprintCutover(cutover, "UTC")).target("39").load().migrate();
            assertEquals(1, jdbc.queryForObject("SELECT fingerprint_version FROM " + schema + ".customer_order_submission WHERE id=?", Integer.class, id));
            assertEquals(2, jdbc.queryForObject("SELECT fingerprint_version FROM " + schema + ".customer_order_submission WHERE id=?", Integer.class, exactId));
            jdbc.update("INSERT INTO customer_order_submission SELECT * FROM " + schema + ".customer_order_submission WHERE id=?", id);
        } finally { jdbc.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE"); }
        jdbc.update("INSERT INTO customer_submission_activity(submission_id,type,actor_type,actor_name,details,created_at) VALUES(?,'SUBMITTED','CUSTOMER','合成客户','{}'::jsonb,now())", id);
        var original = jdbc.queryForObject("SELECT original::text FROM customer_order_submission WHERE id=?", String.class, id);
        var input = fixture.path("request");
        try (var pool = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var first = pool.submit(() -> submit(token, input, requestId));
            var second = pool.submit(() -> submit(token, input, requestId));
            assertEquals(id.toString(), first.get(10, TimeUnit.SECONDS).at("/data/submissionId").asText());
            assertEquals(id.toString(), second.get(10, TimeUnit.SECONDS).at("/data/submissionId").asText());
        }
        assertEquals(original, jdbc.queryForObject("SELECT original::text FROM customer_order_submission WHERE id=?", String.class, id));
        assertEquals(fingerprint, jdbc.queryForObject("SELECT fingerprint FROM customer_order_submission WHERE id=?", String.class, id));
        assertEquals(1, count("customer_order_submission"));
        assertEquals(1, count("customer_submission_activity"));
        for (String field : List.of("quantity", "specification", "phone", "requestedReceiveAt")) {
            var changed = ((com.fasterxml.jackson.databind.node.ObjectNode) input).deepCopy();
            var product = (com.fasterxml.jackson.databind.node.ObjectNode) changed.path("items").get(1);
            switch (field) {
                case "quantity" -> product.put(field, 44);
                case "specification" -> ((com.fasterxml.jackson.databind.node.ObjectNode) product.path("attributes")).put(field, "改备注");
                case "phone" -> changed.put(field, "13800000001");
                case "requestedReceiveAt" -> changed.put(field, "2026-11-02T19:00:00+08:00");
                default -> throw new AssertionError(field);
            }
            var conflict = new Client().request("POST", submitPath(token), changed, requestId.toString());
            assertEquals(409, conflict.status, field);
            assertEquals("IDEMPOTENCY_KEY_CONFLICT", conflict.body.path("code").asText(), field);
        }
        String path = "/api/customer-submissions/" + id;
        var review = Map.of("content", input, "totalAmountCents", 10000, "attributionMode", "CONFIRMER");
        staff.data("PATCH", path, Map.of("expectedVersion", 0, "review", review));
        staff.data("POST", path + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1));
        assertEquals(id.toString(), submit(token, input, requestId).at("/data/submissionId").asText());
        assertEquals(1, count("cake_order"));
    }

    @Test void reviewedQuotesFollowIdsThroughDeletionReorderAndConfirmation() throws Exception {
        var staff = admin(); String token = entry(staff);
        var input = new LinkedHashMap<>(content("13800000000", "2026-11-02T18:00:00+08:00"));
        var a = Map.of("name", "茶饮", "productType", "OTHER", "quantity", 1, "attributes", Map.of("specification", "多冰"));
        var b = Map.of("name", "茶饮", "productType", "OTHER", "quantity", 1, "attributes", Map.of("specification", "少冰"));
        input.put("items", List.of(a, b, b));
        UUID requestId = UUID.randomUUID();
        var receipt = submit(token, input, requestId);
        String path = "/api/customer-submissions/" + receipt.at("/data/submissionId").asText();
        var withClientId = new LinkedHashMap<>(input);
        var claimedId = new LinkedHashMap<String, Object>(a); claimedId.put("itemId", UUID.randomUUID());
        withClientId.put("items", List.of(claimedId, b, b));
        assertEquals(receipt, submit(token, withClientId, requestId));
        var reviewed = staff.data("PATCH", path, Map.of("expectedVersion", 0, "review", review(input, staff.id, 12000)));
        assertTrue(reviewed.at("/submission/original/items/0/itemId").isMissingNode());
        var savedItems = reviewed.at("/submission/reviewed/content/items");
        String first = savedItems.get(0).path("itemId").asText(), second = savedItems.get(1).path("itemId").asText(), third = savedItems.get(2).path("itemId").asText();
        assertEquals(3, Set.of(UUID.fromString(first), UUID.fromString(second), UUID.fromString(third)).size());
        jdbc.update("UPDATE customer_order_submission SET reviewed=jsonb_set(reviewed,'{prices}',?::jsonb) WHERE id=?::uuid",
                "[{\"unitPriceCents\":1000},{\"unitPriceCents\":2200,\"memberPriceCents\":0},{\"unitPriceCents\":3300}]", receipt.at("/data/submissionId").asText());

        var legacy = new LinkedHashMap<>(input); legacy.put("items", List.of(b, b));
        var conflict = staff.request("PATCH", path, Map.of("expectedVersion", 1, "review", review(legacy, staff.id, 12000)));
        assertEquals(409, conflict.status);
        assertEquals("SUBMISSION_ITEM_ID_CONFLICT", conflict.body.path("code").asText());
        assertEquals(1000, staff.data("GET", path, null).at("/submission/reviewed/prices/0/unitPriceCents").asInt());

        var editedSecond = new LinkedHashMap<String, Object>(b);
        editedSecond.put("itemId", second); editedSecond.put("name", "核对茶饮"); editedSecond.put("quantity", 2);
        var retainedThird = new LinkedHashMap<String, Object>(b); retainedThird.put("itemId", third);
        var added = new LinkedHashMap<String, Object>(b); added.put("itemId", UUID.randomUUID());
        var changed = new LinkedHashMap<>(input); changed.put("items", List.of(retainedThird, editedSecond, added));
        var duplicateIds = new LinkedHashMap<>(input); duplicateIds.put("items", List.of(editedSecond, editedSecond));
        assertEquals(409, staff.request("PATCH", path, Map.of("expectedVersion", 1, "review", review(duplicateIds, staff.id, 12000))).status);
        var request = Map.of("expectedVersion", 1, "review", review(changed, staff.id, 12000));
        var saved = staff.data("PATCH", path, request);
        assertEquals(third, saved.at("/submission/reviewed/content/items/0/itemId").asText());
        assertEquals(3300, saved.at("/submission/reviewed/prices/0/unitPriceCents").asInt());
        assertEquals(2200, saved.at("/submission/reviewed/prices/1/unitPriceCents").asInt());
        assertEquals(0, saved.at("/submission/reviewed/prices/1/memberPriceCents").asInt());
        assertTrue(saved.at("/submission/reviewed/prices/2/unitPriceCents").isNull());
        assertEquals(409, staff.request("PATCH", path, request).status);
        var confirmed = staff.data("POST", path + "/confirm", Map.of("attributionV2", true, "expectedVersion", 2));
        String orderId = confirmed.at("/submission/orderId").asText();
        assertEquals(2200L, jdbc.queryForObject("SELECT unit_price_cents FROM cake_order_item WHERE order_id=?::uuid AND name='核对茶饮'", Long.class, orderId));
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM cake_order_item WHERE order_id=?::uuid AND unit_price_cents=3300", Integer.class, orderId));
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM cake_order_item WHERE order_id=?::uuid AND unit_price_cents IS NULL", Integer.class, orderId));
    }

    @Test void migrationAssignsIdsToReviewedPendingRowsWithoutReorderingPrices() throws Exception {
        String schema = "reviewed_migration_" + UUID.randomUUID().toString().replace("-", "");
        try (var connection = dataSource.getConnection()) {
            var single = new SingleConnectionDataSource(connection, true);
            var flyway = Flyway.configure().dataSource(single).schemas(schema).defaultSchema(schema).locations("classpath:db/migration");
            flyway.target("28").load().migrate();
            connection.setSchema(schema);
            var old = new JdbcTemplate(single);
            UUID owner = UUID.randomUUID(), entry = UUID.randomUUID(), id = UUID.randomUUID();
            old.update("INSERT INTO customer_order_entry(id,owner_id,owner_name,token,enabled) VALUES(?,?,?,'reviewed-migration-token',true)", entry, owner, "合成客服");
            var input = content("13800000000", "2026-11-02T18:00:00+08:00");
            var review = new LinkedHashMap<String, Object>(review(input, owner.toString(), 10000));
            review.put("prices", List.of(Map.of("unitPriceCents", 1200), Map.of("unitPriceCents", 3900)));
            old.update("INSERT INTO customer_order_submission(id,entry_id,owner_id,owner_name,request_id,fingerprint,original,reviewed,original_phone,requested_date,status,created_at,updated_at)"
                            + " VALUES(?,?,?,'合成客服',?,'old-fingerprint',?::jsonb,?::jsonb,'13800000000',DATE '2026-11-02','PENDING',now(),now())",
                    id, entry, owner, UUID.randomUUID(), json.writeValueAsString(input), json.writeValueAsString(review));
            var migrated = flyway.target("29").load();
            migrated.migrate();
            connection.setSchema(schema);
            var first = old.queryForObject("SELECT reviewed::text FROM customer_order_submission WHERE id=?", String.class, id);
            var value = json.readTree(first);
            assertNotEquals(UUID.fromString(value.at("/content/items/0/itemId").asText()), UUID.fromString(value.at("/content/items/1/itemId").asText()));
            assertEquals(1200, value.at("/prices/0/unitPriceCents").asInt());
            assertEquals(3900, value.at("/prices/1/unitPriceCents").asInt());
            assertTrue(old.queryForObject("SELECT original #>> '{items,0,itemId}' IS NULL FROM customer_order_submission WHERE id=?", Boolean.class, id));
            assertEquals(0, migrated.migrate().migrationsExecuted);
            connection.setSchema(schema);
            assertEquals(first, old.queryForObject("SELECT reviewed::text FROM customer_order_submission WHERE id=?", String.class, id));
        } finally { jdbc.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE"); }
    }

    @Test void anonymousMultiProductRequirementsRemainOutsideOrdersUntilExplicitConfirmation() throws Exception {
        var staff = admin(); String token = entry(staff); var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        var receipt = submit(token, input, UUID.randomUUID()); String id = receipt.at("/data/submissionId").asText();
        assertEquals(0, count("cake_order")); assertEquals(1, count("customer_order_submission"));
        assertEquals(1, staff.data("GET", "/api/customer-submissions/pending-count", null).path("count").asInt());
        var detail = staff.data("GET", "/api/customer-submissions/" + id, null);
        assertEquals("客户（手机号未验证）", detail.at("/activities/0/actorName").asText());
        assertTrue(detail.at("/activities/0/actorId").isNull()); assertEquals("CUSTOMER", detail.at("/activities/0/actorType").asText());
        assertEquals("原味", detail.at("/submission/original/items/0/attributes/base").asText());
        assertEquals("原味奶油", detail.at("/submission/original/items/0/attributes/flavor").asText());
        assertFalse(detail.at("/submission/original/items/1/attributes").has("base"));
        assertFalse(detail.at("/submission/original/items/1/attributes").has("flavor"));
        var review = review(input, staff.id, 12300);
        assertEquals(400, staff.request("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 0)).status);
        staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", review));
        assertEquals("原味奶油", staff.data("GET", "/api/customer-submissions/" + id, null).at("/submission/reviewed/content/items/0/attributes/flavor").asText());
        var confirmed = staff.data("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1));
        String orderId = confirmed.at("/submission/orderId").asText(); assertEquals(1, count("cake_order"));
        assertEquals(0, staff.data("GET", "/api/customer-submissions/pending-count", null).path("count").asInt());
        var order = staff.data("GET", "/api/orders/" + orderId, null);
        assertTrue(order.path("orderingMethod").isNull(), "客户填单不能自动归为小程序");
        assertEquals(staff.id, order.at("/creditedEmployee/accountId").asText()); assertEquals(staff.id, order.path("createdBy").asText());
        assertEquals("CAKE_BASE", order.path("status").asText()); assertEquals("UNPAID", order.path("paymentStatus").asText());
        assertEquals(12300, order.path("totalAmountCents").asLong()); assertEquals(2, order.path("items").size());
        assertEquals(List.of("生日蛋糕", "纸杯蛋糕"), order.path("items").valueStream().map(i -> i.path("name").asText()).toList());
        assertEquals(List.of(1, 2), jdbc.queryForList(
                "SELECT position FROM cake_order_item WHERE order_id=?::uuid ORDER BY position", Integer.class, orderId));
        order.path("items").forEach(product -> {
            if ("CAKE".equals(product.path("productType").asText())) assertEquals("原味奶油", product.at("/attributes/flavor").asText());
        });
        assertEquals("原味奶油", jdbc.queryForObject("SELECT attributes->>'flavor' FROM cake_order_item WHERE order_id=?::uuid AND product_type='CAKE'", String.class, orderId));
        assertEquals("2026-11-02T08:00:00Z", order.at("/fulfillment/plannedHandoffAt").asText());
        assertEquals("CUSTOMER_SUBMITTED", jdbc.queryForObject("SELECT source FROM cake_order WHERE id=?::uuid", String.class, orderId));
        var log = staff.data("GET", "/api/orders/" + orderId + "/activities", null).at("/items/0");
        assertEquals("CUSTOMER_SUBMITTED", log.at("/details/source").asText()); assertEquals(staff.id, log.path("actorId").asText());
        var origin = staff.data("GET", "/api/orders/" + orderId + "/customer-origin", null);
        assertEquals(id, origin.path("submissionId").asText()); assertEquals("2026-11-02T10:00:00Z", origin.path("requestedReceiveAt").asText());
        assertEquals(orderId, staff.data("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).at("/submission/orderId").asText());
        assertEquals(409, staff.request("DELETE", "/api/customer-submissions/" + id, Map.of("expectedVersion", 2)).status);
    }
    @Test void missingHandoffUsesPickupAliasAndExplicitClearingClearsBothMirrors() throws Exception {
        var staff = admin(); var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String id = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        var review = new LinkedHashMap<>(review(input, staff.id, 12300)); review.put("plannedHandoffAt", null); review.put("plannedFinishAt", "2026-11-02T15:00:00+08:00");
        staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", review));
        String orderId = staff.data("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).at("/submission/orderId").asText();
        var order = staff.data("GET", "/api/orders/" + orderId, null);
        assertEquals("2026-11-02T10:00:00Z", order.at("/fulfillment/plannedHandoffAt").asText());
        assertEquals("2026-11-02T07:00:00Z", order.at("/fulfillment/plannedFinishAt").asText());
        assertEquals("2026-11-02T10:00:00Z", order.at("/fulfillment/requestedReceiveAt").asText());
        assertNotNull(jdbc.queryForObject("SELECT planned_handoff_at FROM cake_order WHERE id=?::uuid", java.sql.Timestamp.class, orderId));
        var calendar = staff.data("GET", "/api/orders/calendar/days?from=2026-11-02&to=2026-11-03", null).get(0);
        assertEquals(1, calendar.path("orderCount").asInt()); assertEquals("2026-11-02", calendar.path("calendarDate").asText());
        var pending = staff.data("GET", "/api/orders/workbench?date=2026-11-02", null).at("/pendingOrders/0");
        assertEquals(orderId, pending.path("orderId").asText()); assertEquals("2026-11-02T10:00:00Z", pending.path("plannedHandoffAt").asText());
        assertEquals("2026-11-02T10:00:00Z", pending.path("requestedReceiveAt").asText());
        var export = HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/orders/" + orderId + "/exports/xlsx"))
                .header("Authorization", "Bearer " + staff.token).POST(HttpRequest.BodyPublishers.noBody()).build();
        var download = staff.http.send(export, HttpResponse.BodyHandlers.ofByteArray()); assertEquals(200, download.statusCode());
        try (var book = new XSSFWorkbook(new ByteArrayInputStream(download.body()))) { assertTrue(book.getNumberOfSheets() > 0); }
        var filled = staff.data("PATCH", "/api/orders/" + orderId + "/information", Map.of("expectedVersion", 0, "changes", Map.of("plannedHandoffAt", "2026-11-02T16:00:00+08:00")));
        assertEquals("2026-11-02T08:00:00Z", filled.at("/fulfillment/plannedHandoffAt").asText());
        var clear = new LinkedHashMap<String, Object>(); clear.put("plannedHandoffAt", null);
        staff.data("PATCH", "/api/orders/" + orderId + "/information", Map.of("expectedVersion", 1, "changes", clear));
        var cleared = staff.data("GET", "/api/orders/" + orderId, null);
        assertTrue(cleared.at("/fulfillment/plannedHandoffAt").isNull());
        assertTrue(cleared.at("/fulfillment/requestedReceiveAt").isNull());
    }

    @Test void orderingRequirementsStaySeparateFromWorkNotesAndReflectCurrentOrderEdits() throws Exception {
        var staff = admin();
        var input = Map.of("phone", "13800000000", "fulfillmentType", "PICKUP", "requestedReceiveAt", "2026-11-02T18:00:00+08:00",
                "items", List.of(Map.of("name", "生日蛋糕", "productType", "CAKE", "quantity", 1,
                        "attributes", Map.of("size", "8", "requirements", "少糖\n不放坚果"))));
        String submission = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + submission, Map.of("expectedVersion", 0, "review", review(input, staff.id, 12000)));
        String id = staff.data("POST", "/api/customer-submissions/" + submission + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).at("/submission/orderId").asText();
        var order = staff.data("GET", "/api/orders/" + id, null);
        assertEquals("少糖\n不放坚果", order.at("/items/0/attributes/requirements").asText());
        assertEquals(0, staff.data("GET", "/api/orders/" + id + "/notes", null).path("total").asLong());
        staff.data("POST", "/api/orders/" + id + "/notes", Map.of("content", "工作交接：由晚班制作"));
        assertEquals("少糖\n不放坚果", staff.data("GET", "/api/orders/" + id, null).at("/items/0/attributes/requirements").asText());
        var attributes = new LinkedHashMap<String, Object>(json.convertValue(order.at("/items/0/attributes"), Map.class));
        attributes.put("requirements", "顾客改为正常糖");
        var revised = staff.data("PATCH", "/api/orders/" + id, Map.of("expectedVersion", order.path("version").asLong(),
                "itemId", order.at("/items/0/itemId").asText(), "changes", Map.of("attributes", attributes)));
        assertEquals("顾客改为正常糖", revised.at("/items/0/attributes/requirements").asText());
        var history = staff.data("GET", "/api/orders/" + id + "/activities?type=ITEM_CHANGED", null);
        assertEquals(staff.id, history.at("/items/0/actorId").asText());
        assertTrue(history.toString().contains("顾客改为正常糖"));
        assertEquals("工作交接：由晚班制作", staff.data("GET", "/api/orders/" + id + "/notes", null).at("/items/0/content").asText());
    }
    @Test void publicRequestsRejectInternalFieldsAndExposeNoReadOrModificationCapabilities() throws Exception {
        var staff = admin(); String token = entry(staff); var client = new Client(); var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        for (String field : List.of("totalAmountCents", "creditedEmployeeId", "source", "status")) {
            var injected = new LinkedHashMap<>(input); injected.put(field, "0"); assertEquals(400, client.request("POST", submitPath(token), injected, UUID.randomUUID().toString()).status);
        }
        var id = submit(token, input, UUID.randomUUID()).at("/data/submissionId").asText();
        assertEquals(401, client.request("GET", "/api/customer-submissions/" + id, null).status);
        assertEquals(401, client.request("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0)).status);
        assertTrue(client.request("GET", submitPath(token) + "/" + id, null).status >= 400);
        assertEquals(400, client.request("POST", submitPath(token), input).status);
        assertEquals(0, count("cake_order")); assertEquals(1, count("customer_order_submission"));
        assertEquals(1, staff.data("GET", "/api/customer-submissions/pending-count", null).path("count").asInt());
    }
    @Test void publicRequestsRejectNullAndFractionalQuantitiesWithoutConsumingTheRequestKey() throws Exception {
        var staff = admin();
        String token = entry(staff);
        var client = new Client();
        var key = UUID.randomUUID();
        var valid = content("13800000000", "2026-11-02T18:00:00+08:00");
        ObjectNode invalid = json.valueToTree(valid);
        var item = (ObjectNode) invalid.at("/items/0");
        item.putNull("quantity");
        assertEquals(400, client.request("POST", submitPath(token), invalid, key.toString()).status);
        item.put("quantity", 1.5);
        assertEquals(400, client.request("POST", submitPath(token), invalid, key.toString()).status);
        assertEquals(0, staff.data("GET", "/api/customer-submissions/pending-count", null).path("count").asInt());

        submit(token, valid, key);
        assertEquals(1, staff.data("GET", "/api/customer-submissions/pending-count", null).path("count").asInt());
        assertEquals(0, count("cake_order"));
    }
    @Test void sameRequestIsIdempotentButNewRequestsNeedFullDuplicateAcknowledgement() throws Exception {
        var staff = admin(); String token = entry(staff); var input = content("13800000000", "2026-11-02T18:00:00+08:00"); var key = UUID.randomUUID();
        String first = submit(token, input, key).at("/data/submissionId").asText();
        assertEquals(first, submit(token, input, key).at("/data/submissionId").asText());
        assertEquals(409, new Client().request("POST", submitPath(token), content("13800000001", "2026-11-02T18:00:00+08:00"), key.toString()).status);
        String second = submit(token, input, UUID.randomUUID()).at("/data/submissionId").asText();
        submit(token, content("13800000000", "2026-11-03T18:00:00+08:00"), UUID.randomUUID());
        assertEquals(3, count("customer_order_submission"));
        assertEquals(second, staff.data("GET", "/api/customer-submissions/" + first, null).at("/duplicates/0/id").asText());
        staff.data("PATCH", "/api/customer-submissions/" + first, Map.of("expectedVersion", 0, "review", review(input, staff.id, 12300)));
        assertEquals(409, staff.request("POST", "/api/customer-submissions/" + first + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).status);
        assertEquals(409, staff.request("POST", "/api/customer-submissions/" + first + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1, "acknowledgedNewerSubmissionId", second)).status);
        var checked = staff.data("GET", "/api/customer-submissions/" + first, null);
        assertEquals(200, staff.request("POST", "/api/customer-submissions/" + first + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1, "duplicateCheckToken", checked.path("duplicateCheckToken").asText())).status);
        staff.data("DELETE", "/api/customer-submissions/" + second, Map.of("expectedVersion", 0));
        assertEquals("DELETED", staff.data("GET", "/api/customer-submissions/" + second, null).at("/submission/status").asText());
        assertEquals(3, count("customer_order_submission")); assertEquals(1, staff.data("GET", "/api/customer-submissions?mine=false", null).path("total").asInt());
    }
    @Test void submissionSummaryMatchesReviewWarningsWithoutReturningCandidateDetails() throws Exception {
        var staff = admin(); var other = employee(staff, "0002", "FRONT_DESK");
        var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String duplicate = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        var peerInput = content("13500000000", "2026-11-03T00:30:00+08:00");
        String peer = submit(entry(other), peerInput, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + peer, Map.of("expectedVersion", 0, "review", review(input, staff.id, 12300)));
        var cancelledInput = content("13900000000", "2026-11-02T18:00:00+08:00");
        String cancelledOnly = submit(entry(staff), cancelledInput, UUID.randomUUID()).at("/data/submissionId").asText();
        String cancelledOrder = manualOrder(staff, "139-0000-0000", "2026-11-02");
        jdbc.update("UPDATE cake_order SET status='CANCELLED' WHERE id=?::uuid", cancelledOrder);
        var independent = content("13700000000", "2026-11-02T18:00:00+08:00");
        String confirmed = submit(entry(staff), independent, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + confirmed, Map.of("expectedVersion", 0, "review", review(independent, staff.id, 12300)));
        staff.data("POST", "/api/customer-submissions/" + confirmed + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1));

        var result = staff.data("GET", "/api/customer-submissions?view=summary&status=ALL", null);
        assertEquals(3, result.path("total").asInt());
        var warnings = new HashMap<String, Boolean>();
        for (var row : result.path("items")) {
            String id = row.at("/submission/id").asText();
            var detail = staff.data("GET", "/api/customer-submissions/" + id, null);
            boolean expected = false;
            for (var candidate : detail.path("duplicates")) expected |= candidate.path("requiresAcknowledgement").asBoolean();
            assertTrue(row.path("requiresAcknowledgement").isBoolean());
            assertEquals(expected, row.path("requiresAcknowledgement").asBoolean());
            assertFalse(row.has("duplicates"));
            assertFalse(row.has("duplicateCheckToken"));
            warnings.put(id, expected);
        }
        assertEquals(Map.of(duplicate, true, cancelledOnly, false, confirmed, false), warnings);
    }

    @Test void duplicatesIncludeAllAgesOwnersAndManualOrdersAndConfirmedSubmissionsAppearOnlyAsOrders() throws Exception {
        var staff = admin(); var other = employee(staff, "0002", "FRONT_DESK");
        var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String manual = manualOrder(staff, "138 (0000)-0000", "2026-11-02");
        String first = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        String second = submit(entry(other), input, UUID.randomUUID()).at("/data/submissionId").asText();
        String third = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + first, Map.of("expectedVersion", 0, "review", review(input, staff.id, 12300)));
        staff.data("PATCH", "/api/customer-submissions/" + third, Map.of("expectedVersion", 0, "review", review(input, staff.id, 12300)));
        var before = staff.data("GET", "/api/customer-submissions/" + first, null);
        assertEquals(Set.of(manual, second, third), duplicateIds(before));
        var manualRecord = duplicate(before, manual);
        assertEquals("店长", manualRecord.path("handledBy").asText()); assertEquals(2, manualRecord.at("/items/0/quantity").asInt());
        assertEquals(9900, manualRecord.path("totalAmountCents").asLong());
        assertEquals(409, staff.request("POST", "/api/customer-submissions/" + third + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).status);
        var newest = staff.data("GET", "/api/customer-submissions/" + third, null);
        String confirmedOrder = staff.data("POST", "/api/customer-submissions/" + third + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1,
                "duplicateCheckToken", newest.path("duplicateCheckToken").asText())).at("/submission/orderId").asText();
        assertEquals(409, confirmWithToken(staff, first, before).status);
        var current = staff.data("GET", "/api/customer-submissions/" + first, null);
        assertEquals(Set.of(manual, second, confirmedOrder), duplicateIds(current));
        assertEquals("ORDER", duplicate(current, confirmedOrder).path("kind").asText());
        assertTrue(Set.of("PICKUP", "DELIVERY").contains(duplicate(current, confirmedOrder).path("fulfillmentType").asText()));
        assertTrue(duplicate(current, second).path("fulfillmentType").isNull());
        var confirmed = staff.data("POST", "/api/customer-submissions/" + first + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1,
                "duplicateCheckToken", current.path("duplicateCheckToken").asText()));
        var log = confirmed.at("/activities/0");
        assertEquals(staff.id, log.path("actorId").asText());
        assertEquals("CONFIRMED_INDEPENDENT_ORDER", log.at("/details/duplicateReview/decision").asText());
        assertEquals(3, log.at("/details/duplicateReview/records").size());
        assertFalse(log.at("/details/duplicateReview/records/0").has("fulfillmentType"));
    }
    @Test void duplicateMatchingUsesReviewedAndCurrentContactsAndShanghaiDatesWithoutCountryGuessing() throws Exception {
        var staff = admin(); String token = entry(staff);
        var original = content("13800000000", "2026-11-02T00:30:00+08:00");
        String first = submit(token, original, UUID.randomUUID()).at("/data/submissionId").asText();
        String peer = submit(token, content("13900000000", "2026-11-03T18:00:00+08:00"), UUID.randomUUID()).at("/data/submissionId").asText();
        String removed = submit(token, original, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("DELETE", "/api/customer-submissions/" + removed, Map.of("expectedVersion", 0));
        String manual = manualOrder(staff, "138-0000-0000", "2026-11-02");
        manualOrder(staff, "+8613800000000", "2026-11-02");
        var initial = staff.data("GET", "/api/customer-submissions/" + first, null);
        assertEquals(Set.of(manual), duplicateIds(initial));
        assertEquals("2026-11-02", duplicate(initial, manual).path("requestedReceiveDate").asText());
        var saved = staff.data("PATCH", "/api/customer-submissions/" + peer, Map.of("expectedVersion", 0, "review", review(original, staff.id, 8000)));
        assertEquals("13900000000", saved.at("/submission/original/phone").asText());
        var changed = staff.data("GET", "/api/customer-submissions/" + first, null);
        assertEquals(Set.of(manual, peer), duplicateIds(changed));
        assertNotEquals(initial.path("duplicateCheckToken"), changed.path("duplicateCheckToken"));
        var revised = content("13800000000", "2026-11-03T00:30:00+08:00");
        var revisedReview = new LinkedHashMap<>(review(revised, staff.id, 12300)); revisedReview.put("plannedHandoffAt", "2026-11-03T00:30:00+08:00");
        staff.data("PATCH", "/api/customer-submissions/" + first, Map.of("expectedVersion", 0, "review", revisedReview));
        assertTrue(duplicateIds(staff.data("GET", "/api/customer-submissions/" + first, null)).isEmpty());
        staff.data("PATCH", "/api/orders/" + manual + "/information", Map.of("expectedVersion", 0, "changes", Map.of("requestedReceiveAt", "2026-11-03T00:30:00+08:00")));
        assertEquals(Set.of(manual), duplicateIds(staff.data("GET", "/api/customer-submissions/" + first, null)));
    }
    @Test void changedCandidatesInvalidateAcknowledgementAndCancelledOrdersAreReferenceOnly() throws Exception {
        var staff = admin(); var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String id = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", review(input, staff.id, 12300)));
        var empty = staff.data("GET", "/api/customer-submissions/" + id, null);
        String manual = manualOrder(staff, "13800000000", "2026-11-02");
        assertEquals(409, confirmWithToken(staff, id, empty).status);
        var before = staff.data("GET", "/api/customer-submissions/" + id, null);
        staff.data("PATCH", "/api/orders/" + manual + "/information", Map.of("expectedVersion", 0, "changes", Map.of("totalAmountCents", 12000)));
        assertEquals(409, confirmWithToken(staff, id, before).status);
        var modified = staff.data("GET", "/api/customer-submissions/" + id, null);
        jdbc.update("UPDATE cake_order SET status='COMPLETED',version=version+1 WHERE id=?::uuid", manual);
        assertEquals(409, confirmWithToken(staff, id, modified).status);
        var completed = staff.data("GET", "/api/customer-submissions/" + id, null);
        assertTrue(duplicate(completed, manual).path("requiresAcknowledgement").asBoolean());
        assertEquals(409, staff.request("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).status);
        jdbc.update("UPDATE cake_order SET status='CANCELLED',version=version+1 WHERE id=?::uuid", manual);
        assertEquals(409, confirmWithToken(staff, id, completed).status);
        var cancelled = staff.data("GET", "/api/customer-submissions/" + id, null);
        assertEquals("CANCELLED", duplicate(cancelled, manual).path("status").asText());
        assertFalse(duplicate(cancelled, manual).path("requiresAcknowledgement").asBoolean());
        assertEquals(200, staff.request("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).status);
    }
    @Test void anotherFrontDeskCanConfirmWithoutCreditingTheEntryOwnerAndChefsCannotHandleSubmissions() throws Exception {
        var admin = admin(); var front = employee(admin, "0002", "FRONT_DESK"); var chef = employee(admin, "0003", "PASTRY_CHEF");
        var input = content("13800000000", "2026-11-02T18:00:00+08:00"); String id = submit(entry(front), input, UUID.randomUUID()).at("/data/submissionId").asText();
        assertEquals(403, chef.request("GET", "/api/customer-submissions?mine=false", null).status);
        assertEquals(403, chef.request("GET", "/api/customer-submissions/" + id, null).status);
        assertEquals(403, chef.request("POST", "/api/customer-submissions/entry", Map.of("action", "CREATE")).status);
        assertEquals(0, admin.data("GET", "/api/customer-submissions", null).path("total").asInt());
        assertEquals(1, admin.data("GET", "/api/customer-submissions?mine=false", null).path("total").asInt());
        admin.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", review(input, admin.id, 10000)));
        String orderId = admin.data("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).at("/submission/orderId").asText();
        assertEquals(admin.id, admin.data("GET", "/api/orders/" + orderId, null).at("/creditedEmployee/accountId").asText());
        assertEquals(front.id, admin.data("GET", "/api/orders/" + orderId + "/customer-origin", null).path("entryOwnerId").asText());
    }
    @Test void resetDisableAndArchivedOwnerRejectNewSubmissionsButKeepExistingRequirements() throws Exception {
        var admin = admin(); var front = employee(admin, "0002", "FRONT_DESK"); String old = entry(front);
        submit(old, content("13800000000", "2026-11-02T18:00:00+08:00"), UUID.randomUUID());
        front.data("POST", "/api/customer-submissions/entry", Map.of("action", "DISABLE"));
        assertEquals(404, new Client().request("GET", "/api/public/order-entries/" + old, null).status);
        front.data("POST", "/api/customer-submissions/entry", Map.of("action", "RESET"));
        assertEquals(404, new Client().request("POST", submitPath(old), content("13800000000", "2026-11-02T18:00:00+08:00"), UUID.randomUUID().toString()).status);
        String current = entry(front); assertNotEquals(old, current);
        admin.data("POST", "/api/admin/employees/" + front.id + "/archive", Map.of());
        assertEquals(404, new Client().request("GET", "/api/public/order-entries/" + current, null).status);
        assertEquals(1, admin.data("GET", "/api/customer-submissions?mine=false", null).path("total").asInt());
    }
    @Test void entryManagementReportsOwnerEligibilitySeparatelyFromTheSwitch() throws Exception {
        var manager = admin();
        var front = employee(manager, "0002", "FRONT_DESK");
        String token = entry(front);
        String management = "/api/customer-submissions/entry?ownerId=" + front.id;
        String publicEntry = "/api/public/order-entries/" + token;
        String employeePath = "/api/admin/employees/" + front.id;
        var visitor = new Client();

        assertTrue(manager.data("GET", management, null).path("ownerEligible").asBoolean());
        assertEquals(200, visitor.request("GET", publicEntry, null).status);
        var before = front.data("GET", "/api/me", null);
        manager.data("PATCH", employeePath, Map.of("expectedVersion", before.path("version").asLong(), "nickname", "FRONT_DESK", "jobRoles", List.of("BAKER")));
        var changed = manager.data("GET", management, null);
        assertTrue(changed.path("enabled").asBoolean());
        assertFalse(changed.path("ownerEligible").asBoolean(true));
        assertEquals(404, visitor.request("GET", publicEntry, null).status);

        var disabled = manager.data("POST", management, Map.of("action", "DISABLE"));
        assertFalse(disabled.path("enabled").asBoolean());
        var enabled = manager.data("POST", management, Map.of("action", "ENABLE"));
        assertTrue(enabled.path("enabled").asBoolean());
        assertFalse(enabled.path("ownerEligible").asBoolean(true));
        assertEquals(404, visitor.request("GET", publicEntry, null).status);

        var updated = front.data("GET", "/api/me", null);
        manager.data("PATCH", employeePath, Map.of("expectedVersion", updated.path("version").asLong(), "nickname", "FRONT_DESK", "jobRoles", List.of("FRONT_DESK")));
        var restored = manager.data("GET", management, null);
        assertTrue(restored.path("ownerEligible").asBoolean());
        assertEquals(changed.path("url"), restored.path("url"));
        assertEquals(200, visitor.request("GET", publicEntry, null).status);
    }
    @Test void concurrentConfirmationsCreateExactlyOneOrderAndReturnTheSameResult() throws Exception {
        var staff = admin(); var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String id = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", review(input, staff.id, 10000)));
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var start = new CountDownLatch(1); var a = pool.submit(() -> { start.await(); return staff.request("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)); });
            var b = pool.submit(() -> { start.await(); return staff.request("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)); }); start.countDown();
            var first = a.get(15, TimeUnit.SECONDS); var second = b.get(15, TimeUnit.SECONDS);
            assertEquals(200, first.status); assertEquals(200, second.status); assertEquals(first.body.at("/data/submission/orderId"), second.body.at("/data/submission/orderId"));
        }
        assertEquals(1, count("cake_order"));
    }
    @Test void separateSubmissionsInOneDuplicateGroupMustReviewAgainAfterConcurrentConfirmation() throws Exception {
        var staff = admin(); String token = entry(staff);
        var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        var independent = content("13800000000", "2026-11-03T18:00:00+08:00");
        String first = submit(token, input, UUID.randomUUID()).at("/data/submissionId").asText();
        String second = submit(token, input, UUID.randomUUID()).at("/data/submissionId").asText();
        String third = submit(token, independent, UUID.randomUUID()).at("/data/submissionId").asText();
        var secondCredited = employee(staff, "0002", "FRONT_DESK");
        var thirdCredited = employee(staff, "0003", "FRONT_DESK");
        for (String id : List.of(first, second, third)) {
            String credited = id.equals(third) ? thirdCredited.id : id.equals(second) ? secondCredited.id : staff.id;
            var current = new LinkedHashMap<>(review(id.equals(third) ? independent : input, credited, 10000));
            if (id.equals(third)) current.put("plannedHandoffAt", independent.get("requestedReceiveAt"));
            staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", current));
        }

        var beforeFirst = staff.data("GET", "/api/customer-submissions/" + first, null);
        var beforeSecond = staff.data("GET", "/api/customer-submissions/" + second, null);
        var acquired = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var secondAttempted = new CountDownLatch(1);
        doAnswer(call -> {
            call.callRealMethod();
            acquired.countDown();
            assertTrue(release.await(10, TimeUnit.SECONDS));
            return null;
        }).when(store).lockDuplicateGroup(argThat(value -> value != null && value.id().toString().equals(first)));
        doAnswer(call -> {
            secondAttempted.countDown();
            return call.callRealMethod();
        }).when(store).lockDuplicateGroup(argThat(value -> value != null && value.id().toString().equals(second)));

        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var a = pool.submit(() -> confirmWithToken(staff, first, beforeFirst));
            Future<Result> b;
            try {
                assertTrue(acquired.await(10, TimeUnit.SECONDS));
                b = pool.submit(() -> confirmWithToken(staff, second, beforeSecond));
                assertTrue(secondAttempted.await(3, TimeUnit.SECONDS));
                assertEquals(200, staff.request("POST", "/api/customer-submissions/" + third + "/confirm",
                        Map.of("attributionV2", true, "expectedVersion", 1)).status);
            } finally { release.countDown(); }
            assertEquals(200, a.get(10, TimeUnit.SECONDS).status);
            var result = b.get(10, TimeUnit.SECONDS);
            assertEquals(409, result.status);
            assertEquals("DUPLICATE_REVIEW_REQUIRED", result.body.path("code").asText());
        }
        assertEquals(2, count("cake_order"));
        assertEquals(200, confirmWithToken(staff, second, staff.data("GET", "/api/customer-submissions/" + second, null)).status);
        assertEquals(3, count("cake_order"));
    }

    @Test void manualOrderAfterScanRequiresOneAcknowledgementAndReplaysOriginalOrder() throws Exception {
        var staff = admin();
        var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String submission = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + submission, Map.of("expectedVersion", 0, "review", review(input, staff.id, 10000)));
        var scanned = staff.data("POST", "/api/customer-submissions/" + submission + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1));

        var manual = manualInput("138 (0000)-0000", "2026-11-02");
        String key = UUID.randomUUID().toString();
        var warning = staff.request("POST", "/api/orders", manual, key);
        assertEquals(409, warning.status, warning.body.toString());
        assertEquals("DUPLICATE_REVIEW_REQUIRED", warning.body.path("code").asText());
        assertEquals(1, warning.body.at("/data/count").asInt());
        assertEquals(1, warning.body.at("/data/orderNos").size());
        assertFalse(warning.body.at("/data/token").asText().contains(scanned.at("/submission/orderId").asText()));
        assertEquals(1, count("cake_order"));
        assertEquals(0, count("cake_order_creation"));
        var saved = staff.request("POST", "/api/orders", manual, key, warning.body.at("/data/token").asText());
        assertEquals(201, saved.status, saved.body.toString());
        assertNotEquals(scanned.at("/submission/orderId"), saved.body.at("/data/orderId"));
        assertEquals(saved.body.at("/data/orderId"), staff.request("POST", "/api/orders", manual, key).body.at("/data/orderId"));
        assertEquals(2, count("cake_order"));
        assertEquals("CONFIRMED_INDEPENDENT_ORDER", jdbc.queryForObject(
                "SELECT details#>>'{duplicateReview,decision}' FROM cake_order_activity WHERE order_id=?::uuid AND type='CREATED'",
                String.class, saved.body.at("/data/orderId").asText()));
    }

    @Test void manualOrderDoesNotExposeMatchesToStaffWithoutPhoneAccess() throws Exception {
        var staff = admin();
        var restricted = employee(staff, "0002", "PASTRY_SUPERVISOR");
        String phone = "13800000000", date = "2026-11-02";
        manualOrder(staff, phone, date);
        var input = new LinkedHashMap<>(manualInput(phone, date));
        input.remove("totalAmountCents");

        var saved = restricted.request("POST", "/api/orders", input, UUID.randomUUID().toString());
        assertEquals(201, saved.status, saved.body.toString());
        assertTrue(saved.body.at("/data/customer").isNull());
        assertEquals(2, count("cake_order"));
    }

    @Test void manualReviewRefreshesForOrdersMovedIntoTheGroupAndAcceptsRemovedCandidates() throws Exception {
        var staff = admin();
        String first = manualOrder(staff, "13800000000", "2026-11-02");
        String second = manualOrder(staff, "13900000000", "2026-11-02");
        var manual = manualInput("13800000000", "2026-11-02");
        String key = UUID.randomUUID().toString();
        var warning = staff.request("POST", "/api/orders", manual, key);
        assertEquals(409, warning.status, warning.body.toString());

        staff.data("PATCH", "/api/orders/" + second + "/information",
                Map.of("expectedVersion", 0, "changes", Map.of("phone", "13800000000")));
        var changed = staff.request("POST", "/api/orders", manual, key, warning.body.at("/data/token").asText());
        assertEquals(409, changed.status, changed.body.toString());
        assertEquals(2, changed.body.at("/data/count").asInt());
        staff.data("POST", "/api/orders/" + first + "/cancel", Map.of("expectedVersion", 0, "reason", "取消合成订单"));
        var saved = staff.request("POST", "/api/orders", manual, key, changed.body.at("/data/token").asText());
        assertEquals(201, saved.status, saved.body.toString());
        assertEquals(3, count("cake_order"));
    }

    @Test void scanWaitsForAnInFlightManualOrderWithTheSamePhoneAndPickupDate() throws Exception {
        var staff = admin();
        var manualStaff = employee(staff, "0002", "FRONT_DESK");
        var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String submission = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + submission, Map.of("expectedVersion", 0, "review", review(input, staff.id, 10000)));
        var manualHoldingGroup = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        doAnswer(call -> {
            var candidates = call.callRealMethod();
            manualHoldingGroup.countDown();
            await(release);
            return candidates;
        }).when(store).activeOrders(any());

        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var manual = pool.submit(() -> manualOrder(manualStaff, "138-0000-0000", "2026-11-02"));
            Future<Result> scan;
            try {
                await(manualHoldingGroup);
                scan = pool.submit(() -> staff.request("POST", "/api/customer-submissions/" + submission + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)));
                var deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
                boolean waiting;
                do {
                    waiting = Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted)", Boolean.class));
                    if (!waiting) Thread.sleep(20);
                } while (!waiting && System.nanoTime() < deadline);
                assertTrue(waiting);
            } finally { release.countDown(); }
            assertFalse(manual.get(10, TimeUnit.SECONDS).isBlank());
            var result = scan.get(10, TimeUnit.SECONDS);
            assertEquals(409, result.status, result.body.toString());
            assertEquals("DUPLICATE_REVIEW_REQUIRED", result.body.path("code").asText());
        }
        assertEquals(1, count("cake_order"));
    }

    @Test void aWaitingDuplicateGroupDoesNotBlockAnotherOrderForTheSameEmployee() throws Exception {
        var manager = admin();
        var employee = employee(manager, "0002", "FRONT_DESK");
        var otherSession = new Client();
        otherSession.login("0002", PASSWORD);
        String date = "2026-11-02";
        var groupLocked = new CountDownLatch(1);
        var releaseGroup = new CountDownLatch(1);
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var holder = pool.submit(() -> new TransactionTemplate(transactions).executeWithoutResult(tx -> {
                store.lockOrderDuplicateGroup(new CustomerSubmissions.DuplicateGroup("13800000000", java.time.LocalDate.parse(date)));
                groupLocked.countDown();
                await(releaseGroup);
            }));
            Future<String> waitingOrder;
            Future<Result> archive;
            try {
                await(groupLocked);
                waitingOrder = pool.submit(() -> manualOrder(employee, "13800000000", date));
                awaitDatabaseWait("pg_locks WHERE locktype='advisory' AND NOT granted");
                var independentOrder = pool.submit(() -> manualOrder(otherSession, "13900000000", date));
                assertFalse(independentOrder.get(5, TimeUnit.SECONDS).isBlank());
                assertFalse(waitingOrder.isDone());

                archive = pool.submit(() -> manager.request("POST", "/api/admin/employees/" + employee.id + "/archive", Map.of()));
                awaitDatabaseWait("pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%identity_account%FOR UPDATE%'");
                assertFalse(archive.isDone());
            } finally {
                releaseGroup.countDown();
            }
            holder.get(10, TimeUnit.SECONDS);
            assertFalse(waitingOrder.get(10, TimeUnit.SECONDS).isBlank());
            assertEquals(200, archive.get(10, TimeUnit.SECONDS).status);
        }
        assertEquals(2, count("cake_order"));
    }

    private void awaitDatabaseWait(String condition) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        do {
            if (Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS(SELECT 1 FROM " + condition + ")", Boolean.class))) return;
            Thread.sleep(20);
        } while (System.nanoTime() < deadline);
        fail("Expected PostgreSQL lock wait");
    }

    @Test void confirmationWaitsForTheReviewWithoutHoldingTheCreditedEmployeeLock() throws Exception {
        var reviewer = admin();
        var confirmer = employee(reviewer, "0002", "FRONT_DESK");
        var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        var id = submit(entry(reviewer), input, UUID.randomUUID()).at("/data/submissionId").asText();
        var path = "/api/customer-submissions/" + id;
        reviewer.data("PATCH", path, Map.of("expectedVersion", 0, "review", review(input, confirmer.id, 10000)));
        var held = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var first = new java.util.concurrent.atomic.AtomicBoolean(true);
        doAnswer(invocation -> {
            var record = invocation.callRealMethod();
            if (first.getAndSet(false)) { held.countDown(); await(release); }
            return record;
        }).when(store).find(UUID.fromString(id), true);
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var save = pool.submit(() -> reviewer.request("PATCH", path,
                    Map.of("expectedVersion", 1, "review", review(input, confirmer.id, 11000))));
            Future<Result> confirm;
            try {
                await(held);
                confirm = pool.submit(() -> confirmer.request("POST", path + "/confirm",
                        Map.of("attributionV2", true, "expectedVersion", 1)));
                awaitDatabaseWait("pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%customer_order_submission%FOR UPDATE%'");
                assertEquals(confirmer.id, jdbc.queryForObject(
                        "SELECT id::text FROM identity_account WHERE id=?::uuid FOR UPDATE NOWAIT", String.class, confirmer.id));
            } finally { release.countDown(); }
            assertEquals(200, save.get(10, TimeUnit.SECONDS).status);
            var stale = confirm.get(10, TimeUnit.SECONDS);
            assertEquals(409, stale.status);
            assertEquals("CONCURRENT_MODIFICATION", stale.body.path("code").asText());
        }
        assertEquals(0, count("cake_order"));
        confirmer.data("POST", path + "/confirm", Map.of("attributionV2", true, "expectedVersion", 2));
        assertEquals(1, count("cake_order"));
        assertEquals(11000L, jdbc.queryForObject("SELECT total_amount_cents FROM cake_order", Long.class));
    }

    @Test void confirmationLogFailureRollsBackOrderAndSubmissionTogether() throws Exception {
        var staff = admin(); var input = content("13800000000", "2026-11-02T18:00:00+08:00"); String id = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", review(input, staff.id, 10000)));
        doThrow(new DataAccessResourceFailureException("log offline")).when(store).append(any(), eq("CONFIRMED"), any(), anyString(), anyMap(), any());
        assertEquals(503, staff.request("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).status); reset(store);
        assertEquals(0, count("cake_order")); assertEquals("PENDING", staff.data("GET", "/api/customer-submissions/" + id, null).at("/submission/status").asText());
        assertEquals(1, staff.data("GET", "/api/customer-submissions/" + id, null).at("/submission/version").asLong());
    }
    @Test void sourceIpIsRateLimitedWithoutBlockingByCustomerPhone() throws Exception {
        var staff = admin(); String token = entry(staff);
        for (int i = 0; i < 10; i++) submit(token, content("1380000000" + i, "2026-11-02T18:00:00+08:00"), UUID.randomUUID());
        assertEquals(429, new Client().request("POST", submitPath(token), content("13800000099", "2026-11-02T18:00:00+08:00"), UUID.randomUUID().toString()).status);
        assertEquals(10, count("customer_order_submission"));
    }
    @Test void reviewPreservesOriginalAndRejectsStaleVersionsAndIncompleteConfirmation() throws Exception {
        var staff = admin(); var original = content("13800000000", "2026-11-02T18:00:00+08:00");
        String id = submit(entry(staff), original, UUID.randomUUID()).at("/data/submissionId").asText();
        var changed = new LinkedHashMap<>(original); changed.put("address", "核对后的合成地址");
        var draft = new LinkedHashMap<String, Object>(); draft.put("content", changed); draft.put("attributionMode", "CONFIRMER");
        var saved = staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", draft));
        assertEquals("合成地址", saved.at("/submission/original/address").asText());
        assertEquals("核对后的合成地址", saved.at("/submission/reviewed/content/address").asText());
        assertEquals("合成地址", saved.at("/activities/0/details/customerFieldChanges/address/before").asText());
        assertEquals("核对后的合成地址", saved.at("/activities/0/details/customerFieldChanges/address/after").asText());
        assertEquals(409, staff.request("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", draft)).status);
        assertEquals(400, staff.request("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).status);
        assertEquals(0, count("cake_order"));
        var fractional = new LinkedHashMap<>(review(changed, staff.id, 12300)); fractional.put("totalAmountCents", 1.5);
        assertEquals(400, staff.request("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 1, "review", fractional)).status);
        var stats = staff.data("GET", "/api/admin/orders?from=2026-11-01&to=2026-11-04", null);
        assertEquals(0, stats.at("/totals/orderCount").asInt());
    }

    @Test void reviewMoneyUsesTheSameSafeLimitAsFormalOrders() throws Exception {
        long maximum = 9_007_199_254_740_991L;
        var staff = admin(); var original = content("13800000000", "2026-11-02T18:00:00+08:00");
        String id = submit(entry(staff), original, UUID.randomUUID()).at("/data/submissionId").asText();
        var draft = new LinkedHashMap<>(review(original, staff.id, maximum));
        draft.put("prices", List.of(Map.of(), Map.of("unitPriceCents", maximum, "memberPriceCents", maximum)));
        var saved = staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", draft));
        assertEquals(maximum, saved.at("/submission/reviewed/totalAmountCents").asLong());
        var invalid = new LinkedHashMap<>(draft);
        invalid.put("totalAmountCents", maximum + 1);
        assertEquals(400, staff.request("PATCH", "/api/customer-submissions/" + id,
                Map.of("expectedVersion", 1, "review", invalid)).status);
        assertTrue(saved.at("/submission/reviewed/prices/1/unitPriceCents").isNull());
        var unchanged = staff.data("GET", "/api/customer-submissions/" + id, null);
        assertEquals(1, unchanged.at("/submission/version").asLong());
        assertEquals(maximum, unchanged.at("/submission/reviewed/totalAmountCents").asLong());
    }
    @Test void concurrentIdenticalAnonymousRequestsHaveOneReceiptAndOneSubmissionActivity() throws Exception {
        var staff = admin(); String token = entry(staff); String key = UUID.randomUUID().toString(); var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var start = new CountDownLatch(1); var a = pool.submit(() -> { start.await(); return new Client().request("POST", submitPath(token), input, key); });
            var b = pool.submit(() -> { start.await(); return new Client().request("POST", submitPath(token), input, key); }); start.countDown();
            var first = a.get(15, TimeUnit.SECONDS); var second = b.get(15, TimeUnit.SECONDS);
            assertEquals(201, first.status, first.body.toString()); assertEquals(201, second.status, second.body.toString()); assertEquals(first.body, second.body);
        }
        assertEquals(1, count("customer_order_submission")); assertEquals(1, count("customer_submission_activity"));
    }
    @Test void confirmationAndDeletionRaceHasOneConsistentWinner() throws Exception {
        var staff = admin(); var input = content("13800000000", "2026-11-02T18:00:00+08:00");
        String id = submit(entry(staff), input, UUID.randomUUID()).at("/data/submissionId").asText();
        staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", review(input, staff.id, 10000)));
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var start = new CountDownLatch(1); var a = pool.submit(() -> { start.await(); return staff.request("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)); });
            var b = pool.submit(() -> { start.await(); return staff.request("DELETE", "/api/customer-submissions/" + id, Map.of("expectedVersion", 1)); }); start.countDown();
            var first = a.get(15, TimeUnit.SECONDS); var second = b.get(15, TimeUnit.SECONDS);
            assertEquals(Set.of(200, 409), Set.of(first.status, second.status));
        }
        var data = staff.data("GET", "/api/customer-submissions/" + id, null).path("submission");
        assertEquals(2, data.path("version").asLong()); assertEquals(data.path("status").asText().equals("CONFIRMED") ? 1 : 0, count("cake_order"));
    }
    @Test void reviewedPickupOwnsCurrentTimesAndPreservesOriginalCustomerSnapshot() throws Exception {
        var staff = admin(); var original = content("13800000000", "2026-11-02T18:00:00+08:00");
        String id = submit(entry(staff), original, UUID.randomUUID()).at("/data/submissionId").asText();
        var reviewed = new LinkedHashMap<>(original); reviewed.put("requestedReceiveAt", "2026-11-02T19:00:00+08:00");
        staff.data("PATCH", "/api/customer-submissions/" + id, Map.of("expectedVersion", 0, "review", review(reviewed, staff.id, 12300)));
        String order = staff.data("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", 1)).at("/submission/orderId").asText();
        assertEquals("2026-11-02T08:00:00Z", staff.data("GET", "/api/orders/" + order, null).at("/fulfillment/requestedReceiveAt").asText());
        assertEquals("2026-11-02T10:00:00Z", staff.data("GET", "/api/orders/" + order + "/customer-origin", null).path("requestedReceiveAt").asText());
        var export = HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/orders/" + order + "/exports/xlsx"))
                .header("Authorization", "Bearer " + staff.token).POST(HttpRequest.BodyPublishers.noBody()).build();
        var download = staff.http.send(export, HttpResponse.BodyHandlers.ofByteArray()); assertEquals(200, download.statusCode());
        try (var book = new XSSFWorkbook(new ByteArrayInputStream(download.body()))) {
            var text = new StringBuilder(); var formatter = new DataFormatter();
            for (var sheet : book) for (var row : sheet) for (var cell : row) text.append(formatter.formatCellValue(cell)).append('\n');
            assertTrue(text.toString().contains("2026-11-02 16:00"), text.toString());
        }
        assertEquals(400, staff.request("PATCH", "/api/orders/" + order + "/information", Map.of("expectedVersion", 0, "changes", Map.of("requestedReceiveDate", "2026-11-03"))).status);
        var updated = staff.data("PATCH", "/api/orders/" + order + "/information", Map.of("expectedVersion", 0, "changes", Map.of("requestedReceiveAt", "2026-11-03T00:30:00+08:00")));
        assertEquals("2026-11-03", updated.at("/fulfillment/requestedReceiveDate").asText());
        assertEquals("2026-11-02T16:30:00Z", updated.at("/fulfillment/requestedReceiveAt").asText());
        assertEquals("2026-11-02T16:30:00Z", updated.at("/fulfillment/plannedHandoffAt").asText());
        assertEquals(0, staff.data("GET", "/api/orders/calendar/days?from=2026-11-02&to=2026-11-03", null).size());
        assertEquals(1, staff.data("GET", "/api/orders/calendar/days?from=2026-11-03&to=2026-11-04", null).at("/0/orderCount").asInt());
        var log = staff.data("GET", "/api/orders/" + order + "/activities?type=ORDER_INFORMATION_CHANGED", null).at("/items/0");
        assertEquals("2026-11-02T08:00:00Z", log.at("/details/before/requestedReceiveAt").asText());
        assertEquals("2026-11-02T16:30:00Z", log.at("/details/after/requestedReceiveAt").asText());
    }
    @Test void qrResetsPreserveStateAndAuditRealActorWithoutTokensAndRollbackOnAuditFailure() throws Exception {
        var admin = admin(); var front = employee(admin, "0002", "FRONT_DESK"); String old = entry(front);
        assertEquals(1, entryAuditCount()); entry(front); assertEquals(1, entryAuditCount());
        front.data("POST", "/api/customer-submissions/entry", Map.of("action", "DISABLE"));
        var reset = admin.data("POST", "/api/customer-submissions/entry?ownerId=" + front.id, Map.of("action", "RESET"));
        assertFalse(reset.path("enabled").asBoolean()); String token = reset.path("url").asText().split("/fill/")[1]; assertNotEquals(old, token);
        assertEquals(404, new Client().request("GET", "/api/public/order-entries/" + old, null).status);
        assertEquals(404, new Client().request("GET", "/api/public/order-entries/" + token, null).status);
        var log = jdbc.queryForMap("SELECT actor_id::text,actor_nickname,request_id,details::text FROM audit_operation WHERE action='order.entry_reset'");
        assertEquals(admin.id, log.get("actor_id")); assertNotNull(log.get("request_id"));
        var details = json.readTree((String) log.get("details")); assertEquals(front.id, details.path("ownerId").asText());
        assertEquals("false", details.path("before.enabled").asText()); assertEquals("false", details.path("after.enabled").asText());
        assertEquals("true", details.path("tokenRotated").asText()); assertFalse(log.get("details").toString().contains(old)); assertFalse(log.get("details").toString().contains(token));
        front.data("POST", "/api/customer-submissions/entry", Map.of("action", "ENABLE"));
        long audits = entryAuditCount(); front.data("POST", "/api/customer-submissions/entry", Map.of("action", "ENABLE")); assertEquals(audits, entryAuditCount());
        var enabledReset = front.data("POST", "/api/customer-submissions/entry", Map.of("action", "RESET")); assertTrue(enabledReset.path("enabled").asBoolean());
        String before = enabledReset.path("url").asText(); long beforeCount = entryAuditCount();
        doThrow(new DataAccessResourceFailureException("audit offline")).when(auditOperations).append(argThat(op -> op.action().equals("order.entry_reset")));
        assertEquals(503, front.request("POST", "/api/customer-submissions/entry", Map.of("action", "RESET")).status); reset(auditOperations);
        var after = front.data("GET", "/api/customer-submissions/entry", null); assertEquals(before, after.path("url").asText()); assertTrue(after.path("enabled").asBoolean());
        assertEquals(beforeCount, entryAuditCount());
    }
    @Test void anonymousGetDoesNotWaitForAnExclusiveOwnerLock() throws Exception {
        var staff = admin(); String token = entry(staff); var held = new CountDownLatch(1); var release = new CountDownLatch(1);
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var holder = pool.submit(() -> new TransactionTemplate(transactions).executeWithoutResult(tx -> {
                jdbc.queryForObject("SELECT id::text FROM identity_account WHERE id=?::uuid FOR UPDATE", String.class, staff.id); held.countDown(); await(release);
            }));
            try {
                assertTrue(held.await(5, TimeUnit.SECONDS));
                var read = pool.submit(() -> new Client().request("GET", "/api/public/order-entries/" + token, null));
                assertEquals(200, read.get(5, TimeUnit.SECONDS).status);
            } finally { release.countDown(); }
            holder.get(5, TimeUnit.SECONDS);
        }
    }
    @Test void twoDifferentSubmissionsHoldConcurrentSharedOwnerLocks() throws Exception {
        var staff = admin(); String token = entry(staff); var entered = new CountDownLatch(2); var release = new CountDownLatch(1);
        doAnswer(invocation -> { entered.countDown(); await(release); return invocation.callRealMethod(); }).when(store).submit(any(), any(), anyString(), any(), any(), any());
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var first = pool.submit(() -> new Client().request("POST", submitPath(token), content("13800000001", "2026-11-02T18:00:00+08:00"), UUID.randomUUID().toString()));
            var second = pool.submit(() -> new Client().request("POST", submitPath(token), content("13800000002", "2026-11-02T18:00:00+08:00"), UUID.randomUUID().toString()));
            try { assertTrue(entered.await(5, TimeUnit.SECONDS), "Both requests must hold the owner's shared lock before either commits"); }
            finally { release.countDown(); }
            assertEquals(201, first.get(10, TimeUnit.SECONDS).status); assertEquals(201, second.get(10, TimeUnit.SECONDS).status);
        }
        assertEquals(2, count("customer_order_submission"));
    }
    @Test void ownerSharedLockBlocksArchivalUntilTheSubmissionCommits() throws Exception {
        var admin = admin(); var front = employee(admin, "0002", "FRONT_DESK"); String token = entry(front);
        var entered = new CountDownLatch(1); var release = new CountDownLatch(1);
        doAnswer(invocation -> { entered.countDown(); await(release); return invocation.callRealMethod(); }).when(store).submit(any(), any(), anyString(), any(), any(), any());
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var post = pool.submit(() -> new Client().request("POST", submitPath(token), content("13800000001", "2026-11-02T18:00:00+08:00"), UUID.randomUUID().toString()));
            Future<Result> archive;
            try {
                assertTrue(entered.await(5, TimeUnit.SECONDS));
                try (var connection = dataSource.getConnection()) {
                    connection.setAutoCommit(false);
                    try (var statement = connection.prepareStatement("SELECT id FROM identity_account WHERE id=?::uuid FOR UPDATE NOWAIT")) {
                        statement.setString(1, front.id);
                        var blocked = assertThrows(java.sql.SQLException.class, statement::execute); assertEquals("55P03", blocked.getSQLState());
                    } finally { connection.rollback(); }
                    try (var statement = connection.prepareStatement("SELECT id FROM customer_order_entry WHERE token=? FOR UPDATE NOWAIT")) {
                        statement.setString(1, token);
                        var blocked = assertThrows(java.sql.SQLException.class, statement::execute); assertEquals("55P03", blocked.getSQLState());
                    } finally { connection.rollback(); }
                }
                archive = pool.submit(() -> admin.request("POST", "/api/admin/employees/" + front.id + "/archive", Map.of()));
            } finally { release.countDown(); }
            assertEquals(201, post.get(10, TimeUnit.SECONDS).status); assertEquals(200, archive.get(10, TimeUnit.SECONDS).status);
        }
        assertEquals(404, new Client().request("GET", "/api/public/order-entries/" + token, null).status);
        assertEquals(404, new Client().request("POST", submitPath(token), content("13800000002", "2026-11-02T18:00:00+08:00"), UUID.randomUUID().toString()).status);
    }
    @Test void sharedOwnerValidationRequiresTheCallersTransaction() throws Exception {
        var staff = admin();
        assertThrows(org.springframework.transaction.IllegalTransactionStateException.class, () -> identity.lockCustomerEntryOwner(UUID.fromString(staff.id)));
    }
    @Test void receiveTimeMigrationBackfillsOnlyMatchingAcceptedDatesAndLeavesLegacyTimesUnknown() throws Exception {
        String migrationSchema = "receive_migration_" + UUID.randomUUID().toString().replace("-", "");
        try (var connection = dataSource.getConnection()) {
            var single = new SingleConnectionDataSource(connection, true);
            Flyway.configure().dataSource(single).schemas(migrationSchema).defaultSchema(migrationSchema).locations("classpath:db/migration").target("12").load().migrate();
            connection.setSchema(migrationSchema); var old = new JdbcTemplate(single);
            UUID owner = UUID.randomUUID(), entry = UUID.randomUUID();
            old.update("INSERT INTO customer_order_entry(id,owner_id,owner_name,token,enabled) VALUES(?,?,?,'migration-token',true)", entry, owner, "合成客服");
            for (int i = 0; i < 3; i++) {
                UUID order = UUID.randomUUID();
                String date = i == 1 ? "2026-11-03" : "2026-11-02";
                old.update("INSERT INTO cake_order(id,order_no,status,customer_phone,fulfillment_type,requested_receive_date,planned_handoff_at,created_by,created_at,confirmed_at,updated_at)"
                        + " VALUES(?,?,'WAITING_PRODUCTION','13800000000','PICKUP',?::date,'2026-11-02T08:00:00Z',?,now(),now(),now())", order, "OLD-" + i, date, owner);
                if (i < 2) {
                    UUID submission = UUID.randomUUID(); var original = content("13800000000", "2026-11-02T18:00:00+08:00");
                    var accepted = new LinkedHashMap<>(original); accepted.put("requestedReceiveAt", "2026-11-02T19:00:00+08:00");
                    old.update("INSERT INTO customer_order_submission(id,entry_id,owner_id,owner_name,request_id,fingerprint,original,reviewed,original_phone,requested_date,status,order_id,created_at,updated_at)"
                            + " VALUES(?,?,?,'合成客服',?,'fingerprint',?::jsonb,?::jsonb,'13800000000','2026-11-02','CONFIRMED',?,now(),now())",
                            submission, entry, owner, UUID.randomUUID(), json.writeValueAsString(original), json.writeValueAsString(review(accepted, owner.toString(), 10000)), order);
                    old.update("UPDATE cake_order SET source='CUSTOMER_SUBMITTED',source_submission_id=? WHERE id=?", submission, order);
                }
            }
            var flyway = Flyway.configure().dataSource(single).schemas(migrationSchema).defaultSchema(migrationSchema).locations("classpath:db/migration")
                    .initSql("SET TIME ZONE 'UTC'");
            flyway.target("38").load().migrate();
            connection.setSchema(migrationSchema);
            Instant cutover = old.queryForObject("SELECT installed_on AT TIME ZONE 'UTC' FROM flyway_schema_history WHERE version='37'",
                    java.sql.Timestamp.class).toInstant();
            flyway.initSql(fingerprintCutover(cutover, "UTC")).target("40").load().migrate();
            connection.setSchema(migrationSchema);
            assertEquals(Instant.parse("2026-11-02T11:00:00Z"), old.queryForObject("SELECT requested_receive_at FROM cake_order WHERE order_no='OLD-0'", java.sql.Timestamp.class).toInstant());
            assertNull(old.queryForObject("SELECT requested_receive_at FROM cake_order WHERE order_no='OLD-1'", java.sql.Timestamp.class));
            assertNull(old.queryForObject("SELECT requested_receive_at FROM cake_order WHERE order_no='OLD-2'", java.sql.Timestamp.class));
            assertEquals("2026-11-03", old.queryForObject("SELECT requested_receive_date::text FROM cake_order WHERE order_no='OLD-1'", String.class));
        } finally { jdbc.execute("DROP SCHEMA IF EXISTS " + migrationSchema + " CASCADE"); }
    }
    private Set<String> duplicateIds(JsonNode detail) {
        var ids = new HashSet<String>(); detail.path("duplicates").forEach(record -> ids.add(record.path("id").asText())); return ids;
    }
    private JsonNode duplicate(JsonNode detail, String id) {
        for (var record : detail.path("duplicates")) if (id.equals(record.path("id").asText())) return record;
        throw new AssertionError("Missing duplicate " + id + ": " + detail);
    }
    private Result confirmWithToken(Client staff, String id, JsonNode detail) throws Exception {
        return staff.request("POST", "/api/customer-submissions/" + id + "/confirm", Map.of("attributionV2", true, "expectedVersion", detail.at("/submission/version").asLong(),
                "duplicateCheckToken", detail.path("duplicateCheckToken").asText()));
    }
    private String manualOrder(Client staff, String phone, String date) throws Exception {
        return staff.data("POST", "/api/orders", manualInput(phone, date)).path("orderId").asText();
    }
    private static Map<String, Object> manualInput(String phone, String date) {
        return Map.of("customer", Map.of("phone", phone),
                "fulfillment", Map.of("type", "PICKUP", "requestedReceiveDate", date, "plannedHandoffAt", date + "T16:00:00+08:00"),
                "items", List.of(Map.of("name", "手工蛋糕", "productType", "CAKE", "quantity", 2, "attributes", Map.of("size", "8"))),
                "totalAmountCents", 9900);
    }
    private long entryAuditCount() { return jdbc.queryForObject("SELECT count(*) FROM audit_operation WHERE action LIKE 'order.entry_%'", Long.class); }
    private static void await(CountDownLatch latch) {
        try { if (!latch.await(10, TimeUnit.SECONDS)) throw new IllegalStateException("Transaction barrier timed out"); }
        catch (InterruptedException failure) { Thread.currentThread().interrupt(); throw new IllegalStateException(failure); }
    }
    private long count(String table) { return jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class); }
    private String entry(Client staff) throws Exception { return staff.data("POST", "/api/customer-submissions/entry", Map.of("action", "CREATE")).path("url").asText().split("/fill/")[1]; }
    private static String submitPath(String token) { return "/api/public/order-entries/" + token + "/submissions"; }
    private JsonNode submit(String token, Object input, UUID key) throws Exception { var result = new Client().request("POST", submitPath(token), input, key.toString()); assertEquals(201, result.status, result.body.toString()); return result.body; }
    private static Map<String, Object> content(String phone, String at) {
        return Map.of("phone", phone, "memberPhone", "13800000088", "fulfillmentType", "DELIVERY", "address", "合成地址", "requestedReceiveAt", at,
                "items", List.of(Map.of("name", "生日蛋糕", "productType", "CAKE", "quantity", 1, "attributes", Map.of("size", "8", "filling", "芒果，奥利奥", "message", "生日快乐")),
                Map.of("name", "纸杯蛋糕", "productType", "CUPCAKE", "quantity", 6, "attributes", Map.of("filling", "香草"))));
    }
    @Test void confirmationDefaultsToActualConfirmerAndPreservesExplicitOverrideAndQrSource() throws Exception {
        var sender = admin();
        var confirmer = employee(sender, "F002", "FRONT_DESK");
        var beneficiary = employee(sender, "F003", "FRONT_DESK");
        String token = entry(sender);
        String defaultOrder = null;
        for (boolean manual : List.of(false, true)) {
            var input = content(manual ? "13800000001" : "13800000002", "2026-11-02T18:00:00+08:00");
            var id = submit(token, input, UUID.randomUUID()).at("/data/submissionId").asText();
            String path = "/api/customer-submissions/" + id;
            var values = new LinkedHashMap<>(review(input, beneficiary.id, 12300));
            if (!manual) {
                values.remove("attributionMode");
                sender.data("PATCH", path, Map.of("expectedVersion", 0, "review", values));
                var oldClient = confirmer.request("POST", path + "/confirm", Map.of("expectedVersion", 1));
                assertEquals(409, oldClient.status);
                assertEquals("ORDER_CREATE_CLIENT_UPDATE_REQUIRED", oldClient.body.path("code").asText());
                var missingMode = confirmer.request("POST", path + "/confirm", Map.of("expectedVersion", 1, "attributionV2", true));
                assertEquals(409, missingMode.status);
                assertEquals("SUBMISSION_ATTRIBUTION_REFRESH_REQUIRED", missingMode.body.path("code").asText());
                values.put("attributionMode", "CONFIRMER");
                values.remove("creditedEmployeeId");
            }
            var saved = sender.data("PATCH", path, Map.of("expectedVersion", manual ? 0 : 1, "review", values));
            long version = saved.at("/submission/version").asLong();
            var legacyValues = new LinkedHashMap<>(values);
            legacyValues.remove("attributionMode");
            var oldSave = sender.request("PATCH", path, Map.of("expectedVersion", version, "review", legacyValues));
            assertEquals(409, oldSave.status);
            assertEquals("ORDER_CREATE_CLIENT_UPDATE_REQUIRED", oldSave.body.path("code").asText());
            var confirm = Map.of("expectedVersion", version, "attributionV2", true);
            var result = confirmer.data("POST", path + "/confirm", confirm);
            String orderId = result.at("/submission/orderId").asText();
            if (!manual) defaultOrder = orderId;
            String orderPath = "/api/orders/" + orderId;
            var order = sender.data("GET", orderPath, null);
            String credited = manual ? beneficiary.id : confirmer.id;
            assertEquals(confirmer.id, order.path("createdBy").asText());
            assertEquals(credited, order.at("/creditedEmployee/accountId").asText());
            var created = sender.data("GET", orderPath + "/activities?type=CREATED", null).at("/items/0");
            assertEquals(confirmer.id, created.path("actorId").asText());
            assertEquals(sender.id, created.at("/details/entryOwnerId").asText());
            assertEquals("店长", created.at("/details/entryOwnerName").asText());
            assertEquals(credited, created.at("/details/creditedEmployeeId").asText());
            assertEquals(orderId, sender.data("POST", path + "/confirm", confirm).at("/submission/orderId").asText());
            assertEquals(credited, sender.data("GET", orderPath, null).at("/creditedEmployee/accountId").asText());
        }
        var report = sender.data("GET", "/api/admin/orders?from=2026-11-02&to=2026-11-03", null);
        assertEquals(Set.of(confirmer.id, beneficiary.id), report.path("employees").valueStream()
                .map(row -> row.path("employeeId").asText()).collect(java.util.stream.Collectors.toSet()));
        String path = "/api/orders/" + Objects.requireNonNull(defaultOrder);
        sender.data("PATCH", path + "/information", Map.of("expectedVersion", 0, "changes", Map.of("creditedEmployeeId", beneficiary.id)));
        var updated = sender.data("GET", path, null);
        assertEquals(confirmer.id, updated.path("createdBy").asText());
        assertEquals(beneficiary.id, updated.at("/creditedEmployee/accountId").asText());
        assertEquals(confirmer.id, sender.data("GET", path + "/activities?type=CREATED", null)
                .at("/items/0/details/creditedEmployeeId").asText());
        var export = sender.image("/api/admin/orders/export?from=2026-11-02&to=2026-11-03");
        assertEquals(200, export.statusCode());
        try (var workbook = new org.apache.poi.xssf.usermodel.XSSFWorkbook(new java.io.ByteArrayInputStream(export.body()))) {
            var performance = workbook.getSheet("员工业绩");
            assertEquals(2, performance.getPhysicalNumberOfRows());
            assertEquals(2, performance.getRow(1).getCell(2).getNumericCellValue());
            assertEquals(beneficiary.id, performance.getRow(1).getCell(9).getStringCellValue());
            var orders = workbook.getSheet("订单明细");
            for (int row = 1; row <= 2; row++) {
                assertEquals(confirmer.id, orders.getRow(row).getCell(8).getStringCellValue());
                assertEquals("F003", orders.getRow(row).getCell(6).getStringCellValue());
            }
        }
    }

    private static Map<String, Object> review(Object content, String creditedId, long amount) {
        return Map.of("content", content, "totalAmountCents", amount, "attributionMode", "MANUAL", "creditedEmployeeId", creditedId, "plannedHandoffAt", "2026-11-02T16:00:00+08:00");
    }
    private Client admin() throws Exception {
        identity.initializeAdministrator("0001", "店长", INITIAL); var client = new Client(); client.login("0001", INITIAL);
        client.data("POST", "/api/me/password", Map.of("currentPassword", INITIAL, "newPassword", PASSWORD)); client.login("0001", PASSWORD);
        client.id = client.data("GET", "/api/me", null).path("accountId").asText(); return client;
    }
    private Client employee(Client admin, String number, String role) throws Exception {
        var provisioned = admin.data("POST", "/api/admin/employees", Map.of("employeeNumber", number, "nickname", role, "jobRoles", List.of(role), "systemRole", "STAFF"));
        String temporary = provisioned.path("temporaryPassword").asText(); var client = new Client(); client.login(number, temporary);
        client.data("POST", "/api/me/password", Map.of("currentPassword", temporary, "newPassword", PASSWORD)); client.login(number, PASSWORD);
        client.id = provisioned.at("/account/accountId").asText(); return client;
    }
    record Result(int status, JsonNode body) { }
    final class Client {
        final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        final HttpClient http = HttpClient.newBuilder().cookieHandler(cookies).build(); String token; String id;
        private HttpRequest.Builder binaryRequest(String path) {
            var request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path)).timeout(java.time.Duration.ofSeconds(20));
            if (token != null) request.header("Authorization", "Bearer " + token);
            return request;
        }
        HttpResponse<byte[]> image(String path) throws Exception {
            return http.send(binaryRequest(path).GET().build(), HttpResponse.BodyHandlers.ofByteArray());
        }
        HttpResponse<byte[]> upload(String path, byte[] photo) throws Exception {
            String boundary = "customer-photo-test";
            var head = ("--" + boundary + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"style.png\"\r\n"
                    + "Content-Type: image/png\r\n\r\n").getBytes(java.nio.charset.StandardCharsets.UTF_8);
            var tail = ("\r\n--" + boundary + "--\r\n").getBytes(java.nio.charset.StandardCharsets.UTF_8);
            var request = binaryRequest(path).header("Content-Type", "multipart/form-data; boundary=" + boundary)
                    .POST(HttpRequest.BodyPublishers.ofByteArrays(List.of(head, photo, tail))).build();
            return http.send(request, HttpResponse.BodyHandlers.ofByteArray());
        }
        void login(String number, String password) throws Exception { token = data("POST", "/api/auth/login", Map.of("employeeNumber", number, "password", password)).path("accessToken").asText(); }
        JsonNode data(String method, String path, Object body) throws Exception { var result = request(method, path, body); assertTrue(result.status >= 200 && result.status < 300, result.body.toString()); return result.body.path("data"); }
        Result request(String method, String path, Object body) throws Exception { return request(method, path, body, null); }
        Result request(String method, String path, Object body, String key) throws Exception {
            return request(method, path, body, key, null);
        }
        Result request(String method, String path, Object body, String key, String duplicateToken) throws Exception {
            boolean auth = path.startsWith("/api/auth/"); if (auth && !method.equals("GET")) request("GET", "/api/auth/csrf", null);
            var builder = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path)).timeout(java.time.Duration.ofSeconds(20)).header("Content-Type", "application/json");
            if (method.equals("POST") && path.equals("/api/orders")) builder.header("X-Wuhou-Order-Submission", "3");
            if (duplicateToken != null) builder.header("X-Wuhou-Duplicate-Check", duplicateToken);
            if (token != null && !auth) builder.header("Authorization", "Bearer " + token); if (key != null) builder.header("Idempotency-Key", key);
            if (auth && !method.equals("GET")) cookies.getCookieStore().getCookies().stream().filter(c -> c.getName().equals("XSRF-TOKEN")).findFirst().ifPresent(c -> builder.header("X-XSRF-TOKEN", c.getValue()));
            builder.method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)));
            var response = http.send(builder.build(), HttpResponse.BodyHandlers.ofString()); return new Result(response.statusCode(), json.readTree(response.body()));
        }
    }
}

package org.xaspire.WuhouCake.bootstrap;

import com.fasterxml.jackson.databind.*;
import java.net.*;
import java.net.http.*;
import java.time.Clock;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.*;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.IllegalTransactionStateException;
import org.springframework.transaction.support.TransactionTemplate;
import org.xaspire.WuhouCake.audit.api.facade.AuditFacade;
import org.xaspire.WuhouCake.bootstrap.integration.JwtTestKeys;
import org.xaspire.WuhouCake.identity.application.service.IdentityService;
import org.xaspire.WuhouCake.identity.domain.model.aggregate.EmployeeAccount;
import org.xaspire.WuhouCake.identity.domain.model.valobj.AccountValues.JobRole;
import org.xaspire.WuhouCake.identity.domain.model.valobj.AccountValues.SystemRole;
import org.xaspire.WuhouCake.identity.domain.port.IdentityPorts.Sessions;
import org.xaspire.WuhouCake.identity.domain.port.IdentityPorts.Attempts;
import org.xaspire.WuhouCake.identity.domain.model.valobj.IdentityFailure;
import org.xaspire.WuhouCake.identity.domain.repository.Accounts;
import org.xaspire.WuhouCake.identity.infrastructure.persistence.mapper.AccountMapper;
import org.xaspire.WuhouCake.identity.infrastructure.persistence.repository.PostgresAccounts;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.AdditionalAnswers.delegatesTo;
import static org.mockito.Mockito.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("integration")
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class IdentityIT {
    private static final String SCHEMA = "identity_it_" + UUID.randomUUID().toString().replace("-", "");
    private static final String NAMESPACE = "wuhoucake:identity-it:" + UUID.randomUUID();
    private static final String INITIAL = "Initial password for test!";
    private static final String PASSWORD = "Permanent password for test!";
    private static final java.nio.file.Path SERVER_STATUS = serverStatusDirectory().resolve("status.json");
    private static java.nio.file.Path serverStatusDirectory() {
        try { return java.nio.file.Files.createTempDirectory("wuhou-server-status-it-"); }
        catch (java.io.IOException failure) { throw new java.io.UncheckedIOException(failure); }
    }
    @DynamicPropertySource static void properties(DynamicPropertyRegistry registry) {
        JwtTestKeys.properties(registry);
        registry.add("spring.flyway.default-schema", () -> SCHEMA);
        registry.add("spring.flyway.schemas", () -> SCHEMA);
        registry.add("spring.datasource.hikari.schema", () -> SCHEMA);
        registry.add("wuhoucake.identity.redis-namespace", () -> NAMESPACE);
        registry.add("wuhou.server-status-file", SERVER_STATUS::toString);
        registry.add("wuhoucake.authorization.job-permissions.PASTRY_CHEF", () -> "ORDER_READ,ORDER_PRODUCTION_UPDATE,ORDER_NOTE_CREATE");
    }
    @LocalServerPort int port;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired DataSource dataSource;
    @Autowired StringRedisTemplate redis;
    @Autowired IdentityService identity;
    @Autowired AuditFacade audit;
    @Autowired TransactionTemplate transactions;
    @Autowired Attempts attempts;
    @Autowired AccountMapper accountMapper;
    @MockitoSpyBean Accounts accounts;
    @MockitoSpyBean Sessions sessions;
    @MockitoSpyBean Clock clock;
    @BeforeEach void clean() {
        reset(accounts, sessions, clock);
        jdbc.execute("TRUNCATE audit_operation, identity_account_role, identity_account CASCADE");
        var keys = redis.keys(NAMESPACE + ":*"); if (keys != null && !keys.isEmpty()) redis.delete(keys);
    }
    @AfterAll void removeTestData() throws java.io.IOException {
        reset(accounts, sessions, clock);
        var keys = redis.keys(NAMESPACE + ":*"); if (keys != null && !keys.isEmpty()) redis.delete(keys);
        jdbc.execute("DROP SCHEMA " + SCHEMA + " CASCADE");
        java.nio.file.Files.deleteIfExists(SERVER_STATUS);
        java.nio.file.Files.deleteIfExists(SERVER_STATUS.getParent());
    }
    @ParameterizedTest(name = "lookup by employee number = {0}")
    @ValueSource(booleans = {false, true})
    void accountLookupKeepsItsSnapshotAcrossAConcurrentRoleChange(boolean byNumber) {
        var before = insertSnapshotAccount();
        var after = promoteSnapshotAccount(before);
        var mapper = mock(AccountMapper.class, delegatesTo(accountMapper));
        if (byNumber) {
            doAnswer(call -> {
                var snapshot = accountMapper.byNumber(before.employeeNumber());
                transactions.executeWithoutResult(tx -> accounts.update(after));
                return snapshot;
            }).when(mapper).byNumber(before.employeeNumber());
        } else {
            doAnswer(call -> {
                var snapshot = accountMapper.find(before.id().toString());
                transactions.executeWithoutResult(tx -> accounts.update(after));
                return snapshot;
            }).when(mapper).find(before.id().toString());
        }

        var reader = new PostgresAccounts(mapper);
        assertEquals(before, (byNumber ? reader.findByNumber(before.employeeNumber()) : reader.find(before.id())).orElseThrow());
        assertEquals(after, accounts.find(before.id()).orElseThrow());
        assertEquals(after, accounts.findByNumber(before.employeeNumber()).orElseThrow());
    }

    @ParameterizedTest(name = "shared lock = {0}")
    @ValueSource(booleans = {false, true})
    void accountLockReadsAccountAndRolesAfterWaitingForAWriter(boolean shared) throws Exception {
        var before = insertSnapshotAccount();
        var after = promoteSnapshotAccount(before);
        var readerPid = new CompletableFuture<Integer>();
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var waiting = transactions.execute(writer -> {
                accounts.update(after);
                int writerPid = jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class);
                var reader = executor.submit(() -> transactions.execute(tx -> {
                    jdbc.execute("SET LOCAL lock_timeout = '10s'");
                    assertEquals(before, accounts.find(before.id()).orElseThrow());
                    readerPid.complete(jdbc.queryForObject("SELECT pg_backend_pid()", Integer.class));
                    return (shared ? accounts.lockShared(before.id()) : accounts.lock(before.id())).orElseThrow();
                }));
                assertDoesNotThrow(() -> awaitAccountLock(readerPid.get(5, TimeUnit.SECONDS), writerPid));
                return reader;
            });
            assertEquals(after, waiting.get(5, TimeUnit.SECONDS));
        }
    }

    private EmployeeAccount insertSnapshotAccount() {
        var account = EmployeeAccount.create(UUID.randomUUID(), "SNAPSHOT", "员工",
                Set.of(JobRole.FRONT_DESK, JobRole.PASTRY_CHEF), SystemRole.STAFF, "synthetic-hash", Instant.parse("2026-01-01T00:00:00Z"));
        transactions.executeWithoutResult(tx -> accounts.insert(account));
        return account;
    }

    private static EmployeeAccount promoteSnapshotAccount(EmployeeAccount account) {
        return account.reviseProfile("店长", Set.of(JobRole.STORE_MANAGER, JobRole.FRONT_DESK), account.updatedAt().plusSeconds(1));
    }

    private void awaitAccountLock(int readerPid, int writerPid) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        do {
            if (Boolean.TRUE.equals(jdbc.queryForObject("SELECT ? = ANY(pg_blocking_pids(?))", Boolean.class, writerPid, readerPid))) return;
            Thread.sleep(25);
        } while (System.nanoTime() < deadline);
        fail("The account reader did not wait for the writer's PostgreSQL row lock");
    }

    @Test void employeePageKeepsItsTotalWhenAnEmployeeIsArchivedDuringTheRead() throws Exception {
        Browser admin = administrator();
        String id = provision(admin, "0002", "STAFF").at("/data/account/accountId").asText();
        String path = "/api/admin/employees?employeeNumber=0002&status=ACTIVE&page=1&size=1";
        doAnswer(read -> {
            assertEquals(200, admin.request("POST", "/api/admin/employees/" + id + "/archive", null).status);
            return read.callRealMethod();
        }).doCallRealMethod().when(accounts).count(any());

        var before = admin.request("GET", path, null);
        assertEquals(200, before.status);
        assertEquals(id, before.body.at("/data/items/0/accountId").asText());
        assertEquals(1, before.body.at("/data/total").asInt());

        var after = admin.request("GET", path, null);
        assertEquals(200, after.status);
        assertEquals(0, after.body.at("/data/items").size());
        assertEquals(0, after.body.at("/data/total").asInt());
    }

    @Test void accountLifecycleAndAuthorizationAreEnforced() throws Exception {
        Browser admin = administrator();
        var created = provision(admin, "0002", "STAFF");
        String id = created.at("/data/account/accountId").asText();
        String temporary = created.at("/data/temporaryPassword").asText();
        assertEquals(20, temporary.length()); assertEquals("0002", created.at("/data/account/employeeNumber").asText());
        Browser staff = new Browser(); staff.login("0002", temporary);
        assertEquals(200, staff.request("GET", "/api/me", null).status);
        assertEquals(403, staff.request("GET", "/api/admin/employees", null).status);
        assertEquals(403, staff.request("PATCH", "/api/me/nickname", Map.of("nickname", "前台")).status);
        String originalToken = staff.token;
        staff.changePassword(temporary, PASSWORD);
        assertEquals(401, staff.request("GET", "/api/me", null).status);
        staff.login("0002", PASSWORD);
        assertEquals(403, staff.request("GET", "/api/admin/employees", null).status);
        var renamed = staff.request("PATCH", "/api/me/nickname", Map.of("nickname", "  师父🍰  "));
        assertEquals(200, renamed.status); assertEquals("师父🍰", renamed.body.at("/data/nickname").asText());
        assertEquals(400, staff.request("PATCH", "/api/me/nickname", Map.of("nickname", "伪装", "systemRole", "SUPER_ADMIN")).status);
        var resetResponse = admin.request("POST", "/api/admin/employees/" + id + "/reset-password", null);
        assertEquals(200, resetResponse.status);
        assertEquals(401, staff.request("GET", "/api/me", null).status);
        Browser other = new Browser(); other.login("0002", resetResponse.body.at("/data/temporaryPassword").asText());
        assertEquals(200, admin.request("POST", "/api/admin/employees/" + id + "/archive", null).status);
        assertEquals(401, other.request("GET", "/api/me", null).status);
        assertEquals(401, other.request("POST", "/api/auth/refresh", null).status);
        assertEquals(200, admin.request("POST", "/api/admin/employees/" + id + "/archive", null).status);
        assertEquals(409, admin.request("POST", "/api/admin/employees", create("0002", "STAFF")).status);
        assertEquals("ARCHIVED", jdbc.queryForObject("SELECT status FROM identity_account WHERE employee_number='0002'", String.class));
        assertTrue(redis.keys(NAMESPACE + ":session:*").size() >= 2);
        staff.token = originalToken; assertEquals(401, staff.request("GET", "/api/me", null).status);
        assertEquals(200, admin.request("GET", "/api/admin/audit-logs?size=100", null).status);
        assertTrue(jdbc.queryForObject("SELECT count(*) FROM audit_operation WHERE action='identity.account_archived'", Long.class) == 1);
        assertTrue(jdbc.queryForObject("SELECT password_hash FROM identity_account WHERE employee_number='0002'", String.class).startsWith("{argon2id}"));
        var logs = admin.request("GET", "/api/admin/audit-logs?size=100", null).body.toString();
        assertFalse(logs.contains(temporary)); assertFalse(logs.contains(staff.token)); assertFalse(logs.contains("passwordHash"));
    }
    @Test void removingStoreManagerWithOnlyLegacyJobsRevokesCredentialsAndAdministration() throws Exception {
        var admin = administrator();
        var created = provision(admin, "LEGACY02", "STAFF");
        String id = created.at("/data/account/accountId").asText();
        String temporary = created.at("/data/temporaryPassword").asText();
        var employee = new Browser();
        employee.login("LEGACY02", temporary);
        employee.changePassword(temporary, PASSWORD);
        employee.login("LEGACY02", PASSWORD);
        long initialVersion = employee.request("GET", "/api/me", null).body.at("/data/version").asLong();
        String path = "/api/admin/employees/" + id;
        var promotion = admin.request("PATCH", path, Map.of("expectedVersion", initialVersion, "nickname", "兼任店长",
                "jobRoles", List.of("STORE_MANAGER", "FRONT_DESK")));
        assertEquals(200, promotion.status, promotion.body.toString());
        employee.login("LEGACY02", PASSWORD);
        assertEquals(200, employee.request("GET", "/api/admin/employees", null).status);
        var profile = employee.request("GET", "/api/me", null).body.path("data");
        var demotion = admin.request("PATCH", path, Map.of("expectedVersion", profile.path("version").asLong(), "nickname", "前台",
                "jobRoles", List.of("FRONT_DESK")));
        assertEquals(200, demotion.status, demotion.body.toString());
        assertEquals("STAFF", demotion.body.at("/data/systemRole").asText());
        long credentials = profile.path("credentialVersion").asLong();
        assertEquals(credentials + 1, demotion.body.at("/data/credentialVersion").asLong());
        assertEquals(401, employee.request("GET", "/api/me", null).status);
        assertEquals(401, employee.request("POST", "/api/auth/refresh", null).status);
        employee.login("LEGACY02", PASSWORD);
        assertEquals(200, employee.request("GET", "/api/me", null).status);
        assertEquals(403, employee.request("GET", "/api/admin/employees", null).status);
        assertEquals(403, employee.request("GET", "/api/admin/audit-logs", null).status);
        var auditDetails = jdbc.queryForObject(
                "SELECT details::text FROM audit_operation WHERE action='identity.profile_changed' AND target_id=? AND details->>'after.systemRole'='STAFF'",
                String.class, id);
        var change = json.readTree(auditDetails);
        assertEquals("SUPER_ADMIN", change.path("before.systemRole").asText());
        assertEquals("STAFF", change.path("after.systemRole").asText());
        assertEquals(credentials, change.path("before.credentialVersion").asLong());
        assertEquals(credentials + 1, change.path("after.credentialVersion").asLong());
    }

    @Test void administratorCanSetEightCharacterEmployeePasswordWithRevocationAndSafeAudit() throws Exception {
        var admin = administrator(); var created = provision(admin, "0002", "STAFF");
        String id = created.at("/data/account/accountId").asText();
        String temporary = created.at("/data/temporaryPassword").asText();
        var staff = new Browser(); staff.login("0002", temporary); staff.changePassword(temporary, PASSWORD); staff.login("0002", PASSWORD);
        String path = "/api/admin/employees/" + id + "/password";
        assertEquals(403, staff.request("PATCH", path, Map.of("expectedVersion", 1, "newPassword", "Staff008")).status);
        assertEquals(409, admin.request("PATCH", path, Map.of("expectedVersion", 0, "newPassword", "Staff008")).status);
        assertEquals(400, admin.request("PATCH", path, Map.of("expectedVersion", 1, "newPassword", "short77")).status);
        var result = admin.request("PATCH", path, Map.of("expectedVersion", 1, "newPassword", "Staff008"));
        assertEquals(200, result.status); assertTrue(result.body.at("/data/passwordChangeRequired").asBoolean());
        assertEquals(2, result.body.at("/data/credentialVersion").asInt());
        assertEquals(401, staff.request("GET", "/api/me", null).status);
        assertEquals(401, staff.request("POST", "/api/auth/refresh", null).status);
        staff.login("0002", "Staff008");
        assertEquals(403, staff.request("GET", "/api/orders/workbench?date=2026-10-17", null).status);
        staff.changePassword("Staff008", "Staff009"); staff.login("0002", "Staff009");
        assertEquals(200, staff.request("GET", "/api/orders/workbench?date=2026-10-17", null).status);
        assertEquals(200, staff.request("GET", "/api/admin/orders?from=2026-10-01&to=2026-11-01", null).status);
        assertEquals(403, staff.request("GET", "/api/admin/employees", null).status);
        assertEquals(403, staff.request("GET", "/api/admin/audit-logs", null).status);
        var logs = admin.request("GET", "/api/admin/audit-logs?action=identity.password_set", null).body.toString();
        assertFalse(logs.contains("Staff008")); assertFalse(logs.contains("Staff009")); assertFalse(logs.contains("passwordHash"));
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM audit_operation WHERE action='identity.password_set'", Integer.class));
    }
    @Test void auditFiltersByActorActionResultAndTimeWithStablePagination() throws Exception {
        var admin = administrator();
        var actor = UUID.fromString(admin.request("GET", "/api/me", null).body.at("/data/accountId").asText());
        var other = UUID.randomUUID();
        var from = Instant.parse("2026-01-01T00:00:00Z");
        var to = from.plusSeconds(60);
        String action = "test.employee_changed";
        var details = Map.of("nicknameBefore", "小张", "nicknameAfter", "张\"师傅");

        audit.append(new AuditFacade.Command(from, action, "SUCCESS", actor, "0001", "店长", "at-start", "request-start"));
        for (var target : List.of("tie-a", "tie-b")) {
            audit.append(new AuditFacade.Command(from.plusSeconds(1), action, "SUCCESS", actor, "0001", "店长", target, "request-" + target, details));
        }
        audit.append(new AuditFacade.Command(from.minusSeconds(1), action, "SUCCESS", actor, "0001", "店长", "too-early", null));
        audit.append(new AuditFacade.Command(to, action, "SUCCESS", actor, "0001", "店长", "at-end", null));
        audit.append(new AuditFacade.Command(from, action, "FAILURE", actor, "0001", "店长", "wrong-result", null));
        audit.append(new AuditFacade.Command(from, "test.other_action", "SUCCESS", actor, "0001", "店长", "wrong-action", null));
        audit.append(new AuditFacade.Command(from, action, "SUCCESS", other, "0002", "员工", "wrong-actor", null));

        String path = "/api/admin/audit-logs?actorId=" + actor + "&action=" + action + "&result=SUCCESS&from=" + from + "&to=" + to;
        var full = admin.request("GET", path, null);
        assertEquals(200, full.status, full.body.toString());
        assertEquals(3, full.body.at("/data/total").asInt());
        var items = full.body.at("/data/items");
        assertEquals(3, items.size());
        assertEquals(Set.of("tie-a", "tie-b"), Set.of(items.get(0).path("targetId").asText(), items.get(1).path("targetId").asText()));
        assertEquals("at-start", items.get(2).path("targetId").asText());
        for (int page = 1; page <= 3; page++) {
            var result = admin.request("GET", path + "&size=1&page=" + page, null);
            assertEquals(200, result.status, result.body.toString());
            assertEquals(3, result.body.at("/data/total").asInt());
            assertEquals(page, result.body.at("/data/page").asInt());
            assertEquals(1, result.body.at("/data/items").size());
            assertEquals(items.get(page - 1), result.body.at("/data/items/0"));
        }
        assertEquals(json.valueToTree(details), items.get(0).path("details"));
        assertEquals("request-" + items.get(0).path("targetId").asText(), items.get(0).path("requestId").asText());
        assertEquals(400, admin.request("GET", path + "&size=101", null).status);
        assertEquals(400, admin.request("GET", "/api/admin/audit-logs?from=" + to + "&to=" + from, null).status);
        assertEquals(401, new Browser().request("GET", path, null).status);
    }
    @Test void auditChangesRollBackWithBusinessTransactionsWhileIndependentEventsRemain() throws Exception {
        var admin = administrator();
        var at = Instant.parse("2026-01-01T00:00:00Z");
        var change = new AuditFacade.Command(at, "test.transaction", "SUCCESS", null, null, null, "change", null);
        var event = new AuditFacade.Command(at, "test.transaction", "FAILURE", null, null, null, "independent", null);
        assertThrows(IllegalTransactionStateException.class, () -> audit.appendChange(change));
        transactions.executeWithoutResult(transaction -> {
            audit.appendChange(change);
            audit.append(event);
            transaction.setRollbackOnly();
        });

        String path = "/api/admin/audit-logs?action=test.transaction";
        var afterRollback = admin.request("GET", path, null);
        assertEquals(200, afterRollback.status, afterRollback.body.toString());
        assertEquals(1, afterRollback.body.at("/data/total").asInt());
        assertEquals("independent", afterRollback.body.at("/data/items/0/targetId").asText());

        transactions.executeWithoutResult(transaction -> audit.appendChange(change));
        var afterCommit = admin.request("GET", path + "&result=SUCCESS", null);
        assertEquals(200, afterCommit.status, afterCommit.body.toString());
        assertEquals(1, afterCommit.body.at("/data/total").asInt());
        assertEquals("change", afterCommit.body.at("/data/items/0/targetId").asText());
    }
    @Test void sixRoleMigrationPreservesExistingAssignmentsAndAcceptsNewRoles() {
        String schema = "roles_upgrade_" + UUID.randomUUID().toString().replace("-", "");
        UUID account = UUID.randomUUID();
        try {
            var flyway = Flyway.configure().dataSource(dataSource).schemas(schema).defaultSchema(schema)
                    .locations("classpath:db/migration");
            flyway.target("18").load().migrate();
            jdbc.update("INSERT INTO " + schema + ".identity_account"
                    + " (id, employee_number, nickname, system_role, status, password_hash, password_change_required, created_at, updated_at)"
                    + " VALUES (?, '0002', '员工', 'STAFF', 'ACTIVE', 'unused-test-hash', false, now(), now())", account);
            String insertRole = "INSERT INTO " + schema + ".identity_account_role (account_id, role) VALUES (?, ?)";
            jdbc.update(insertRole, account, "FRONT_DESK");
            jdbc.update(insertRole, account, "PASTRY_CHEF");

            flyway.target("19").load().migrate();
            String roles = "SELECT role FROM " + schema + ".identity_account_role WHERE account_id=? ORDER BY role";
            assertEquals(List.of("FRONT_DESK", "PASTRY_CHEF"), jdbc.queryForList(roles, String.class, account));
            jdbc.update(insertRole, account, "FRONT_DESK_SUPERVISOR");
            assertEquals(List.of("FRONT_DESK", "FRONT_DESK_SUPERVISOR", "PASTRY_CHEF"), jdbc.queryForList(roles, String.class, account));
            assertEquals("ACTIVE", jdbc.queryForObject("SELECT status FROM " + schema + ".identity_account WHERE id=?", String.class, account));
        } finally {
            jdbc.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
        }
    }
    @Test void concurrentAdministratorPasswordChangesRejectTheStaleVersion() throws Exception {
        var admin = administrator(); var created = provision(admin, "0002", "STAFF");
        String path = "/api/admin/employees/" + created.at("/data/account/accountId").asText() + "/password";
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var first = executor.submit(() -> admin.request("PATCH", path, Map.of("expectedVersion", 0, "newPassword", "Staff008")).status);
            var second = executor.submit(() -> admin.request("PATCH", path, Map.of("expectedVersion", 0, "newPassword", "Staff009")).status);
            assertEquals(Set.of(200, 409), Set.of(first.get(), second.get()));
        }
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM audit_operation WHERE action='identity.password_set'", Integer.class));
    }
    @Test void incorrectCurrentPasswordKeepsTheFirstLoginSessionAndCanBeCorrected() throws Exception {
        identity.initializeAdministrator("0001", "店长", INITIAL);
        var browser = new Browser(); browser.login("0001", INITIAL);
        var rejected = browser.request("POST", "/api/me/password", Map.of("currentPassword", "Mistyped initial password!", "newPassword", PASSWORD));
        assertEquals(400, rejected.status); assertEquals("CURRENT_PASSWORD_INCORRECT", rejected.body.path("code").asText());
        var stillLoggedIn = browser.request("GET", "/api/me", null);
        assertEquals(200, stillLoggedIn.status); assertTrue(stillLoggedIn.body.at("/data/passwordChangeRequired").asBoolean());
        assertEquals(0L, jdbc.queryForObject("SELECT credential_version FROM identity_account WHERE employee_number='0001'", Long.class));
        assertEquals(0L, jdbc.queryForObject("SELECT count(*) FROM audit_operation WHERE action='identity.password_changed'", Long.class));
        browser.changePassword(INITIAL, PASSWORD);
        assertEquals(401, browser.request("GET", "/api/me", null).status);
        browser.login("0001", PASSWORD);
        assertFalse(browser.request("GET", "/api/me", null).body.at("/data/passwordChangeRequired").asBoolean());
        assertEquals(1L, jdbc.queryForObject("SELECT count(*) FROM audit_operation WHERE action='identity.password_changed'", Long.class));
    }
    @Test void csrfCookiesLogoutAndMultiDeviceSessionsWork() throws Exception {
        Browser admin = administrator();
        Browser second = new Browser(); second.login("0001", PASSWORD);
        Browser anonymous = new Browser();
        assertEquals(403, anonymous.raw("POST", "/api/auth/login", Map.of("employeeNumber", "0001", "password", PASSWORD), false).status);
        admin.token = null; assertEquals(401, admin.request("GET", "/api/me", null).status);
        assertEquals(200, admin.request("POST", "/api/auth/refresh", null).status);
        var refresh = admin.request("POST", "/api/auth/refresh", null); admin.token = refresh.body.at("/data/accessToken").asText();
        String refreshCookie = admin.cookie("wuhoucake_refresh");
        assertFalse(refresh.body.toString().contains(refreshCookie));
        assertTrue(refresh.headers.firstValue("Cache-Control").orElse("").contains("no-store"));
        assertEquals(200, admin.request("POST", "/api/auth/logout", null).status);
        assertEquals(401, admin.request("GET", "/api/me", null).status);
        assertEquals(200, admin.request("POST", "/api/auth/logout", null).status);
        assertEquals(200, second.request("GET", "/api/me", null).status);
        var login = second.request("POST", "/api/auth/login", Map.of("employeeNumber", "0001", "password", PASSWORD));
        String cookie = login.headers.allValues("Set-Cookie").stream().filter(value -> value.startsWith("wuhoucake_refresh=")).findFirst().orElseThrow();
        assertTrue(cookie.contains("HttpOnly")); assertTrue(cookie.contains("SameSite=Lax"));
        long lifetime = HttpCookie.parse(cookie).getFirst().getMaxAge();
        assertTrue(lifetime > 604790 && lifetime <= 604800);
        assertFalse(login.body.toString().contains("refreshCredential"));
    }
    @Test void staleTabPasswordChangeKeepsTheReplacementEmployeesRefreshCookie() throws Exception {
        var browser = administrator();
        var originalToken = browser.token;
        var created = provision(browser, "0002", "STAFF");
        browser.login("0002", created.at("/data/temporaryPassword").asText());
        var current = browser.cookie("wuhoucake_refresh");
        browser.token = originalToken;
        browser.changePassword(PASSWORD, "New password for test!");
        assertEquals(401, browser.request("GET", "/api/me", null).status);
        assertEquals(current, browser.cookie("wuhoucake_refresh"));
        var refreshed = browser.request("POST", "/api/auth/refresh", null);
        assertEquals(200, refreshed.status);
        browser.token = refreshed.body.at("/data/accessToken").asText();
        assertEquals("0002", browser.request("GET", "/api/me", null).body.at("/data/employeeNumber").asText());
    }
    @Test void staleTabLogoutCannotRevokeOrClearTheReplacementSession() throws Exception {
        Browser browser = administrator();
        String oldId = browser.cookie("wuhoucake_refresh").substring(0, 36);
        browser.login("0001", PASSWORD);
        String current = browser.cookie("wuhoucake_refresh");
        assertFalse(current.startsWith(oldId + "."));

        browser.logoutSession = oldId;
        var stale = browser.request("POST", "/api/auth/logout", null);
        assertEquals(409, stale.status);
        assertEquals("SESSION_CHANGED", stale.body.path("code").asText());
        assertTrue(stale.headers.allValues("Set-Cookie").isEmpty());
        assertEquals(current, browser.cookie("wuhoucake_refresh"));
        assertEquals(200, browser.request("POST", "/api/auth/refresh", null).status);
        assertEquals(200, browser.request("GET", "/api/me", null).status);

        browser.logoutSession = current.substring(0, 36);
        assertEquals(200, browser.request("POST", "/api/auth/logout", null).status);
        assertEquals(401, browser.request("GET", "/api/me", null).status);
        assertEquals(401, browser.request("POST", "/api/auth/refresh", null).status);
    }
    @Test void refreshIsConcurrentAndDoesNotExtendAbsoluteExpiry() throws Exception {
        Browser admin = administrator();
        String credential = admin.cookie("wuhoucake_refresh");
        long ttl = redis.getExpire(NAMESPACE + ":session:" + credential.substring(0, 36));
        admin.csrf();
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var first = executor.submit(() -> admin.raw("POST", "/api/auth/refresh", null, true));
            var second = executor.submit(() -> admin.raw("POST", "/api/auth/refresh", null, true));
            assertEquals(200, first.get().status); assertEquals(200, second.get().status);
        }
        assertEquals(credential, admin.cookie("wuhoucake_refresh"));
        assertTrue(redis.getExpire(NAMESPACE + ":session:" + credential.substring(0, 36)) <= ttl);
        Instant current = clock.instant(); doReturn(current.plusSeconds(16 * 60)).when(clock).instant();
        assertEquals(401, admin.request("GET", "/api/me", null).status);
        var refreshed = admin.request("POST", "/api/auth/refresh", null); assertEquals(200, refreshed.status);
        admin.token = refreshed.body.at("/data/accessToken").asText(); assertEquals(200, admin.request("GET", "/api/me", null).status);
        doReturn(current.plusSeconds(7 * 86400L + 1)).when(clock).instant();
        assertEquals(401, admin.request("POST", "/api/auth/refresh", null).status);
    }
    @Test void loginThrottlingAndErrorsDoNotRevealAccountState() throws Exception {
        administrator(); Browser client = new Browser();
        var unknown = client.request("POST", "/api/auth/login", Map.of("employeeNumber", "MISSING", "password", "wrong"));
        for (int i = 0; i < 5; i++) {
            var wrong = client.request("POST", "/api/auth/login", Map.of("employeeNumber", "0001", "password", "wrong"));
            assertEquals(401, wrong.status); assertEquals(unknown.body, wrong.body);
        }
        var limited = client.request("POST", "/api/auth/login", Map.of("employeeNumber", "0001", "password", PASSWORD));
        assertEquals(429, limited.status);
        long retry = limited.headers.firstValueAsLong("Retry-After").orElseThrow();
        assertTrue(retry > 0 && retry <= 600);
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM audit_operation WHERE details->>'reason'='LOGIN_THROTTLED' AND details->>'source' IS NOT NULL AND details->>'device' IS NOT NULL", Integer.class));
        assertTrue(redis.getExpire(NAMESPACE + ":attempts:0001") > 0);
    }
    @Test void sessionAuditCorrelatesLogoutWithoutRecordingLoginSecrets() throws Exception {
        var admin = administrator();
        String credential = admin.cookie("wuhoucake_refresh");
        admin.request("POST", "/api/auth/logout", null);
        var rows = jdbc.queryForList("""
                SELECT details::text FROM audit_operation
                WHERE action IN ('identity.login','identity.logout') AND result='SUCCESS'
                ORDER BY occurred_at DESC LIMIT 2
                """, String.class);
        assertEquals(2, rows.size());
        var logout = json.readTree(rows.getFirst());
        var login = json.readTree(rows.getLast());
        assertTrue(login.path("source").asText().matches("[0-9a-f]{16}"));
        assertFalse(login.path("sessionRef").asText().isBlank());
        assertEquals(login.path("sessionRef"), logout.path("sessionRef"));
        for (var row : rows) {
            assertFalse(row.contains(credential.substring(0, 36)));
            assertFalse(row.contains(credential.substring(37)));
            assertFalse(row.contains(PASSWORD));
            assertFalse(row.contains("127.0.0.1"));
        }
    }

    @Test void concurrentLoginChecksRespectTheRemainingBudget() throws Exception {
        administrator();
        for (int i = 0; i < 4; i++) assertThrows(IdentityFailure.class, () -> identity.login("0001", "wrong", "seed"));
        var entered = new CountDownLatch(1); var release = new CountDownLatch(1);
        clearInvocations(accounts);
        doAnswer(call -> {
            entered.countDown();
            assertTrue(release.await(10, TimeUnit.SECONDS));
            return call.callRealMethod();
        }).when(accounts).findByNumber("0001");
        Callable<String> login = () -> {
            try { identity.login("0001", "wrong", UUID.randomUUID().toString()); return "UNEXPECTED_SUCCESS"; }
            catch (IdentityFailure failure) { return failure.code(); }
        };
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var remaining = executor.submit(login);
            try {
                assertTrue(entered.await(5, TimeUnit.SECONDS));
                var rejected = new ArrayList<Future<String>>();
                rejected.add(executor.submit(login));
                for (var result : rejected) assertEquals("LOGIN_THROTTLED", result.get(5, TimeUnit.SECONDS));
                verify(accounts, times(1)).findByNumber("0001");
            } finally { release.countDown(); }
            assertEquals("AUTHENTICATION_FAILED", remaining.get(5, TimeUnit.SECONDS));
        }
        assertEquals("5", redis.opsForValue().get(NAMESPACE + ":attempts:0001"));
        assertEquals(0L, redis.opsForZSet().zCard(NAMESPACE + ":attempts:0001:pending"));
    }
    @Test void anonymousLoginCapacityRejectsOtherEmployeeNumbersBeforeRedisOrHashing() throws Exception {
        var admin = administrator();
        var entered = new CountDownLatch(2);
        var release = new CountDownLatch(1);
        long rejected = identity.rejectedLogins();
        doAnswer(call -> {
            entered.countDown();
            assertTrue(release.await(10, TimeUnit.SECONDS));
            return call.callRealMethod();
        }).when(accounts).findByNumber(argThat(number -> number != null && number.startsWith("HOLD")));

        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var first = executor.submit(() -> assertThrows(IdentityFailure.class, () -> identity.login("HOLD1", "wrong", "one")).code());
            var second = executor.submit(() -> assertThrows(IdentityFailure.class, () -> identity.login("HOLD2", "wrong", "two")).code());
            try {
                assertTrue(entered.await(5, TimeUnit.SECONDS));
                assertEquals(2, identity.activeLogins());
                var response = new Browser().request("POST", "/api/auth/login", Map.of("employeeNumber", "OVERFLOW", "password", "wrong"));
                assertEquals(503, response.status);
                assertEquals("LOGIN_BUSY", response.body.path("code").asText());
                assertEquals("1", response.headers.firstValue("Retry-After").orElseThrow());
                var attempts = new ArrayList<Future<String>>();
                for (int index = 0; index < 21; index++) {
                    String employee = "OVERFLOW" + index;
                    attempts.add(executor.submit(() -> assertThrows(IdentityFailure.class,
                            () -> identity.login(employee, "wrong", employee)).code()));
                }
                for (var attempt : attempts) assertEquals("LOGIN_BUSY", attempt.get(5, TimeUnit.SECONDS));
                verify(accounts, never()).findByNumber(argThat(number -> number != null && number.startsWith("OVERFLOW")));
                assertTrue(redis.keys(NAMESPACE + ":attempts:OVERFLOW*").isEmpty());
                assertEquals(200, admin.request("GET", "/api/me", null).status);
                assertEquals(rejected + 22, identity.rejectedLogins());
                assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM audit_operation WHERE actor_employee_number LIKE 'OVERFLOW%'", Integer.class));
            } finally { release.countDown(); }
            assertEquals("AUTHENTICATION_FAILED", first.get(10, TimeUnit.SECONDS));
            assertEquals("AUTHENTICATION_FAILED", second.get(10, TimeUnit.SECONDS));
        }
        assertEquals(0, identity.activeLogins());
        new Browser().login("0001", PASSWORD);
    }

    @Test void successfulAttemptsClearFailuresAndKeepOtherReservations() {
        String key = NAMESPACE + ":attempts:MIXED";
        try (var success = attempts.begin("MIXED"); var delayed = attempts.begin("MIXED"); var failure = attempts.begin("MIXED")) {
            failure.failed(); failure.failed();
            assertEquals("1", redis.opsForValue().get(key));
            success.succeeded();
            assertNull(redis.opsForValue().get(key));
            assertEquals(1L, redis.opsForZSet().zCard(key + ":pending"));
            try (var a = attempts.begin("MIXED"); var b = attempts.begin("MIXED");
                    var c = attempts.begin("MIXED"); var d = attempts.begin("MIXED")) {
                var limited = assertThrows(IdentityFailure.class, () -> attempts.begin("MIXED"));
                assertEquals("LOGIN_THROTTLED", limited.code());
                assertEquals(1, limited.retryAfter());
            }
            delayed.failed();
            assertEquals("1", redis.opsForValue().get(key));
        }
        assertEquals(0L, redis.opsForZSet().zCard(key + ":pending"));
        try (var recovered = attempts.begin("MIXED")) { recovered.succeeded(); }
        assertNull(redis.opsForValue().get(key));
    }
    @Test void logoutSucceedsWhenAuditAccountMetadataIsUnavailable() throws Exception {
        Browser admin = administrator();
        String credential = admin.cookie("wuhoucake_refresh");
        long failures = identity.auditFailureCount();
        doThrow(new DataAccessResourceFailureException("unavailable")).when(accounts).find(any());
        assertEquals(200, admin.request("POST", "/api/auth/logout", null).status);
        assertFalse(redis.hasKey(NAMESPACE + ":session:" + credential.substring(0, 36)));
        assertEquals(failures + 1, identity.auditFailureCount());
        assertEquals(1L, jdbc.queryForObject("SELECT count(*) FROM audit_operation WHERE action='identity.logout' AND actor_id IS NOT NULL", Long.class));
        reset(accounts);
        assertEquals(401, admin.request("GET", "/api/me", null).status);
    }
    @Test void refreshCannotIssueAZeroSecondAccessToken() throws Exception {
        Browser admin = administrator();
        String credential = admin.cookie("wuhoucake_refresh");
        Instant expires = Instant.parse((String) redis.opsForHash().get(NAMESPACE + ":session:" + credential.substring(0, 36), "expires"));
        doReturn(expires.minusNanos(100_000_000L)).when(clock).instant();
        assertEquals(401, admin.request("POST", "/api/auth/refresh", null).status);
    }
    @Test void concurrentAdministratorArchivalPreservesOneAdministrator() throws Exception {
        Browser first = administrator();
        var created = provision(first, "0002", "SUPER_ADMIN");
        Browser second = new Browser(); second.login("0002", created.at("/data/temporaryPassword").asText());
        second.changePassword(created.at("/data/temporaryPassword").asText(), PASSWORD); second.login("0002", PASSWORD);
        String firstId = first.request("GET", "/api/me", null).body.at("/data/accountId").asText();
        String secondId = created.at("/data/account/accountId").asText();
        assertEquals(403, first.request("POST", "/api/admin/employees/" + firstId + "/archive", null).status);
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var a = executor.submit(() -> first.request("POST", "/api/admin/employees/" + secondId + "/archive", null));
            var b = executor.submit(() -> second.request("POST", "/api/admin/employees/" + firstId + "/archive", null));
            assertEquals(1, List.of(a.get(), b.get()).stream().filter(result -> result.status == 200).count());
        }
        assertEquals(1L, jdbc.queryForObject("SELECT count(*) FROM identity_account WHERE system_role='SUPER_ADMIN' AND status='ACTIVE'", Long.class));
    }
    @Test void concurrentDuplicateCreationHasOneWinner() throws Exception {
        Browser admin = administrator();
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var a = executor.submit(() -> admin.request("POST", "/api/admin/employees", create("0002", "STAFF")));
            var b = executor.submit(() -> admin.request("POST", "/api/admin/employees", create("0002", "STAFF")));
            assertEquals(Set.of(201, 409), Set.of(a.get().status, b.get().status));
        }
        assertEquals(1L, jdbc.queryForObject("SELECT count(*) FROM identity_account WHERE employee_number='0002'", Long.class));
    }
    @Test void auditFailureRollsBackAccountChange() throws Exception {
        Browser admin = administrator(); long before = identity.auditFailureCount();
        jdbc.execute("ALTER TABLE audit_operation RENAME TO unavailable_audit_operation");
        try {
            String nickname = jdbc.queryForObject("SELECT nickname FROM identity_account WHERE employee_number='0001'", String.class);
            assertEquals(503, admin.request("PATCH", "/api/me/nickname", Map.of("nickname", "应当回滚")).status);
            assertEquals(nickname, jdbc.queryForObject("SELECT nickname FROM identity_account WHERE employee_number='0001'", String.class));
            assertEquals(before, identity.auditFailureCount());
        } finally { jdbc.execute("ALTER TABLE unavailable_audit_operation RENAME TO audit_operation"); }
    }
    @Test void unavailableDatabaseOrRedisDoesNotGrantAccess() throws Exception {
        Browser admin = administrator();
        doThrow(new RedisConnectionFailureException("unavailable")).when(sessions).find(any());
        assertEquals(503, admin.request("GET", "/api/me", null).status);
        reset(sessions); doThrow(new DataAccessResourceFailureException("unavailable")).when(accounts).find(any());
        assertEquals(503, admin.request("GET", "/api/me", null).status);
    }
    @Test void initializationAndRecoveryDoNotOverwriteOrRestoreAccounts() throws Exception {
        Browser admin = administrator();
        assertThrows(RuntimeException.class, () -> identity.initializeAdministrator("OTHER", "other", INITIAL));
        var recovery = identity.recoverAdministrator("0001");
        assertEquals(401, admin.request("GET", "/api/me", null).status);
        admin.login("0001", recovery.temporaryPassword());
        assertEquals(403, admin.request("GET", "/api/admin/employees", null).status);
        assertEquals(1L, jdbc.queryForObject("SELECT count(*) FROM identity_account", Long.class));
    }
    @Test void unmappedRoutesAreDeniedAndKnownRoutesRetainBusinessErrors() throws Exception {
        Browser admin = administrator();
        assertEquals(403, admin.request("GET", "/api/admin/missing", null).status);
        assertEquals(403, admin.request("DELETE", "/api/admin/employees", null).status);
        assertEquals(404, admin.request("POST", "/api/admin/employees/" + UUID.randomUUID() + "/archive", null).status);
    }

    @Test void backupRefreshCannotExtendTheRuntimeProbeLifetime() throws Exception {
        var admin = administrator();
        var observed = Instant.now().truncatedTo(java.time.temporal.ChronoUnit.SECONDS);
        var path = "/api/admin/server-status";
        String snapshot = """
                {"schema":1,"observedAt":"%s","disk":{"totalBytes":4000,"availableBytes":1200},
                 "daily":{},"predeploy":{},"alerts":["DISK_LOW"],"runtimeAlerts":["SITE_DOWN"],
                 "runtime":{"sample":%s,"counters":{"writes":3}}}
                """;
        try {
            java.nio.file.Files.writeString(SERVER_STATUS, snapshot.formatted(observed, observed.minusSeconds(840).getEpochSecond()));
            doReturn(observed.plusSeconds(59)).when(clock).instant();
            var fresh = admin.request("GET", path, null).body.path("data");
            assertEquals(2, fresh.path("alerts").size());
            assertFalse(fresh.has("runtime"));
            doReturn(observed.plusSeconds(60)).when(clock).instant();
            var stale = admin.request("GET", path, null).body.path("data");
            assertEquals("AVAILABLE", stale.path("state").asText());
            assertEquals("DISK_LOW", stale.at("/alerts/0").asText());
            assertEquals("SITE_DOWN", stale.at("/alerts/1").asText());
            assertEquals("PROBE_STALE", stale.at("/alerts/2").asText());
            for (var invalid : List.of("null", "\"broken\"", Long.toString(observed.plusSeconds(91).getEpochSecond()))) {
                java.nio.file.Files.writeString(SERVER_STATUS, snapshot.formatted(observed, invalid));
                assertEquals("PROBE_STALE", admin.request("GET", path, null).body.at("/data/alerts/2").asText());
            }
        } finally {
            reset(clock);
            java.nio.file.Files.deleteIfExists(SERVER_STATUS);
        }
    }
    @Test void serverStatusIsPrivateAndOnlyDisplaysFreshValidatedSummaries() throws Exception {
        String path = "/api/admin/server-status";
        Browser admin = administrator();
        var created = provision(admin, "STATUS01", "STAFF");
        String temporary = created.at("/data/temporaryPassword").asText();
        Browser staff = new Browser();
        staff.login("STATUS01", temporary);
        staff.changePassword(temporary, PASSWORD);
        staff.login("STATUS01", PASSWORD);
        assertEquals(401, new Browser().request("GET", path, null).status);
        assertEquals(403, staff.request("GET", path, null).status);
        assertEquals("UNKNOWN", admin.request("GET", path, null).body.at("/data/state").asText());

        String snapshot = """
                {"schema":1,"observedAt":"%s","disk":{"totalBytes":4000,"availableBytes":1200},
                 "daily":{"latestAttempt":null,"lastSuccess":null},"predeploy":{"latestAttempt":null,"lastSuccess":null},
                 "alerts":["DISK_LOW","DAILY_OVERDUE"],"integrityAlerts":["DAILY_BACKUP_CORRUPT","PREDEPLOY_INTEGRITY_UNCONFIRMED"],"runtimeAlerts":["SITE_DOWN","TLS_EXPIRING"],"hostname":"internal-host"}
                """;
        try {
            java.nio.file.Files.writeString(SERVER_STATUS, snapshot.formatted(java.time.Instant.now().minusSeconds(5)));
            var response = admin.request("GET", path, null);
            assertEquals(200, response.status);
            assertEquals("no-store", response.headers.firstValue("Cache-Control").orElseThrow());
            assertEquals("AVAILABLE", response.body.at("/data/state").asText());
            assertEquals(1200, response.body.at("/data/disk/availableBytes").asLong());
            assertEquals("DAILY_OVERDUE", response.body.at("/data/alerts/1").asText());
            assertEquals("DAILY_BACKUP_CORRUPT", response.body.at("/data/alerts/2").asText());
            assertEquals("PREDEPLOY_INTEGRITY_UNCONFIRMED", response.body.at("/data/alerts/3").asText());
            assertEquals("SITE_DOWN", response.body.at("/data/alerts/4").asText());
            assertEquals("TLS_EXPIRING", response.body.at("/data/alerts/5").asText());
            assertEquals("PROBE_STALE", response.body.at("/data/alerts/6").asText());
            assertTrue(response.body.at("/data/hostname").isMissingNode());
            assertEquals(403, staff.request("GET", path, null).status);
            for (String invalid : List.of(snapshot.formatted(java.time.Instant.now().minusSeconds(901)),
                    snapshot.formatted(java.time.Instant.now().plusSeconds(300)), "broken", " ".repeat(8193))) {
                java.nio.file.Files.writeString(SERVER_STATUS, invalid);
                var unknown = admin.request("GET", path, null).body;
                assertEquals("UNKNOWN", unknown.at("/data/state").asText());
                assertTrue(unknown.at("/data/disk").isNull());
            }
        } finally {
            java.nio.file.Files.deleteIfExists(SERVER_STATUS);
        }
    }
    @Test void jobChangesRecomputePermissionsForExistingSessionsAndProtectActualOrderData() throws Exception {
        var admin = administrator(); var created = provision(admin, "ACCESS01", "STAFF");
        String accountId = created.at("/data/account/accountId").asText();
        String temporary = created.at("/data/temporaryPassword").asText();
        var staff = new Browser(); staff.login("ACCESS01", temporary);
        assertEquals(0, staff.request("GET", "/api/me", null).body.at("/data/access/permissions").size());
        staff.changePassword(temporary, PASSWORD); staff.login("ACCESS01", PASSWORD);
        String existingToken = staff.token;
        var before = staff.request("GET", "/api/me", null).body.path("data");
        assertTrue(before.path("access").path("permissions").toString().contains("ORDER_PAYMENT_UPDATE"));
        var input = Map.of("customer", Map.of("customerName", "权限测试客户", "phone", "13900000000", "memberPhone", "13800000000"),
                "creditedEmployeeId", accountId, "totalAmountCents", 20000,
                "fulfillment", Map.of("type", "DELIVERY", "address", "权限测试地址", "requestedReceiveDate", "2026-10-22", "plannedHandoffAt", "2026-10-22T10:00:00Z"),
                "items", List.of(Map.of("name", "权限测试蛋糕", "productType", "CAKE", "quantity", 1, "unitPriceCents", 20000,
                        "memberPriceCents", 18000, "attributes", Map.of("base", "原味", "size", "6"))));
        var orderResponse = staff.request("POST", "/api/orders", input);
        assertEquals(201, orderResponse.status, orderResponse.body.toString());
        String orderId = orderResponse.body.at("/data/orderId").asText();
        var revised = admin.request("PATCH", "/api/admin/employees/" + accountId,
                Map.of("expectedVersion", before.path("version").asLong(), "nickname", "制作员工", "jobRoles", List.of("PASTRY_CHEF")));
        assertEquals(200, revised.status, revised.body.toString());
        assertEquals(existingToken, staff.token);
        var after = staff.request("GET", "/api/me", null).body.path("data");
        assertEquals(before.path("credentialVersion"), after.path("credentialVersion"));
        assertEquals(Set.of("ORDER_READ", "ORDER_PRODUCTION_UPDATE", "ORDER_NOTE_CREATE"),
                json.convertValue(after.at("/access/permissions"), Set.class));
        assertFalse(after.at("/access/uiCapabilities").toString().contains("ORDER_AMOUNTS"));
        assertFalse(after.at("/access/uiCapabilities").toString().contains("EMPLOYEE_MANAGEMENT"));
        var restricted = staff.request("GET", "/api/orders/" + orderId, null);
        assertEquals(200, restricted.status);
        assertTrue(restricted.body.at("/data/customer").isNull());
        assertTrue(restricted.body.at("/data/fulfillment/address").isNull());
        assertTrue(restricted.body.at("/data/totalAmountCents").isNull());
        assertTrue(restricted.body.at("/data/items/0/unitPriceCents").isNull());
        assertEquals("原味", restricted.body.at("/data/items/0/attributes/base").asText());
        long activities = jdbc.queryForObject("SELECT count(*) FROM cake_order_activity", Long.class);
        long audit = jdbc.queryForObject("SELECT count(*) FROM audit_operation", Long.class);
        var denied = staff.request("PATCH", "/api/orders/" + orderId + "/payment-status", Map.of("expectedVersion", 0, "paymentStatus", "PAID"));
        assertEquals(403, denied.status); assertEquals("FORBIDDEN", denied.body.path("code").asText());
        assertEquals(403, staff.request("GET", "/api/admin/orders", null).status);
        assertEquals(403, staff.request("GET", "/api/orders/" + orderId + "/activities", null).status);
        assertEquals(403, staff.request("POST", "/api/orders/" + orderId + "/exports/xlsx", null).status);
        assertEquals(403, staff.request("GET", "/api/customer-submissions", null).status);
        assertEquals(activities, jdbc.queryForObject("SELECT count(*) FROM cake_order_activity", Long.class));
        assertEquals(audit, jdbc.queryForObject("SELECT count(*) FROM audit_operation", Long.class));
        assertEquals("UNPAID", admin.request("GET", "/api/orders/" + orderId, null).body.at("/data/paymentStatus").asText());
        var restored = admin.request("PATCH", "/api/admin/employees/" + accountId,
                Map.of("expectedVersion", after.path("version").asLong(), "nickname", "兼任员工", "jobRoles", List.of("PASTRY_CHEF", "FRONT_DESK")));
        assertEquals(200, restored.status);
        assertEquals(existingToken, staff.token);
        assertEquals(200, staff.request("PATCH", "/api/orders/" + orderId + "/payment-status", Map.of("expectedVersion", 0, "paymentStatus", "PAID")).status);
        assertEquals(403, staff.request("GET", "/api/admin/employees", null).status);
    }
    private Browser administrator() throws Exception {
        identity.initializeAdministrator("0001", "店长", INITIAL);
        Browser browser = new Browser(); browser.login("0001", INITIAL);
        assertEquals(400, browser.request("POST", "/api/me/password", Map.of("currentPassword", INITIAL, "newPassword", INITIAL)).status);
        browser.changePassword(INITIAL, PASSWORD); browser.login("0001", PASSWORD); return browser;
    }
    private JsonNode provision(Browser admin, String number, String role) throws Exception {
        var response = admin.request("POST", "/api/admin/employees", create(number, role)); assertEquals(201, response.status, response.body.path("code").asText()); return response.body;
    }
    private Map<String, Object> create(String number, String role) { return Map.of("employeeNumber", number, "nickname", "员工", "jobRoles", List.of("FRONT_DESK", "PASTRY_CHEF"), "systemRole", role); }
    record Result(int status, JsonNode body, HttpHeaders headers) { }
    final class Browser {
        final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        final HttpClient client = HttpClient.newBuilder().cookieHandler(cookies).build();
        String token;
        String logoutSession;
        String cookie(String name) { return cookies.getCookieStore().getCookies().stream().filter(cookie -> cookie.getName().equals(name)).map(HttpCookie::getValue).findFirst().orElse(null); }
        void csrf() throws Exception { raw("GET", "/api/auth/csrf", null, false); }
        void login(String number, String password) throws Exception {
            var result = request("POST", "/api/auth/login", Map.of("employeeNumber", number, "password", password));
            assertEquals(200, result.status, result.body.path("code").asText()); token = result.body.at("/data/accessToken").asText();
        }
        void changePassword(String old, String password) throws Exception {
            assertEquals(200, request("POST", "/api/me/password", Map.of("currentPassword", old, "newPassword", password)).status);
        }
        Result request(String method, String path, Object body) throws Exception {
            if (path.startsWith("/api/auth/") && !method.equals("GET")) csrf();
            return raw(method, path, body, true);
        }
        Result raw(String method, String path, Object body, boolean useCsrf) throws Exception {
            var builder = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path)).header("Content-Type", "application/json");
            if (method.equals("POST") && path.equals("/api/orders")) builder.header("X-Wuhou-Order-Submission", "3");
            if (token != null && !path.startsWith("/api/auth/")) builder.header("Authorization", "Bearer " + token);
            if (logoutSession != null && path.equals("/api/auth/logout")) builder.header("X-Wuhou-Session-Id", logoutSession);
            if (useCsrf && path.startsWith("/api/auth/") && cookie("XSRF-TOKEN") != null) builder.header("X-XSRF-TOKEN", cookie("XSRF-TOKEN"));
            builder.method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)));
            var response = client.send(builder.build(), HttpResponse.BodyHandlers.ofString());
            return new Result(response.statusCode(), response.body().isBlank() ? json.nullNode() : json.readTree(response.body()), response.headers());
        }
    }
}

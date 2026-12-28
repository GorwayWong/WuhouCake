package org.xaspire.WuhouCake.order.application.service;

import java.nio.charset.StandardCharsets;
import java.security.*;
import java.time.Clock;
import java.util.*;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.xaspire.WuhouCake.audit.api.facade.AuditFacade;
import org.xaspire.WuhouCake.identity.api.facade.IdentityFacade;
import org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission;
import org.xaspire.WuhouCake.order.api.command.*;
import org.xaspire.WuhouCake.order.api.dto.SubmissionViews;
import org.xaspire.WuhouCake.order.domain.model.aggregate.CustomerSubmission;
import org.xaspire.WuhouCake.order.domain.model.valobj.OrderFailure;
import org.xaspire.WuhouCake.order.domain.port.CustomerSubmissions;
import org.xaspire.WuhouCake.order.domain.port.SubmissionImages;
import org.xaspire.WuhouCake.shared.json.JsonCodec;
import org.xaspire.WuhouCake.shared.response.Page;
import static org.xaspire.WuhouCake.order.domain.model.valobj.OrderValues.*;
import static org.xaspire.WuhouCake.order.domain.model.valobj.OrderFileLimits.IMAGES_PER_ORDER;
import static org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission.*;

public class CustomerSubmissionService {
    private final CustomerSubmissions submissions; private final IdentityFacade identity; private final OrderService orders;
    private final JsonCodec json; private final Clock clock; private final String publicOrigin;
    private final AuditFacade audit;
    private final SubmissionImageService images;
    public CustomerSubmissionService(CustomerSubmissions submissions, IdentityFacade identity, OrderService orders, JsonCodec json, Clock clock, String publicOrigin, AuditFacade audit, SubmissionImageService images) {
        this.images = images;
        this.submissions = submissions; this.identity = identity; this.orders = orders; this.json = json; this.clock = clock;
        this.audit = audit;
        this.publicOrigin = publicOrigin.replaceAll("/+$", "");
    }
    @Transactional(readOnly = true) public SubmissionViews.Entry entry(UUID ownerId) {
        var me = staff(CUSTOMER_ENTRY_MANAGE); var owner = ownerId == null ? me.accountId() : ownerId; manage(me, owner);
        return entryView(submissions.entryForOwner(owner));
    }
    @Transactional public SubmissionViews.Entry changeEntry(UUID ownerId, String action, String requestId) {
        var me = staff(CUSTOMER_ENTRY_MANAGE); var owner = ownerId == null ? me.accountId() : ownerId; manage(me, owner);
        var employee = identity.selectEmployee(owner); var old = submissions.entryForOwner(owner);
        if (action == null || !Set.of("CREATE", "RESET", "ENABLE", "DISABLE").contains(action)) throw invalid();
        if (old == null && (!owner.equals(me.accountId()) || !"CREATE".equals(action))) throw invalid();
        if (old != null && "CREATE".equals(action)) return entryView(old);
        String token = old == null || "RESET".equals(action) ? randomToken() : old.token();
        boolean enabled = switch (action) {
            case "CREATE", "ENABLE" -> true;
            case "DISABLE" -> false;
            default -> old.enabled();
        };
        if (old != null && old.enabled() == enabled && old.token().equals(token) && old.ownerName().equals(employee.nickname())) return entryView(old);
        var saved = submissions.saveEntry(owner, employee.nickname(), token, enabled);
        var details = new LinkedHashMap<String, String>();
        details.put("ownerId", owner.toString()); details.put("ownerEmployeeNumber", employee.employeeNumber()); details.put("ownerName", employee.nickname());
        details.put("before.exists", Boolean.toString(old != null)); details.put("before.enabled", old == null ? "" : Boolean.toString(old.enabled()));
        details.put("after.enabled", Boolean.toString(enabled)); details.put("tokenRotated", Boolean.toString(old != null && !old.token().equals(token)));
        String event = switch (action) { case "CREATE" -> "created"; case "ENABLE" -> "enabled"; case "DISABLE" -> "disabled"; default -> "reset"; };
        audit.appendChange(new AuditFacade.Command(clock.instant(), "order.entry_" + event, "SUCCESS", me.accountId(), me.employeeNumber(), me.nickname(), saved.id().toString(), requestId, details));
        return entryView(saved);
    }
    @Transactional(readOnly = true) public SubmissionViews.PublicEntry publicEntry(String token) {
        return new SubmissionViews.PublicEntry(validEntry(token, false).ownerName());
    }
    @Transactional public SubmissionViews.Receipt submit(String token, UUID requestId, SubmissionCommands.Content command) {
        if (requestId == null || command == null) throw invalid();
        var entry = validEntry(token, true);
        var content = convert(command, CustomerSubmission.Content.class);
        boolean includesImages = content.items().stream().anyMatch(item -> item.imageIds() != null && !item.imageIds().isEmpty());
        var itemIds = new HashSet<UUID>();
        content = withProducts(content, content.items().stream().map(item -> {
            if (!includesImages) return item.withImages(null).withItemId(null);
            if (item.itemId() == null || !itemIds.add(item.itemId())) throw invalid();
            return item;
        }).toList());
        // Preserve the historical no-image fingerprint for retries across upgrades.
        String current = fingerprint(convert(content, SubmissionCommands.Content.class));
        String legacy = !includesImages ? LegacySubmissionFingerprint.v26(command, content).map(this::fingerprint).orElse(null) : null;
        var submission = submissions.submit(entry, requestId, current, legacy, content, clock.instant());
        if (includesImages) images.retain(entry.id(), submission.id(), content);
        return new SubmissionViews.Receipt(submission.id(), "F" + submission.id());
    }
    public UUID stagePublicImage(String token, UUID item, UUID image, byte[] bytes, String filename) {
        return images.stage(() -> validEntry(token, true).id(), null, item, image, bytes, filename);
    }

    @Transactional(readOnly = true) public List<UUID> missingPublicImages(String token, List<SubmissionCommands.ImageReference> references) {
        if (references == null || references.size() > IMAGES_PER_ORDER) throw invalid();
        var entry = validEntry(token, false);
        var ids = new HashSet<UUID>();
        var pairs = new ArrayList<SubmissionImages.Reference>();
        for (var image : references) {
            if (image == null || image.itemId() == null || image.imageId() == null || !ids.add(image.imageId())) throw invalid();
            pairs.add(new SubmissionImages.Reference(image.itemId(), image.imageId()));
        }
        return images.missingPublicImages(entry.id(), pairs);
    }

    @Transactional(readOnly = true) public SubmissionViews.ImageContent publicImage(String token, UUID item, UUID image) {
        var file = images.staged(validEntry(token, false).id(), item, image);
        return new SubmissionViews.ImageContent(file.contentType(), file.content());
    }

    public UUID stageStaffImage(UUID id, UUID item, UUID image, byte[] bytes, String filename) {
        return images.stage(() -> {
            var submission = require(id, true);
            requireStaff(identity.lockCurrentEmployee(), ORDER_IMAGE_UPLOAD, CUSTOMER_SUBMISSION_PROCESS, ORDER_CUSTOMER_READ, ORDER_AMOUNT_READ);
            submission.requirePending(submission.version());
            return null;
        }, id, item, image, bytes, filename);
    }

    @Transactional(readOnly = true) public SubmissionViews.ImageContent staffImage(UUID id, UUID item, UUID image) {
        staff();
        var file = images.submitted(id, item, image);
        return new SubmissionViews.ImageContent(file.contentType(), file.content());
    }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ) public Page<SubmissionViews.Detail> search(boolean mine, String status, String keyword, int page, int size) {
        var result = searchPage(mine, status, keyword, page, size);
        return new Page<>(result.items().stream().map(s -> view(s, false)).toList(), result.total(), result.page(), result.size());
    }
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ) public Page<SubmissionViews.Summary> searchSummary(boolean mine, String status, String keyword, int page, int size) {
        var result = searchPage(mine, status, keyword, page, size);
        var pending = result.items().stream().filter(s -> "PENDING".equals(s.status())).toList();
        var warnings = pending.isEmpty() ? Set.<UUID>of() : submissions.requiringDuplicateAcknowledgement(pending);
        var items = result.items().stream().map(s -> new SubmissionViews.Summary(submissionView(s), warnings.contains(s.id()))).toList();
        return new Page<>(items, result.total(), result.page(), result.size());
    }
    private Page<CustomerSubmission> searchPage(boolean mine, String status, String keyword, int page, int size) {
        var me = staff();
        if (page < 1 || size < 1 || size > 50 || !Set.of("PENDING", "CONFIRMED", "ALL").contains(status)) throw invalid();
        String term = keyword == null ? "" : keyword.strip().toLowerCase(Locale.ROOT);
        if (term.length() > 100) throw invalid();
        if (term.matches("f?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")) {
            if (term.startsWith("f") && term.length() == 37) term = term.substring(1);
        } else term = term.replaceAll("[\\s()（）+－–—-]", "");
        UUID owner = mine ? me.accountId() : null;
        long total = submissions.count(owner, status, term);
        int current = (int) Math.min(page, total == 0 ? 1 : 1 + (total - 1) / size);
        var items = total == 0 ? List.<CustomerSubmission>of()
                : submissions.search(owner, status, term, size, (current - 1L) * size);
        return new Page<>(items, total, current, size);
    }
    @Transactional(readOnly = true) public long pendingCount() {
        staff(CUSTOMER_SUBMISSION_PROCESS);
        return submissions.count(null, "PENDING", "");
    }
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ) public SubmissionViews.Detail detail(UUID id) { staff(); return view(require(id, false), true); }
    @Transactional public SubmissionViews.Detail save(UUID id, SubmissionCommands.Save command) {
        var submission = require(id, true);
        var me = requireStaff(identity.lockCurrentEmployee(), CUSTOMER_SUBMISSION_PROCESS, ORDER_CUSTOMER_READ, ORDER_AMOUNT_READ);
        submission.requirePending(nonNegativeInteger(command.expectedVersion()));
        if (command.review() == null) throw invalid();
        var previous = submission.reviewed();
        if (previous != null && previous.attributionMode() != null && command.review().attributionMode() == null)
            throw new OrderFailure("ORDER_CREATE_CLIENT_UPDATE_REQUIRED");
        var review = reviewForWrite(command.review(), previous, submission.original());
        if (review.content().items().stream().anyMatch(item -> item.imageIds() != null && !item.imageIds().isEmpty()))
            images.retain(null, id, review.content());
        var pickup = review.plannedHandoffAt() == null ? review.content().requestedReceiveAt() : review.plannedHandoffAt();
        if (previous == null || !Objects.equals(review.plannedHandoffAt(), previous.plannedHandoffAt())
                || !Objects.equals(review.content().requestedReceiveAt(), previous.content().requestedReceiveAt())
                || !Objects.equals(review.plannedFinishAt(), previous.plannedFinishAt())) {
            requireFinishLeadTime(pickup, review.plannedFinishAt());
        }
        if (review.creditedEmployeeId() != null) identity.selectEmployeeForOrder(review.creditedEmployeeId());
        if (Objects.equals(submission.reviewed(), review)) return view(submission, true);
        if (previous != null && previous.content().items().stream().anyMatch(item -> item.imageIds() != null && !item.imageIds().isEmpty()))
            images.releaseRemovedSupplements(id, previous.content(), review.content());
        var before = submission.reviewed() == null ? submission.original() : submission.reviewed().content();
        var details = new LinkedHashMap<String, Object>(); details.put("before", submission.reviewed() == null ? Map.of("content", CustomerSubmission.customerFields(before)) : reviewSnapshot(submission.reviewed()));
        details.put("after", reviewSnapshot(review)); details.put("customerFieldChanges", CustomerSubmission.differences(before, review.content()));
        submissions.update(submission, review, "PENDING", null, clock.instant());
        submissions.append(id, "REVIEWED", me.accountId(), me.nickname(), details, clock.instant());
        return view(require(id, false), true);
    }
    @Transactional(isolation = Isolation.READ_COMMITTED) public SubmissionViews.Detail confirm(UUID id, SubmissionCommands.Confirm command) {
        var submission = require(id, true);
        var me = requireStaff(identity.lockCurrentEmployee(), CUSTOMER_SUBMISSION_PROCESS, ORDER_CUSTOMER_READ, ORDER_AMOUNT_READ, ORDER_CREATE);
        long expected = nonNegativeInteger(command.expectedVersion());
        // A lost confirmation response can be retried without creating another order.
        if ("CONFIRMED".equals(submission.status())) {
            orders.detail(submission.orderId());
            return view(submission, true);
        }
        submission.requirePending(expected);
        if (!Boolean.TRUE.equals(command.attributionV2())) throw new OrderFailure("ORDER_CREATE_CLIENT_UPDATE_REQUIRED");
        var review = submission.reviewed();
        if (review == null) throw new OrderFailure("SUBMISSION_REVIEW_REQUIRED");
        if (review.attributionMode() == null) throw new OrderFailure("SUBMISSION_ATTRIBUTION_REFRESH_REQUIRED");
        review.requireConfirmation();
        var employee = orders.selectEmployee(review.attributionMode() == CustomerSubmission.AttributionMode.CONFIRMER
                ? me.accountId() : review.creditedEmployeeId());
        submissions.lockDuplicateGroup(submission);
        var duplicates = submissions.duplicates(submission).stream().map(CustomerSubmissions.DuplicateMatch::record).toList();
        boolean requiresAcknowledgement = duplicates.stream().anyMatch(CustomerSubmissions.Duplicate::requiresAcknowledgement);
        if ((requiresAcknowledgement || command.duplicateCheckToken() != null)
                && !duplicateCheckToken(submission, duplicates).equals(command.duplicateCheckToken()))
            throw new OrderFailure("DUPLICATE_REVIEW_REQUIRED");
        var content = review.content();
        var items = new ArrayList<OrderCommands.Item>();
        for (int i = 0; i < content.items().size(); i++) {
            var item = content.items().get(i); var price = review.prices().get(i);
            items.add(new OrderCommands.Item(item.name(), item.productType(), item.quantity(), price.unitPriceCents(), price.memberPriceCents(), new LinkedHashMap<>(item.attributes()),
                    item.imageIds() == null || item.imageIds().isEmpty() ? null : UUID.randomUUID()));
        }
        var create = new OrderCommands.Create(new OrderCommands.Customer(null, content.phone(), content.memberPhone(), null),
                new OrderCommands.Fulfillment(content.fulfillmentType(), content.address(), content.requestedDate(), review.plannedHandoffAt(), review.plannedFinishAt(), content.requestedReceiveAt()),
                items, review.totalAmountCents(), employee.accountId());
        var order = orders.createCustomer(create, new OrderCommands.Operator(me.accountId(), me.nickname()), submission, employee);
        for (int i = 0; i < items.size(); i++) {
            if (items.get(i).itemId() != null)
                images.copyToOrder(id, content.items().get(i), order.orderId(), items.get(i).itemId(), me.accountId(), me.nickname());
        }
        submissions.update(submission, review, "CONFIRMED", order.orderId(), clock.instant());
        submissions.markOrder(order.orderId(), submission);
        var confirmation = new LinkedHashMap<String, Object>();
        confirmation.put("orderId", order.orderId()); confirmation.put("source", "CUSTOMER_SUBMITTED");
        confirmation.put("attributionMode", review.attributionMode().name());
        confirmation.put("creditedEmployeeId", employee.accountId()); confirmation.put("creditedEmployeeName", order.creditedEmployee().nickname());
        if (requiresAcknowledgement) {
            confirmation.put("duplicateReview", Map.of("decision", "CONFIRMED_INDEPENDENT_ORDER", "records", duplicates));
        }
        submissions.append(id, "CONFIRMED", me.accountId(), me.nickname(), confirmation, clock.instant());
        return view(require(id, false), true);
    }
    @Transactional public void delete(UUID id, Number expectedVersion) {
        var me = staff(CUSTOMER_SUBMISSION_PROCESS); var submission = require(id, true); submission.requirePending(nonNegativeInteger(expectedVersion));
        submissions.update(submission, submission.reviewed(), "DELETED", null, clock.instant());
        submissions.append(id, "DELETED", me.accountId(), me.nickname(), Map.of("before", "PENDING", "after", "DELETED"), clock.instant());
    }
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public SubmissionViews.Origin origin(UUID orderId) {
        var submission = submissions.findByOrder(orderId);
        if (submission != null) orders.readOrder(orderId);
        return submission == null ? null : new SubmissionViews.Origin(submission.id(), "CUSTOMER_SUBMITTED", submission.ownerId(), submission.ownerName(),
                submission.createdAt(), submission.original().requestedReceiveAt());
    }
    private CustomerSubmissions.Entry validEntry(String token, boolean forSubmission) {
        if (token == null || !token.matches("[A-Za-z0-9_-]{43}")) throw new OrderFailure("ENTRY_UNAVAILABLE");
        var entry = submissions.entryByToken(token);
        if (entry == null || !entry.enabled()) throw new OrderFailure("ENTRY_UNAVAILABLE");
        var owner = forSubmission ? identity.lockCustomerEntryOwner(entry.ownerId()) : identity.customerEntryOwner(entry.ownerId());
        if (owner == null) throw new OrderFailure("ENTRY_UNAVAILABLE");
        if (forSubmission) entry = submissions.lockEntry(token);
        if (entry == null || !entry.enabled()) throw new OrderFailure("ENTRY_UNAVAILABLE");
        return entry;
    }
    private IdentityFacade.AccountView staff() {
        return staff(CUSTOMER_SUBMISSION_PROCESS, ORDER_CUSTOMER_READ, ORDER_AMOUNT_READ);
    }
    private IdentityFacade.AccountView staff(Permission... required) {
        return requireStaff(identity.me(), required);
    }
    private static IdentityFacade.AccountView requireStaff(IdentityFacade.AccountView me, Permission... required) {
        if (!"ACTIVE".equals(me.status()) || me.passwordChangeRequired()
                || !Arrays.stream(required).allMatch(me.access()::allows)) throw new OrderFailure("SUBMISSION_FORBIDDEN");
        return me;
    }
    private static void manage(IdentityFacade.AccountView me, UUID owner) {
        if (!me.accountId().equals(owner) && !me.access().allows(CUSTOMER_ENTRY_MANAGE_ALL)) throw new OrderFailure("SUBMISSION_FORBIDDEN");
    }
    private SubmissionViews.Entry entryView(CustomerSubmissions.Entry entry) {
        return entry == null ? null : new SubmissionViews.Entry(entry.ownerId(), entry.ownerName(),
                publicOrigin + "/#/fill/" + entry.token(), entry.enabled(), identity.customerEntryOwner(entry.ownerId()) != null);
    }
    // 核对、补图与确认共用填单行锁。先锁填单再锁员工，避免并发核对归属和确认时循环等待。
    private CustomerSubmission require(UUID id, boolean lock) {
        var submission = submissions.find(id, lock); if (submission == null) throw new OrderFailure("SUBMISSION_NOT_FOUND"); return submission;
    }
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public SubmissionViews.ActivityPage history(UUID id, long beforeId) {
        staff();
        if (beforeId < 1) throw invalid();
        require(id, false);
        return activityPage(id, beforeId);
    }

    private SubmissionViews.ActivityPage activityPage(UUID id, Long beforeId) {
        int pageSize = 5;
        var rows = submissions.activities(id, beforeId, pageSize + 1);
        var page = rows.stream().limit(pageSize).map(a -> convert(a, SubmissionViews.Activity.class)).toList();
        return new SubmissionViews.ActivityPage(page, rows.size() > pageSize ? Long.toString(page.getLast().id()) : null);
    }

    private SubmissionViews.Detail view(CustomerSubmission submission, boolean history) {
        var page = history ? activityPage(submission.id(), null) : new SubmissionViews.ActivityPage(List.of(), null);
        var matches = "PENDING".equals(submission.status()) ? submissions.duplicates(submission) : List.<CustomerSubmissions.DuplicateMatch>of();
        return new SubmissionViews.Detail(submissionView(submission),
                matches.stream().map(match -> {
                    var fields = new LinkedHashMap<>(snapshot(match.record()));
                    fields.put("fulfillmentType", match.fulfillmentType());
                    return convert(fields, SubmissionViews.Duplicate.class);
                }).toList(),
                "PENDING".equals(submission.status()) ? duplicateCheckToken(submission,
                        matches.stream().map(CustomerSubmissions.DuplicateMatch::record).toList()) : null,
                page.activities(), page.nextBeforeId());
    }
    private SubmissionViews.Submission submissionView(CustomerSubmission submission) {
        return convert(snapshot(submission), SubmissionViews.Submission.class);
    }
    private CustomerSubmission.Review reviewForWrite(SubmissionCommands.Review command, CustomerSubmission.Review previous, CustomerSubmission.Content original) {
        if (command.content() == null) throw invalid();
        var content = convert(command.content(), CustomerSubmission.Content.class);
        if (command.prices() != null && (command.prices().size() != content.items().size() || command.prices().stream().anyMatch(Objects::isNull)))
            throw new OrderFailure("SUBMISSION_PRICES_INVALID");
        var prior = reviewedProducts(previous);
        var byId = new HashMap<UUID, ReviewedProduct>();
        for (var row : prior) if (row.product().itemId() != null) byId.put(row.product().itemId(), row);
        var usedIds = new HashSet<UUID>();
        for (var item : content.items()) {
            if (item.itemId() != null && !usedIds.add(item.itemId())) throw new OrderFailure("SUBMISSION_ITEM_ID_CONFLICT");
        }

        var products = new ArrayList<CustomerSubmission.Product>();
        var prices = new ArrayList<CustomerSubmission.Price>();
        var retained = new HashSet<ReviewedProduct>();
        boolean legacyRequest = content.items().stream().anyMatch(item -> item.itemId() == null);
        for (var item : content.items()) {
            UUID itemId = item.itemId();
            var old = itemId == null ? findLegacyProduct(item, prior, usedIds, retained) : byId.get(itemId);
            if (itemId == null && old != null) itemId = old.product().itemId();
            if (itemId == null) {
                do { itemId = UUID.randomUUID(); } while (usedIds.contains(itemId) || byId.containsKey(itemId));
            }
            usedIds.add(itemId);
            var product = item.withItemId(itemId);
            if (product.imageIds() == null) {
                var source = old == null ? original.items().stream().filter(row -> item.itemId() != null && item.itemId().equals(row.itemId()))
                        .findFirst().orElse(null) : old.product();
                if (source != null) product = product.withImages(source.imageIds());
            }
            products.add(product);
            prices.add(old == null ? new CustomerSubmission.Price(null, null) : old.price());
            if (old != null) retained.add(old);
        }
        if ((legacyRequest || prior.stream().anyMatch(row -> row.product().itemId() == null)) &&
                prior.stream().anyMatch(row -> row.hasQuote() && !retained.contains(row)))
            throw new OrderFailure("SUBMISSION_ITEM_ID_CONFLICT");
        var mode = switch (command.attributionMode()) {
            case null -> null;
            case "CONFIRMER" -> CustomerSubmission.AttributionMode.CONFIRMER;
            case "MANUAL" -> CustomerSubmission.AttributionMode.MANUAL;
            default -> throw invalid();
        };
        if (mode != null && (mode == CustomerSubmission.AttributionMode.MANUAL) != (command.creditedEmployeeId() != null))
            throw invalid();
        return new CustomerSubmission.Review(withProducts(content, products), prices, money(command.totalAmountCents()),
                command.creditedEmployeeId(), command.plannedHandoffAt(), command.plannedFinishAt(), mode);
    }

    private record ReviewedProduct(CustomerSubmission.Product product, CustomerSubmission.Price price) {
        boolean hasQuote() { return price.unitPriceCents() != null || price.memberPriceCents() != null; }
    }
    private static List<ReviewedProduct> reviewedProducts(CustomerSubmission.Review review) {
        if (review == null) return List.of();
        var rows = new ArrayList<ReviewedProduct>();
        for (int i = 0; i < review.content().items().size(); i++)
            rows.add(new ReviewedProduct(review.content().items().get(i), review.prices().get(i)));
        return rows;
    }
    private static ReviewedProduct findLegacyProduct(CustomerSubmission.Product item, List<ReviewedProduct> prior,
            Set<UUID> usedIds, Set<ReviewedProduct> retained) {
        var matches = prior.stream().filter(row -> row.product().withItemId(null).equals(item)).toList();
        if (matches.size() == 1 && !usedIds.contains(matches.getFirst().product().itemId()) && !retained.contains(matches.getFirst()))
            return matches.getFirst();
        if (matches.stream().anyMatch(ReviewedProduct::hasQuote)) throw new OrderFailure("SUBMISSION_ITEM_ID_CONFLICT");
        return null;
    }
    private static CustomerSubmission.Content withProducts(CustomerSubmission.Content content, List<CustomerSubmission.Product> products) {
        return new CustomerSubmission.Content(content.phone(), content.memberPhone(), content.fulfillmentType(), content.address(),
                content.requestedReceiveAt(), products);
    }
    private String duplicateCheckToken(CustomerSubmission submission, List<CustomerSubmissions.Duplicate> duplicates) {
        return fingerprint(List.of(submission.id(), submission.version(), duplicates));
    }
    private <T> T convert(Object value, Class<T> type) {
        try { return json.read(json.write(value), type); }
        catch (IllegalArgumentException failure) {
            for (Throwable cause = failure; cause != null; cause = cause.getCause()) if (cause instanceof OrderFailure domain) throw domain;
            throw failure;
        }
    }
    @SuppressWarnings("unchecked") private Map<String, Object> snapshot(Object value) { return convert(value, Map.class); }
    private Map<String, Object> reviewSnapshot(CustomerSubmission.Review review) {
        var result = new LinkedHashMap<>(snapshot(review));
        if (review.creditedEmployeeId() != null) identity.employeeOptions(true).stream().filter(employee -> employee.accountId().equals(review.creditedEmployeeId())).findFirst()
                .ifPresent(employee -> result.put("creditedEmployeeName", employee.nickname() + " · " + employee.employeeNumber()));
        return result;
    }
    private String fingerprint(Object content) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(json.write(content).getBytes(StandardCharsets.UTF_8))); }
        catch (NoSuchAlgorithmException failure) { throw new IllegalStateException(failure); }
    }
    private static String randomToken() { byte[] bytes = new byte[32]; new SecureRandom().nextBytes(bytes); return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes); }
    private static OrderFailure invalid() { return new OrderFailure("VALIDATION_FAILED"); }
}

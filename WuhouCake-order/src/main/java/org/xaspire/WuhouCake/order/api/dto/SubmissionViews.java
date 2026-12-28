package org.xaspire.WuhouCake.order.api.dto;

import java.time.Instant;
import java.time.LocalDate;
import java.util.*;
import org.xaspire.WuhouCake.order.api.command.SubmissionCommands;

public final class SubmissionViews {
    private SubmissionViews() { }
    public record Entry(UUID ownerId, String ownerName, String url, boolean enabled, boolean ownerEligible) { }
    public record ImageContent(String contentType, byte[] bytes) { }
    public record PublicEntry(String ownerName) { }
    public record Receipt(UUID submissionId, String submissionNo) { }
    public record Submission(UUID id, UUID entryId, UUID ownerId, String ownerName, long version, String status,
            SubmissionCommands.Content original, SubmissionCommands.Review reviewed, UUID orderId, Instant createdAt, Instant updatedAt) { }
    public record Activity(long id, String type, String actorType, UUID actorId, String actorName, Map<String, Object> details, Instant createdAt) { }
    public record DuplicateItem(String name, int quantity) { }
    public record Duplicate(String kind, UUID id, long version, String status, String orderNo, String phone,
            LocalDate requestedReceiveDate, Instant requestedReceiveAt, List<DuplicateItem> items, Long totalAmountCents,
            String handledBy, Instant createdAt, boolean requiresAcknowledgement, String fulfillmentType) { }
    public record Summary(Submission submission, boolean requiresAcknowledgement) { }
    public record ActivityPage(List<Activity> activities, String nextBeforeId) { }
    public record Detail(Submission submission, List<Duplicate> duplicates, String duplicateCheckToken,
            List<Activity> activities, String nextBeforeId) { }
    public record Origin(UUID submissionId, String source, UUID entryOwnerId, String entryOwnerName, Instant submittedAt, Instant requestedReceiveAt) { }
}

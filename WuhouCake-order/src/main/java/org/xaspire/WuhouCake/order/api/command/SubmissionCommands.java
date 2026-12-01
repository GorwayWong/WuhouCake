package org.xaspire.WuhouCake.order.api.command;

import java.time.Instant;
import java.util.*;

public final class SubmissionCommands {
    private SubmissionCommands() { }
    public record Product(String name, String productType, int quantity, Map<String, String> attributes,
            @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) UUID itemId,
            @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) List<UUID> imageIds) {
        public Product(String name, String productType, int quantity, Map<String, String> attributes, UUID itemId) {
            this(name, productType, quantity, attributes, itemId, null);
        }
        public Product(String name, String productType, int quantity, Map<String, String> attributes) {
            this(name, productType, quantity, attributes, null);
        }
    }
    public record Content(String phone, String memberPhone, String fulfillmentType, String address, Instant requestedReceiveAt, List<Product> items) { }
    public record Price(Number unitPriceCents, Number memberPriceCents) { }
    public record Review(Content content, List<Price> prices, Number totalAmountCents, UUID creditedEmployeeId, Instant plannedHandoffAt, Instant plannedFinishAt, String attributionMode) {
        public Review(Content content, List<Price> prices, Number totalAmountCents, UUID creditedEmployeeId, Instant plannedHandoffAt, Instant plannedFinishAt) {
            this(content, prices, totalAmountCents, creditedEmployeeId, plannedHandoffAt, plannedFinishAt, null);
        }
        public Review(Content content, List<Price> prices, Number totalAmountCents, UUID creditedEmployeeId, Instant plannedHandoffAt) {
            this(content, prices, totalAmountCents, creditedEmployeeId, plannedHandoffAt, null);
        }
    }
    public record ImageReference(UUID itemId, UUID imageId) { }
    public record Save(Number expectedVersion, Review review) { }
    public record Confirm(Number expectedVersion, String duplicateCheckToken, UUID acknowledgedNewerSubmissionId, Boolean attributionV2) { }
    public record Delete(Number expectedVersion) { }
    public record EntryChange(String action) { }
}

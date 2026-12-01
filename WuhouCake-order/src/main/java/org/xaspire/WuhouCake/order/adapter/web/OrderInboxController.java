package org.xaspire.WuhouCake.order.adapter.web;

import java.util.UUID;
import org.springframework.web.bind.annotation.*;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import org.xaspire.WuhouCake.order.application.service.OrderInboxService;
import org.xaspire.WuhouCake.order.application.service.OrderInboxService.Category;
import org.xaspire.WuhouCake.shared.response.ApiResponse;

@RestController
@RequestMapping("/api/order-updates")
public class OrderInboxController {
    private final OrderInboxService service;
    public OrderInboxController(OrderInboxService service) { this.service = service; }
    @GetMapping
    public ApiResponse<OrderInboxService.View> list(@RequestParam Category category, @RequestParam(defaultValue="1") @Min(1) int page) {
        return ApiResponse.success(service.list(category,page));
    }
    public record Single(@NotNull Category category, @NotNull UUID orderId, @NotNull @PositiveOrZero Long version) { }
    @PostMapping("/read")
    public ApiResponse<Boolean> read(@Valid @RequestBody Single command) {
        service.read(command.category(), command.orderId(), command.version(), null);
        return ApiResponse.success(true);
    }
    public record Bulk(@NotNull Category category, @NotNull @Size(max=65536) @Pattern(regexp="[0-9]+:[0-9]+:(?:[0-9]+(?:,[0-9]+)*)?") String snapshot) { }
    @PostMapping("/read-category")
    public ApiResponse<Boolean> clear(@Valid @RequestBody Bulk command) {
        service.read(command.category(), null, 0, command.snapshot());
        return ApiResponse.success(true);
    }
}

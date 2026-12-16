package org.xaspire.WuhouCake.order.adapter.web;

import java.util.concurrent.RejectedExecutionException;
import jakarta.servlet.http.HttpServletRequest;
import java.util.UUID;
import org.springframework.http.*;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import org.xaspire.WuhouCake.identity.api.facade.IdentityFacade;
import static org.xaspire.WuhouCake.identity.api.facade.EmployeeAccess.Permission.ORDER_READ;

@RestController
@RequestMapping("/api/orders")
public final class OrderStreamController {
    public static final String READY = OrderStreamController.class.getName() + ".ready";
    private final OrderStreams streams;
    private final IdentityFacade identity;
    public OrderStreamController(OrderStreams streams, IdentityFacade identity) { this.streams = streams; this.identity = identity; }

    @GetMapping(value = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public ResponseEntity<SseEmitter> stream(@AuthenticationPrincipal Jwt jwt, HttpServletRequest request) {
        if (jwt == null) return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
        try {
            if (jwt.getSubject() == null || jwt.getClaimAsString("sid") == null || !(jwt.getClaim("ver") instanceof Number version))
                throw new IllegalArgumentException("Missing session claims");
            var accountId = UUID.fromString(jwt.getSubject()); var sessionId = UUID.fromString(jwt.getClaimAsString("sid"));
            return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Accel-Buffering", "no")
                    .body(streams.subscribe(accountId, version.longValue(), jwt.getExpiresAt(),
                            () -> identity.authenticate(accountId, sessionId, version.longValue()).access().allows(ORDER_READ),
                            ready -> request.setAttribute(READY, ready)));
        } catch (IllegalArgumentException failure) { return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build(); }
        catch (RejectedExecutionException failure) {
            boolean account = failure instanceof OrderStreams.CapacityException capacity
                    && capacity.reason == OrderStreams.Rejection.ACCOUNT_LIMIT;
            return ResponseEntity.status(account ? HttpStatus.TOO_MANY_REQUESTS : HttpStatus.SERVICE_UNAVAILABLE)
                    .cacheControl(CacheControl.noStore()).header(HttpHeaders.RETRY_AFTER, account ? "15" : "5").build();
        }
    }
}

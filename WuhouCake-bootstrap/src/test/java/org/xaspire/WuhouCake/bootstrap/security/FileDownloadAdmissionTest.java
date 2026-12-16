package org.xaspire.WuhouCake.bootstrap.security;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.io.IOException;
import java.nio.file.Path;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import static org.junit.jupiter.api.Assertions.*;

class FileDownloadAdmissionTest {
    private final SimpleMeterRegistry metrics = new SimpleMeterRegistry();

    @Test void exportsShareOneSlotAndDisconnectReleasesIt() throws Exception {
        var filter = new FileDownloadAdmissionFilter(new ObjectMapper(), metrics);
        assertThrows(IOException.class, () -> filter.doFilter(
                new MockHttpServletRequest("GET", "/api/admin/orders/export"), new MockHttpServletResponse(), (request, response) -> {
                    var busy = new MockHttpServletResponse();
                    filter.doFilter(new MockHttpServletRequest("POST", "/api/orders/exports/zip"), busy, (r, s) -> fail("second export admitted"));
                    assertEquals(503, busy.getStatus());
                    assertTrue(busy.getContentAsString().contains("EXPORT_BUSY"));
                    filter.doFilter(new MockHttpServletRequest("GET", "/api/orders/order"), new MockHttpServletResponse(), (r, s) -> s.getWriter().write("available"));
                    throw new IOException("Client disconnected");
                }));
        var next = new MockHttpServletResponse();
        filter.doFilter(new MockHttpServletRequest("POST", "/api/orders/order/exports/xlsx"), next, (r, s) -> s.getWriter().write("available"));
        assertEquals("available", next.getContentAsString());
        assertEquals(1, metrics.counter("wuhou.files.rejected", "kind", "export").count());
    }

    @Test void paymentExportRequiresFreeSpaceAndSharesTheReportSlot(@TempDir Path directory) throws Exception {
        String path = "/api/orders/workbench/payment-orders/export";
        long reservation = ScratchSpace.EXPORT_RESERVATION;
        var usable = new AtomicLong(reservation - 1);
        try (var scratch = new ScratchSpace(directory, reservation * 2, 0, false, metrics, usable::get)) {
            var filter = new FileDownloadAdmissionFilter(new ObjectMapper(), metrics, scratch);
            var low = new MockHttpServletResponse();
            filter.doFilter(new MockHttpServletRequest("GET", path), low, (r, s) -> fail("insufficient space"));
            assertEquals(503, low.getStatus());
            assertTrue(low.getContentAsString().contains("TEMP_STORAGE_UNAVAILABLE"));

            usable.set(reservation * 2);
            filter.doFilter(new MockHttpServletRequest("GET", path), new MockHttpServletResponse(), (r, s) -> {
                assertEquals(reservation, metrics.get("wuhou.temp.reserved.bytes").gauge().value());
                var busy = new MockHttpServletResponse();
                filter.doFilter(new MockHttpServletRequest("GET", "/api/admin/orders/export"), busy,
                        (request, response) -> fail("concurrent report admitted"));
                assertEquals(503, busy.getStatus());
                assertTrue(busy.getContentAsString().contains("EXPORT_BUSY"));
            });
            assertEquals(0, metrics.get("wuhou.temp.reserved.bytes").gauge().value());
            assertEquals(3, metrics.counter("wuhou.exports.requests").count());
            assertEquals(2, metrics.counter("wuhou.files.rejected", "kind", "export").count());
        }
    }

    @Test void submissionPreviewsShareImageSlotsWithoutBlockingWritesAndReleaseOnDisconnect() throws Exception {
        var filter = new FileDownloadAdmissionFilter(new ObjectMapper(), metrics);
        String customer = "/api/public/order-entries/token/items/item/images/image";
        String staff = "/api/customer-submissions/submission/items/item/images/image";
        assertThrows(IOException.class, () -> filter.doFilter(new MockHttpServletRequest("GET", customer),
                new MockHttpServletResponse(), (r, s) -> filter.doFilter(new MockHttpServletRequest("GET", staff),
                        new MockHttpServletResponse(), (request, response) -> {
                            for (String path : java.util.List.of(customer, staff, "/api/orders/order/images/image")) {
                                var busy = new MockHttpServletResponse();
                                filter.doFilter(new MockHttpServletRequest("GET", path), busy,
                                        (q, p) -> fail("third preview admitted"));
                                assertEquals(503, busy.getStatus());
                                assertEquals("2", busy.getHeader("Retry-After"));
                                assertTrue(busy.getContentAsString().contains("IMAGE_DOWNLOAD_BUSY"));
                            }
                            var upload = new MockHttpServletResponse();
                            filter.doFilter(new MockHttpServletRequest("POST", customer), upload, (q, p) -> p.getWriter().write("upload"));
                            assertEquals("upload", upload.getContentAsString());
                            throw new IOException("client disconnected");
                        })));
        assertEquals(0, metrics.get("wuhou.files.active").tag("kind", "image").gauge().value());
    }

    @Test void orderAndPackageImageDownloadsShareTwoSlots() throws Exception {
        var filter = new FileDownloadAdmissionFilter(new ObjectMapper(), metrics);
        filter.doFilter(new MockHttpServletRequest("GET", "/api/orders/order/images/first"), new MockHttpServletResponse(),
                (r, s) -> filter.doFilter(new MockHttpServletRequest("GET", "/api/order-packages/package/items/item/images/second"),
                        new MockHttpServletResponse(), (request, response) -> {
                            var busy = new MockHttpServletResponse();
                            filter.doFilter(new MockHttpServletRequest("HEAD", "/api/orders/order/images/third"), busy,
                                    (other, result) -> fail("third image download admitted"));
                            assertEquals(503, busy.getStatus());
                        }));
        assertEquals(1, metrics.counter("wuhou.files.rejected", "kind", "image").count());
    }
}

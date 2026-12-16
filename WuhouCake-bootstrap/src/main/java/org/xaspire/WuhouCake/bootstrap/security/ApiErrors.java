package org.xaspire.WuhouCake.bootstrap.security;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.DispatcherType;
import java.sql.SQLException;
import java.util.Arrays;
import java.util.stream.Collectors;
import org.slf4j.*;
import org.springframework.dao.DataAccessException;
import org.springframework.http.*;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.servlet.resource.NoResourceFoundException;
import org.springframework.web.util.DisconnectedClientHelper;
import org.xaspire.WuhouCake.identity.domain.model.valobj.IdentityFailure;
import org.xaspire.WuhouCake.order.adapter.web.OrderFileController.TransferTimeout;
import org.xaspire.WuhouCake.order.domain.model.valobj.OrderFailure;
import org.xaspire.WuhouCake.shared.response.ApiResponse;

@RestControllerAdvice
public class ApiErrors {
    private static final Logger LOG = LoggerFactory.getLogger(ApiErrors.class);
    private final io.micrometer.core.instrument.Counter exportTimeouts;
    public ApiErrors(io.micrometer.core.instrument.MeterRegistry metrics) {
        this.exportTimeouts = metrics.counter("wuhou.exports.timeouts");
    }
    @ExceptionHandler(OrderFailure.class)
    ResponseEntity<ApiResponse<Void>> order(OrderFailure failure) {
        if (failure.code().equals("EXPORT_TIMEOUT")) countExportTimeout();
        int status = switch (failure.code()) {
            case "ORDER_NOT_FOUND", "IMAGE_NOT_FOUND", "SUBMISSION_NOT_FOUND", "ENTRY_UNAVAILABLE", "PACKAGE_NOT_FOUND" -> 404;
            case "FORBIDDEN", "SUBMISSION_FORBIDDEN", "PACKAGE_FORBIDDEN", "ORDER_DELETED_FORBIDDEN" -> 403;
            case "IMAGE_TOO_LARGE", "IMAGE_BATCH_TOO_LARGE", "EXPORT_FILE_TOO_LARGE", "EXPORT_CONTENT_TOO_LARGE", "WORKBENCH_RESULT_TOO_LARGE" -> 413;
            case "IMAGE_PROCESSING_BUSY", "IMAGE_PROCESSING_TIMEOUT", "IMAGE_PROCESSING_UNAVAILABLE", "EXPORT_TIMEOUT" -> 503;
            case "UNSUPPORTED_IMAGE_FORMAT" -> 415;
            case "ORDER_PAYMENT_CLIENT_UPDATE_REQUIRED", "ORDER_QUOTE_INCOMPLETE", "ORDER_PAID_AMOUNT_LOCKED", "SUBMISSION_ITEM_ID_CONFLICT", "ITEM_ID_CONFLICT", "IMAGE_UPLOAD_REMOVED", "ORDER_DELETED", "PACKAGE_NAME_CONFLICT", "PACKAGE_CREATION_CONFLICT", "IDEMPOTENCY_KEY_CONFLICT", "CONCURRENT_MODIFICATION", "EXPORT_IMAGE_CHANGED", "INVALID_PRODUCTION_TRANSITION", "ORDER_NOT_EDITABLE",
                    "INVALID_FULFILLMENT_TRANSITION", "ORDER_NOT_CANCELLABLE", "ORDER_IMAGE_LIMIT_EXCEEDED", "ORDER_IMAGE_COUNT_EXCEEDED", "ORDER_IMAGE_STORAGE_EXCEEDED", "ORDER_ITEM_LIMIT_EXCEEDED", "DUPLICATE_REVIEW_REQUIRED", "ORDER_CREATE_CLIENT_UPDATE_REQUIRED", "SUBMISSION_ATTRIBUTION_REFRESH_REQUIRED", "SUBMISSION_NOT_PENDING", "OTHER_ITEMS_INCOMPLETE" -> 409;
            default -> 400;
        };
        String message = switch (failure.code()) {
            case "WORKBENCH_RESULT_TOO_LARGE" -> "当日订单内容较多，请刷新页面分批查看";
            case "ORDER_ADDRESS_TOO_LONG" -> "地址最多填写 2000 个字符";
            case "ORDER_ITEM_SPEC_TOO_LARGE" -> "当前商品规格过长，请精简后保存";
            case "ORDER_SPEC_TOO_LARGE" -> "订单内商品规格总量过大，请精简后保存";
            case "ORDER_FINISH_TOO_LATE" -> "出品时间须比取货时间至少提前 1 小时";
            case "ORDER_PAYMENT_CLIENT_UPDATE_REQUIRED" -> "该订单使用了多种支付方式，请刷新页面后更正";
            case "ORDER_QUOTE_INCOMPLETE" -> "请填写订单金额后再登记付款";
            case "ORDER_PAID_AMOUNT_LOCKED" -> "已登记付款，请先撤销付款登记再改价";
            case "ORDER_DELETED" -> "订单已删除，请先由店长恢复后再修改";
            case "ORDER_DELETED_FORBIDDEN" -> "当前岗位不能访问已删除订单";
            case "EXPORT_IMAGE_CHANGED" -> "导出期间图片已变化，请重新导出";
            case "EXPORT_TIMEOUT" -> "导出超时，请缩小导出范围后重试";
            case "EXPORT_LIMIT_EXCEEDED" -> "导出超过日期、订单或图片数量上限，请缩小筛选范围";
            case "EXPORT_FILE_TOO_LARGE" -> "导出文件过大，请缩小筛选范围或减少图片";
            case "EXPORT_CONTENT_TOO_LARGE" -> "导出正文或记录数过大，请缩小范围；单张订单请精简备注或规格";
            case "EXPORT_EMPTY" -> "筛选范围内没有订单";
            case "ORDER_IMAGE_LIMIT_EXCEEDED" -> "每个商品最多保留 5 张图片";
            case "ORDER_IMAGE_COUNT_EXCEEDED" -> "每个订单最多保留 40 张有效图片，请移除误传图片后重试";
            case "ORDER_IMAGE_STORAGE_EXCEEDED" -> "订单图片存储上限为 32 MiB，已移除图片仍占用容量";
            case "ORDER_ITEM_LIMIT_EXCEEDED" -> "每个订单最多记录 100 个商品项，包含已移除商品";
            case "IMAGE_ITEM_REQUIRED" -> "请选择图片对应的商品";
            case "ITEM_ID_CONFLICT" -> "商品标识已被使用，请重新打开录单草稿";
            case "IMAGE_UPLOAD_REMOVED" -> "该图片已被移除，请核对后重新选择图片";
            case "IMAGE_DIMENSIONS_EXCEEDED" -> "图片边长或总像素超过上限";
            case "UNSUPPORTED_IMAGE_FORMAT" -> "仅支持 JPEG 和 PNG 图片";
            case "INVALID_IMAGE" -> "图片为空或内容损坏";
            case "IMAGE_TOO_LARGE" -> "单张图片不得超过 5 MiB";
            case "IMAGE_BATCH_TOO_LARGE" -> "本次图片数量或总大小超过上限，请减少图片后重试";
            case "IMAGE_PROCESSING_BUSY" -> "图片正在处理中，请稍后重试";
            case "IMAGE_PROCESSING_TIMEOUT" -> "图片处理超时，请换用较小图片后重试";
            case "IMAGE_PROCESSING_UNAVAILABLE" -> "图片处理暂不可用，请稍后重试";
            default -> failure.code();
        };
        String code = failure.code().equals("ORDER_PAYMENT_CLIENT_UPDATE_REQUIRED")
                ? "ORDER_CREATE_CLIENT_UPDATE_REQUIRED" : failure.code();
        return response(status, code, message);
    }
    @ExceptionHandler(TransferTimeout.class)
    ResponseEntity<ApiResponse<Void>> exportTransferTimeout(HttpServletRequest request, HttpServletResponse response) {
        countExportTimeout();
        LOG.warn("export_transfer_timeout requestId={}", request.getAttribute("wuhoucake.requestId"));
        if (response.isCommitted()) return null;
        response.reset();
        var requestId = request.getAttribute("wuhoucake.requestId");
        if (requestId != null) response.setHeader("X-Request-ID", requestId.toString());
        return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).cacheControl(CacheControl.noStore())
                .contentType(MediaType.APPLICATION_JSON).body(ApiResponse.failure("EXPORT_TIMEOUT", "导出传输超时，请重试"));
    }
    private void countExportTimeout() {
        try { exportTimeouts.increment(); }
        catch (RuntimeException failure) { LOG.warn("Could not record export timeout metric", failure); }
    }
    @ExceptionHandler(IdentityFailure.class)
    ResponseEntity<ApiResponse<Void>> domain(IdentityFailure failure) {
        if ("LOGIN_BUSY".equals(failure.code())) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).cacheControl(CacheControl.noStore())
                    .header(HttpHeaders.RETRY_AFTER, "1").body(ApiResponse.failure("LOGIN_BUSY", "登录请求较多，请稍后重试"));
        }
        if ("LOGIN_THROTTLED".equals(failure.code())) {
            return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS).cacheControl(CacheControl.noStore())
                    .header(HttpHeaders.RETRY_AFTER, Integer.toString(Math.max(1, failure.retryAfter())))
                    .body(ApiResponse.failure(failure.code(), "登录尝试次数过多，请稍后重试"));
        }
        int status = switch (failure.code()) {
            case "AUTHENTICATION_FAILED" -> 401;
            case "FORBIDDEN", "SELF_ARCHIVE_FORBIDDEN", "PASSWORD_CHANGE_REQUIRED" -> 403;
            case "NOT_FOUND" -> 404;
            case "EMPLOYEE_NUMBER_CONFLICT", "LAST_ADMINISTRATOR", "CONCURRENT_MODIFICATION", "ADMINISTRATOR_ALREADY_INITIALIZED", "ACCOUNT_ARCHIVED", "SESSION_CHANGED" -> 409;
            default -> 400;
        };
        return response(status, failure.code());
    }
    @ExceptionHandler({IllegalArgumentException.class, MethodArgumentNotValidException.class, HttpMessageNotReadableException.class, MethodArgumentTypeMismatchException.class,
            org.springframework.web.bind.UnsatisfiedServletRequestParameterException.class,
            org.springframework.web.multipart.support.MissingServletRequestPartException.class,
            org.springframework.web.bind.MissingServletRequestParameterException.class, org.springframework.web.bind.MissingRequestHeaderException.class})
    ResponseEntity<ApiResponse<Void>> validation(Exception failure) { return response(400, "VALIDATION_FAILED"); }
    @ExceptionHandler(org.springframework.web.multipart.MaxUploadSizeExceededException.class)
    ResponseEntity<ApiResponse<Void>> uploadSize(Exception failure) { return response(413, "IMAGE_TOO_LARGE"); }
    @ExceptionHandler(org.springframework.security.access.AccessDeniedException.class)
    ResponseEntity<ApiResponse<Void>> forbidden(org.springframework.security.access.AccessDeniedException failure) { return response(403, "FORBIDDEN"); }
    @ExceptionHandler({DataAccessException.class, org.springframework.transaction.CannotCreateTransactionException.class,
            org.springframework.transaction.TransactionTimedOutException.class})
    ResponseEntity<ApiResponse<Void>> unavailable(Exception failure, HttpServletRequest request) {
        logFailure(request, failure);
        return response(503, "SERVICE_UNAVAILABLE");
    }

    @ExceptionHandler(org.springframework.web.multipart.MultipartException.class)
    ResponseEntity<ApiResponse<Void>> multipart(Exception failure) { return response(400, "VALIDATION_FAILED"); }
    @ExceptionHandler(NoResourceFoundException.class)
    ResponseEntity<ApiResponse<Void>> missing(NoResourceFoundException failure) { return response(404, "NOT_FOUND"); }
    @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
    ResponseEntity<ApiResponse<Void>> method(HttpRequestMethodNotSupportedException failure) { return response(405, "METHOD_NOT_ALLOWED"); }
    @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
    ResponseEntity<ApiResponse<Void>> media(HttpMediaTypeNotSupportedException failure) { return response(415, "UNSUPPORTED_MEDIA_TYPE"); }
    @ExceptionHandler(Exception.class)
    ResponseEntity<ApiResponse<Void>> unexpected(Exception failure, HttpServletRequest request, HttpServletResponse response) {
        if ((request.isAsyncStarted() || request.getDispatcherType() == DispatcherType.ASYNC || response.isCommitted())
                && DisconnectedClientHelper.isClientDisconnectedException(failure)) {
            logDisconnect(request, failure);
            return null;
        }
        logFailure(request, failure);
        // An already committed response cannot be replaced with a JSON error body.
        if (response.isCommitted()) return null;
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).cacheControl(CacheControl.noStore()).contentType(MediaType.APPLICATION_JSON)
                .body(ApiResponse.failure("INTERNAL_ERROR", "INTERNAL_ERROR"));
    }
    public static void logStreamFailure(HttpServletRequest request, Exception failure) {
        if (DisconnectedClientHelper.isClientDisconnectedException(failure)) logDisconnect(request, failure);
        else logFailure(request, failure);
    }
    private static void logDisconnect(HttpServletRequest request, Exception failure) {
        LOG.debug("request_disconnected requestId={} failureType={}", request.getAttribute("wuhoucake.requestId"), failure.getClass().getSimpleName());
    }
    private static void logFailure(HttpServletRequest request, Exception failure) {
        var causes = new StringBuilder();
        for (Throwable cause = failure; cause != null && causes.length() < 4096; cause = cause.getCause()) {
            if (!causes.isEmpty()) causes.append(" <- ");
            causes.append(cause.getClass().getName());
            if (cause instanceof SQLException sql && sql.getSQLState() != null && sql.getSQLState().matches("[0-9A-Z]{5}"))
                causes.append(" SQLSTATE=").append(sql.getSQLState());
            causes.append(" at ").append(Arrays.stream(cause.getStackTrace()).limit(5)
                    .map(frame -> frame.getClassName() + "." + frame.getMethodName() + ":" + frame.getLineNumber())
                    .collect(Collectors.joining(", ")));
        }
        LOG.error("request_failed requestId={} causes={}", request.getAttribute("wuhoucake.requestId"), causes);
    }
    private static ResponseEntity<ApiResponse<Void>> response(int status, String code) {
        return response(status, code, code);
    }
    private static ResponseEntity<ApiResponse<Void>> response(int status, String code, String message) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore()).body(ApiResponse.failure(code, message));
    }
}

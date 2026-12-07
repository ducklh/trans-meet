package io.transmeet.exception;

import io.transmeet.service.*;

import io.transmeet.entity.*;
import io.transmeet.repository.*;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.multipart.MaxUploadSizeExceededException;

@RestControllerAdvice
public class ApiExceptionHandler {
    private static final Logger log = LoggerFactory.getLogger(ApiExceptionHandler.class);

    @ExceptionHandler(ApiException.class)
    ResponseEntity<Map<String, Object>> handleApiException(ApiException exception, HttpServletRequest request) {
        return ResponseEntity.status(exception.status()).body(Map.of(
                "error", Map.of(
                        "code", exception.code(),
                        "message", exception.getMessage(),
                        "requestId", requestId(request)
                )
        ));
    }

    @ExceptionHandler({MethodArgumentNotValidException.class, MaxUploadSizeExceededException.class})
    ResponseEntity<Map<String, Object>> handleInvalidInput(Exception exception, HttpServletRequest request) {
        return error(HttpStatus.BAD_REQUEST, "INVALID_INPUT", "Request input is invalid.", request);
    }

    @ExceptionHandler(Exception.class)
    ResponseEntity<Map<String, Object>> handleUnexpected(Exception exception, HttpServletRequest request) {
        log.error("Request {} failed", requestId(request), exception);
        return error(HttpStatus.INTERNAL_SERVER_ERROR, "INTERNAL", "An unexpected error occurred.", request);
    }

    private ResponseEntity<Map<String, Object>> error(
            HttpStatus status, String code, String message, HttpServletRequest request) {
        return ResponseEntity.status(status).body(Map.of(
                "error", Map.of("code", code, "message", message, "requestId", requestId(request))
        ));
    }

    static String requestId(HttpServletRequest request) {
        Object existing = request.getAttribute("requestId");
        if (existing instanceof String value) return value;
        String id = UUID.randomUUID().toString();
        request.setAttribute("requestId", id);
        return id;
    }
}

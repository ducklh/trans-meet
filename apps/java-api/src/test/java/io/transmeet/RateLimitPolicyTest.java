package io.transmeet;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.stream.Stream;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

class RateLimitPolicyTest {
    @ParameterizedTest
    @MethodSource("requestPolicies")
    void selectsTheConfiguredPolicy(String path, String method, int maxRequests, long windowMillis) {
        RedisRateLimitInterceptor.RateLimitPolicy policy =
                RedisRateLimitInterceptor.policyFor(path, method);

        assertEquals(maxRequests, policy.maxRequests());
        assertEquals(windowMillis, policy.windowMillis());
    }

    private static Stream<Arguments> requestPolicies() {
        return Stream.of(
                Arguments.of("/api/v1/auth/register", "POST", 20, 900_000L),
                Arguments.of("/api/v1/auth/login", "POST", 20, 900_000L),
                Arguments.of("/api/v1/auth/forgot-password", "POST", 20, 900_000L),
                Arguments.of("/api/v1/auth/reset-password", "POST", 20, 900_000L),
                Arguments.of("/api/v1/auth/verify-email", "POST", 20, 900_000L),
                Arguments.of("/api/v1/translations", "POST", 60, 60_000L),
                Arguments.of("/api/v1/rooms/{id}/chat", "POST", 30, 60_000L),
                Arguments.of("/api/v1/documents/{id}/complete-upload", "POST", 20, 900_000L),
                Arguments.of("/api/v1/rooms/{id}/join", "POST", 20, 900_000L),
                Arguments.of("/api/v1/users/me", "GET", 240, 60_000L),
                Arguments.of("/api/v1/internal/agent/rooms/{id}", "GET", 600, 60_000L)
        );
    }
}

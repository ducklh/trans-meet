package io.transmeet;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.stream.Stream;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

class RateLimitPolicyTest {
    @ParameterizedTest
    @MethodSource("requestPolicies")
    void selectsTheConfiguredPolicy(String path, int maxRequests, long windowMillis) {
        RedisRateLimitInterceptor.RateLimitPolicy policy = RedisRateLimitInterceptor.policyFor(path)
                .orElseThrow();

        assertEquals(maxRequests, policy.maxRequests());
        assertEquals(windowMillis, policy.windowMillis());
    }

    @ParameterizedTest
    @MethodSource("unlimitedPaths")
    void leavesNonAuthEndpointsUnlimited(String path) {
        assertTrue(RedisRateLimitInterceptor.policyFor(path).isEmpty());
    }

    private static Stream<Arguments> requestPolicies() {
        return Stream.of(
                Arguments.of("/api/v1/auth/register", 20, 900_000L),
                Arguments.of("/api/v1/auth/login", 20, 900_000L),
                Arguments.of("/api/v1/auth/forgot-password", 20, 900_000L),
                Arguments.of("/api/v1/auth/reset-password", 20, 900_000L),
                Arguments.of("/api/v1/auth/verify-email", 20, 900_000L),
                Arguments.of("/api/v1/auth/account", 20, 900_000L)
        );
    }

    private static Stream<Arguments> unlimitedPaths() {
        return Stream.of(
                Arguments.of("/api/v1/translations"),
                Arguments.of("/api/v1/rooms/{id}/chat"),
                Arguments.of("/api/v1/rooms/{id}/pending"),
                Arguments.of("/api/v1/documents/{id}"),
                Arguments.of("/api/v1/users/me"),
                Arguments.of("/api/v1/internal/agent/rooms/{id}")
        );
    }
}

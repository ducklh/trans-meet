package io.transmeet.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Assumptions;
import org.springframework.data.redis.connection.RedisStandaloneConfiguration;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

class RedisAuthSessionStoreTest {
    @Test
    void resolvesSessionFromTokenIndexAndPreservesExpiryState() throws Exception {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        @SuppressWarnings("unchecked")
        ValueOperations<String, String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);

        AuthSession expected = new AuthSession();
        expected.id = "session-1";
        expected.userId = "user-1";
        expected.tokenHash = "hashed-token";
        expected.createdAt = LocalDateTime.parse("2026-12-10T12:00:00");
        expected.idleExpires = LocalDateTime.parse("2026-12-10T14:00:00");
        expected.expiresAt = LocalDateTime.parse("2026-12-10T23:00:00");
        when(values.get("auth:{sessions}:token:hashed-token")).thenReturn(expected.id);
        when(values.get("auth:{sessions}:session:session-1"))
                .thenReturn(new ObjectMapper().findAndRegisterModules().writeValueAsString(expected));

        AuthSessionStore store = new RedisAuthSessionStore(redis, new ObjectMapper().findAndRegisterModules());

        AuthSession actual = store.findByTokenHash(expected.tokenHash).orElseThrow();

        assertEquals(expected.id, actual.id);
        assertEquals(expected.userId, actual.userId);
        assertEquals(expected.idleExpires, actual.idleExpires);
        assertEquals(expected.expiresAt, actual.expiresAt);
    }

    @Test
    void storesAndRevokesSessionsInRedisWhenTestServerIsConfigured() {
        String host = System.getenv("REDIS_TEST_HOST");
        Assumptions.assumeTrue(host != null && !host.isBlank(), "Set REDIS_TEST_HOST to run the Redis integration check.");
        int port = Integer.parseInt(System.getenv().getOrDefault("REDIS_TEST_PORT", "6379"));
        LettuceConnectionFactory factory = new LettuceConnectionFactory(
                new RedisStandaloneConfiguration(host, port));
        factory.afterPropertiesSet();
        try {
            StringRedisTemplate redis = new StringRedisTemplate(factory);
            redis.afterPropertiesSet();
            RedisAuthSessionStore store = new RedisAuthSessionStore(
                    redis, new ObjectMapper().findAndRegisterModules());
            LocalDateTime now = AuthService.utcNow();
            AuthSession session = new AuthSession();
            session.id = UUID.randomUUID().toString();
            session.userId = UUID.randomUUID().toString();
            session.tokenHash = AuthService.hash(UUID.randomUUID().toString());
            session.csrfHash = AuthService.hash(UUID.randomUUID().toString());
            session.createdAt = now;
            session.lastSeenAt = now;
            session.idleExpires = now.plusMinutes(5);
            session.expiresAt = now.plusHours(1);

            store.save(session);
            assertEquals(session.id, store.findByTokenHash(session.tokenHash).orElseThrow().id);
            assertEquals(1, store.countByRevokedAtIsNullAndExpiresAtAfter(now));

            session.revokedAt = AuthService.utcNow();
            store.save(session);
            assertFalse(store.findByTokenHash(session.tokenHash).isPresent());
            assertEquals(0, store.countByRevokedAtIsNullAndExpiresAtAfter(now));
        } finally {
            factory.destroy();
        }
    }
}

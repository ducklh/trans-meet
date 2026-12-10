package io.transmeet.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Repository;

@Repository
public class RedisAuthSessionStore implements AuthSessionStore {
    private static final String KEY_PREFIX = "auth:{sessions}:";
    private static final String ACTIVE_SESSIONS_KEY = KEY_PREFIX + "active";
    private static final DefaultRedisScript<Long> SAVE_SESSION = new DefaultRedisScript<>("""
            redis.call('ZREMRANGEBYSCORE', KEYS[4], '-inf', ARGV[6])
            if ARGV[7] == '1' then
              redis.call('DEL', KEYS[1], KEYS[2])
              redis.call('ZREM', KEYS[3], ARGV[1])
              redis.call('ZREM', KEYS[4], ARGV[1])
              if redis.call('ZCARD', KEYS[3]) == 0 then redis.call('DEL', KEYS[3]) end
              return 1
            end
            redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
            redis.call('SET', KEYS[2], ARGV[1], 'PX', ARGV[3])
            redis.call('ZADD', KEYS[3], ARGV[4], ARGV[1])
            redis.call('ZADD', KEYS[4], ARGV[4], ARGV[1])
            local currentTtl = redis.call('PTTL', KEYS[3])
            local requiredTtl = tonumber(ARGV[5]) - tonumber(ARGV[6])
            if currentTtl < requiredTtl then redis.call('PEXPIRE', KEYS[3], requiredTtl) end
            return 1
            """, Long.class);

    private final StringRedisTemplate redis;
    private final ObjectMapper objectMapper;

    public RedisAuthSessionStore(StringRedisTemplate redis, ObjectMapper objectMapper) {
        this.redis = redis;
        this.objectMapper = objectMapper;
    }

    @Override
    public Optional<AuthSession> findById(String id) {
        String encoded = redis.opsForValue().get(sessionKey(id));
        return encoded == null ? Optional.empty() : Optional.of(decode(encoded));
    }

    @Override
    public Optional<AuthSession> findByTokenHash(String tokenHash) {
        String id = redis.opsForValue().get(tokenKey(tokenHash));
        return id == null ? Optional.empty() : findById(id);
    }

    @Override
    public List<AuthSession> findByUserIdAndRevokedAtIsNullAndExpiresAtAfter(String userId, LocalDateTime now) {
        double nowMillis = epochMillis(now);
        String userKey = userKey(userId);
        Set<String> ids = redis.opsForZSet().rangeByScore(userKey, nowMillis + 1, Double.POSITIVE_INFINITY);
        if (ids == null || ids.isEmpty()) return List.of();

        List<AuthSession> active = new ArrayList<>();
        for (String id : ids) {
            findById(id)
                    .filter(session -> session.userId.equals(userId)
                            && session.revokedAt == null
                            && session.expiresAt.isAfter(now))
                    .ifPresent(active::add);
        }
        return active;
    }

    @Override
    public long countByRevokedAtIsNullAndExpiresAtAfter(LocalDateTime now) {
        double nowMillis = epochMillis(now);
        redis.opsForZSet().removeRangeByScore(ACTIVE_SESSIONS_KEY, Double.NEGATIVE_INFINITY, nowMillis);
        Long count = redis.opsForZSet().count(ACTIVE_SESSIONS_KEY, nowMillis + 1, Double.POSITIVE_INFINITY);
        if (count == null) throw new IllegalStateException("Could not count active Redis auth sessions.");
        return count;
    }

    @Override
    public AuthSession save(AuthSession session) {
        LocalDateTime now = AuthService.utcNow();
        long ttlMillis = Duration.between(now, AuthService.min(session.idleExpires, session.expiresAt)).toMillis();
        boolean expired = ttlMillis <= 0;
        boolean revoked = session.revokedAt != null || expired;
        long expiresAtMillis = epochMillis(session.expiresAt);
        long nowMillis = epochMillis(now);
        String encoded = revoked ? "" : encode(session);
        Long result = redis.execute(
                SAVE_SESSION,
                List.of(sessionKey(session.id), tokenKey(session.tokenHash),
                        userKey(session.userId), ACTIVE_SESSIONS_KEY),
                session.id,
                encoded,
                Long.toString(Math.max(1, ttlMillis)),
                Long.toString(expiresAtMillis),
                Long.toString(expiresAtMillis),
                Long.toString(nowMillis),
                revoked ? "1" : "0");
        if (result == null || result != 1L) {
            throw new IllegalStateException("Could not persist auth session to Redis.");
        }
        return session;
    }

    @Override
    public List<AuthSession> saveAll(Iterable<AuthSession> sessions) {
        List<AuthSession> saved = new ArrayList<>();
        for (AuthSession session : sessions) saved.add(save(session));
        return saved;
    }

    @Scheduled(fixedDelay = 3_600_000, initialDelay = 60_000)
    void cleanupExpiredSessionIndex() {
        redis.opsForZSet().removeRangeByScore(
                ACTIVE_SESSIONS_KEY, Double.NEGATIVE_INFINITY, epochMillis(AuthService.utcNow()));
    }

    private AuthSession decode(String encoded) {
        try {
            return objectMapper.readValue(encoded, AuthSession.class);
        } catch (JsonProcessingException exception) {
            throw new IllegalStateException("Could not read auth session from Redis.", exception);
        }
    }

    private String encode(AuthSession session) {
        try {
            return objectMapper.writeValueAsString(session);
        } catch (JsonProcessingException exception) {
            throw new IllegalStateException("Could not serialize auth session for Redis.", exception);
        }
    }

    private static String sessionKey(String id) {
        return KEY_PREFIX + "session:" + id;
    }

    private static String tokenKey(String tokenHash) {
        return KEY_PREFIX + "token:" + tokenHash;
    }

    private static String userKey(String userId) {
        return KEY_PREFIX + "user:" + userId;
    }

    private static long epochMillis(LocalDateTime value) {
        return value.toInstant(ZoneOffset.UTC).toEpochMilli();
    }
}

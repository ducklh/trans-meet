package io.transmeet.service;

import java.sql.Connection;
import javax.sql.DataSource;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;

@Service
public class HealthService {
    private static final org.slf4j.Logger logger = org.slf4j.LoggerFactory.getLogger(HealthService.class);
    private final DataSource dataSource;
    private final RedisConnectionFactory redisConnectionFactory;

    public HealthService(DataSource dataSource, RedisConnectionFactory redisConnectionFactory) {
        this.dataSource = dataSource;
        this.redisConnectionFactory = redisConnectionFactory;
    }

    public HealthResponse live() {
        return new HealthResponse("ok");
    }

    public ResponseEntity<HealthResponse> ready() {
        try (Connection connection = dataSource.getConnection()) {
            if (!connection.isValid(2)) throw new IllegalStateException("PostgreSQL connection is not valid.");
            try (var redis = redisConnectionFactory.getConnection()) {
                if (!"PONG".equalsIgnoreCase(redis.ping())) {
                    throw new IllegalStateException("Redis did not respond to PING.");
                }
            }
            return ResponseEntity.ok(new HealthResponse("ok"));
        } catch (Exception exception) {
            logger.error("API readiness check failed.", exception);
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(new HealthResponse("not_ready"));
        }
    }

    public record HealthResponse(String status) {}
}

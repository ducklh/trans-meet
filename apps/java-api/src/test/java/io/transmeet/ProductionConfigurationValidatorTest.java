package io.transmeet;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.transmeet.config.TransMeetProperties;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

class ProductionConfigurationValidatorTest {
    @Test
    void acceptsRedisHostForAwsProfileWithoutRedisUrl() {
        MockEnvironment environment = productionEnvironment();
        environment.setProperty("REDIS_HOST", "cache.example");

        assertDoesNotThrow(() -> new ProductionConfigurationValidator(environment, properties()));
    }

    @Test
    void rejectsProductionConfigurationWithoutRedisEndpoint() {
        MockEnvironment environment = productionEnvironment();

        IllegalStateException error = assertThrows(
                IllegalStateException.class,
                () -> new ProductionConfigurationValidator(environment, properties()));

        assertTrue(error.getMessage().contains("REDIS_URL or REDIS_HOST is required"));
    }

    private MockEnvironment productionEnvironment() {
        return new MockEnvironment()
                .withProperty("NODE_ENV", "production")
                .withProperty("APP_BASE_URL", "https://app.example")
                .withProperty("ADMIN_BASE_URL", "https://admin.example")
                .withProperty("SPRING_DATASOURCE_URL", "jdbc:mysql://aurora.example:3306/transmeet")
                .withProperty("SPRING_DATASOURCE_USERNAME", "transmeet")
                .withProperty("SPRING_DATASOURCE_PASSWORD", "strong-db-passphrase-2026")
                .withProperty("LIVEKIT_INTERNAL_URL", "http://livekit:7880")
                .withProperty("LIVEKIT_URL", "wss://chat.example")
                .withProperty("LIVEKIT_API_KEY", "unique-livekit-key")
                .withProperty("LIVEKIT_API_SECRET", "unique-signing-credential")
                .withProperty("SMTP_HOST", "smtp.example");
    }

    private TransMeetProperties properties() {
        return new TransMeetProperties(
                "https://app.example",
                "https://admin.example",
                true,
                "transmeet",
                12,
                2,
                new TransMeetProperties.LiveKit(
                        "http://livekit:7880", "wss://chat.example", "unique-livekit-key",
                        "unique-signing-credential"),
                null,
                null,
                "",
                "",
                "");
    }
}

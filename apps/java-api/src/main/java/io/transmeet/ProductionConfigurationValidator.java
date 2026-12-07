package io.transmeet;

import io.transmeet.service.*;

import io.transmeet.entity.*;
import io.transmeet.repository.*;

import io.transmeet.config.TransMeetProperties;
import java.net.URI;
import java.util.List;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

@Component
class ProductionConfigurationValidator {
    private static final List<String> REQUIRED = List.of(
            "APP_BASE_URL",
            "ADMIN_BASE_URL",
            "SPRING_DATASOURCE_URL",
            "SPRING_DATASOURCE_USERNAME",
            "SPRING_DATASOURCE_PASSWORD",
            "REDIS_URL",
            "MINIO_ENDPOINT",
            "MINIO_PUBLIC_ENDPOINT",
            "MINIO_ACCESS_KEY",
            "MINIO_SECRET_KEY",
            "LIVEKIT_INTERNAL_URL",
            "LIVEKIT_URL",
            "LIVEKIT_API_KEY",
            "LIVEKIT_API_SECRET",
            "SMTP_HOST",
            "INTERNAL_API_TOKEN");
    private static final List<String> PLACEHOLDERS = List.of("local-only", "localhost", "devkey", "secret");

    ProductionConfigurationValidator(Environment environment, TransMeetProperties properties) {
        if (!"production".equalsIgnoreCase(environment.getProperty("NODE_ENV", ""))) return;
        List<String> missing = REQUIRED.stream()
                .filter(name -> environment.getProperty(name) == null || environment.getProperty(name).isBlank())
                .toList();
        List<String> weak = REQUIRED.stream()
                .filter(name -> {
                    String value = environment.getProperty(name, "").toLowerCase();
                    return PLACEHOLDERS.stream().anyMatch(value::contains);
                })
                .toList();
        boolean secureAppUrl = isHttps(properties.appBaseUrl());
        boolean secureAdminUrl = isHttps(properties.adminBaseUrl());
        boolean secureCookie = properties.cookieSecure() || secureAppUrl;
        boolean securePublicServices = isHttps(properties.minio().publicEndpoint())
                && isWss(properties.livekit().publicUrl());
        boolean strongInternalToken = properties.internalToken() != null
                && properties.internalToken().length() >= 32
                && PLACEHOLDERS.stream().noneMatch(properties.internalToken().toLowerCase()::contains);
        if (!missing.isEmpty() || !weak.isEmpty() || !secureAppUrl || !secureAdminUrl || !secureCookie
                || !securePublicServices || !strongInternalToken) {
            throw new IllegalStateException("Invalid production configuration. Missing: "
                    + (missing.isEmpty() ? "none" : String.join(", ", missing))
                    + "; unsafe: " + (weak.isEmpty() ? "none" : String.join(", ", weak))
                    + "; HTTPS URLs, secure cookies, and a unique internal API token are required.");
        }
    }

    private boolean isHttps(String value) {
        try {
            return "https".equalsIgnoreCase(URI.create(value).getScheme());
        } catch (IllegalArgumentException exception) {
            return false;
        }
    }

    private boolean isWss(String value) {
        try {
            return "wss".equalsIgnoreCase(URI.create(value).getScheme());
        } catch (IllegalArgumentException exception) {
            return false;
        }
    }
}

package io.transmeet;

import io.transmeet.service.*;

import io.transmeet.entity.*;
import io.transmeet.repository.*;

import io.transmeet.config.TransMeetProperties;
import java.net.URI;
import java.util.ArrayList;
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
            "LIVEKIT_INTERNAL_URL",
            "LIVEKIT_URL",
            "LIVEKIT_API_KEY",
            "LIVEKIT_API_SECRET",
            "SMTP_HOST");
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
        boolean redisConfigured = hasValue(environment, "REDIS_URL") || hasValue(environment, "REDIS_HOST");
        boolean secureAppUrl = isHttps(properties.appBaseUrl());
        boolean secureAdminUrl = isHttps(properties.adminBaseUrl());
        boolean secureCookie = properties.cookieSecure() || secureAppUrl;
        boolean securePublicServices = isWss(properties.livekit().publicUrl());
        if (!missing.isEmpty() || !weak.isEmpty() || !redisConfigured || !secureAppUrl || !secureAdminUrl || !secureCookie
                || !securePublicServices) {
            List<String> problems = new ArrayList<>();
            if (!missing.isEmpty()) problems.add("missing: " + String.join(", ", missing));
            if (!redisConfigured) problems.add("REDIS_URL or REDIS_HOST is required");
            if (!weak.isEmpty()) problems.add("unsafe placeholders: " + String.join(", ", weak));
            if (!secureAppUrl || !secureAdminUrl || !secureCookie || !securePublicServices) {
                problems.add("HTTPS URLs, secure cookies, and a public WSS URL are required");
            }
            throw new IllegalStateException("Invalid production configuration: " + String.join("; ", problems));
        }
    }

    private boolean hasValue(Environment environment, String name) {
        String value = environment.getProperty(name);
        return value != null && !value.isBlank();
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

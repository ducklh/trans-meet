package io.transmeet.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "transmeet")
public record TransMeetProperties(
        String appBaseUrl,
        String adminBaseUrl,
        boolean cookieSecure,
        String cookieName,
        int sessionHours,
        int idleHours,
        LiveKit livekit,
        Translation translation,
        Codespaces codespaces,
        String trustedProxyCidrs,
        String bootstrapAdminEmail,
        String bootstrapAdminPassword
) {
    public record LiveKit(String internalUrl, String publicUrl, String apiKey, String apiSecret) {}
    public record Translation(
            String provider, String glossary, String geminiApiKey, String geminiModel, String geminiSttModel,
            String googleApiKey, String googleModel, String googleAppsScriptUrl,
            String googleAppsScriptToken, int maxInputCharacters
    ) {}
    public record Codespaces(String name, String domain) {}
}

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
        Minio minio,
        LiveKit livekit,
        Documents documents,
        Translation translation,
        Codespaces codespaces,
        String internalToken,
        String trustedProxyCidrs,
        String bootstrapAdminEmail,
        String bootstrapAdminPassword
) {
    public record Minio(String endpoint, String publicEndpoint, String accessKey, String secretKey, String bucket) {}
    public record LiveKit(String internalUrl, String publicUrl, String apiKey, String apiSecret, String agentName) {}
    public record Documents(
            String parserUrl,
            String translatorUrl,
            String clamavHost,
            int clamavPort,
            int queueConcurrency
    ) {}
    public record Translation(
            String provider, String glossary, String geminiApiKey, String geminiModel,
            String googleApiKey, String googleModel, String googleAppsScriptUrl,
            String googleAppsScriptToken, int maxInputCharacters
    ) {}
    public record Codespaces(String name, String domain) {}
}

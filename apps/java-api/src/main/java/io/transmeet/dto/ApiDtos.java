package io.transmeet.dto;

import java.util.List;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.Size;

public final class ApiDtos {
    private ApiDtos() {}

    public static record RegisterRequest(@Email @Size(max = 254) String email, @Size(min = 12, max = 128) String password) {}

    public static record LoginRequest(String email, String password) {}

    public static record TokenRequest(String token) {}

    public static record ResetPasswordRequest(String token, String password) {}

    public static record PreferenceRequest(String preferredLanguage) {}

    public static record CreateRoomRequest(
            String name, String password, Boolean lobbyEnabled, String sourceLanguage, String targetLanguage) {}

    public static record JoinRoomRequest(String code, String password, String inviteToken) {}

    public static record RoomNameRequest(@Size(min = 1, max = 100) String name) {}

    public static record RealtimeRequest(Boolean enabled) {}

    public static record RoomPreferencesRequest(
            Boolean sttConsent, Boolean systemAudioConsent, Boolean receiveCaptions,
            String sourceLanguage, String targetLanguage, Boolean noiseFilterEnabled) {}

    public static record ApproveMemberRequest(String userId, String action) {}

    public static record LockRoomRequest(Boolean locked) {}

    public static record KickMemberRequest(String userId) {}

    public static record ChatSendRequest(String text, String sourceLanguage) {}

    public static record AgentSpeechChatRequest(
            String livekitIdentity, String utteranceId, String text, String audioSource) {}

    public static record CreateDocumentRequest(String filename, String targetLanguage, String sourceLanguage) {}

    public static record TranslateRequest(String text, String sourceLanguage, String targetLanguage, Boolean saveHistory) {}

    public static record AgentMemberState(
            String livekitIdentity,
            String userId,
            boolean sttConsent,
            boolean systemAudioConsent,
            boolean noiseFilterEnabled,
            String sourceLanguage,
            String targetLanguage) {}

    public static record AgentRoomState(boolean active, List<AgentMemberState> members) {}

    public static record CsrfResponse(String csrfToken) {}
    public static record MessageResponse(String message) {}
    public static record UserResponseDto(String id, String email, boolean emailVerified, String preferredLanguage) {}
    public static record LoginResponse(UserResponseDto user, String csrfToken) {}
    public static record UserResponse(UserResponseDto user) {}
    public static record PreferenceResponse(String preferredLanguage) {}
    public static record SessionResponse(
            String id, String createdAt, String lastSeenAt, String expiresAt, boolean isCurrent) {}
    public static record SessionsResponse(List<SessionResponse> sessions) {}
    public static record OkResponse(boolean ok) {}
    public static record CreateDocumentResponse(
            String id, String status, String uploadUrl, java.util.Map<String, String> uploadFields,
            String objectKey, int maxBytes) {}
    public static record DocumentQueuedResponse(String id, String status) {}
    public static record DocumentStatusResponse(
            String id, String filename, String status, int progress, String errorCode,
            String createdAt, String targetLanguage) {}
    public static record DocumentResultResponse(String downloadUrl, int expiresIn) {}
    public static record TranslationCapabilitiesResponse(
            String provider, List<java.util.Map<String, String>> sourceLanguages,
            List<java.util.Map<String, String>> targetLanguages, boolean autoDetect, int maxInputCharacters) {}
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
    public static record TranslationResponse(
            String translatedText, String detectedSourceLanguage, String provider, String model,
            String sourceLanguage, String targetLanguage) {}
    public static record TranslationHistoryEntry(
            String id, String userId, String sourceLanguage, String targetLanguage, String sourceText,
            String translatedText, String provider, String model, String createdAt) {}
    public static record TranslationHistoryResponse(List<TranslationHistoryEntry> translations) {}
}

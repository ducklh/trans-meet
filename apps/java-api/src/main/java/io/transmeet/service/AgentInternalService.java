package io.transmeet.service;

import static io.transmeet.dto.ApiDtos.*;

import io.transmeet.config.TransMeetProperties;
import io.transmeet.entity.RoomEntity;
import io.transmeet.exception.ApiException;
import io.transmeet.repository.RoomMemberRepository;
import io.transmeet.repository.RoomRepository;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;

@Service
public class AgentInternalService {
    private final TransMeetProperties properties;
    private final RoomRepository rooms;
    private final RoomMemberRepository members;
    private final RoomApplicationService roomApplicationService;

    public AgentInternalService(
            TransMeetProperties properties,
            RoomRepository rooms,
            RoomMemberRepository members,
            RoomApplicationService roomApplicationService) {
        this.properties = properties;
        this.rooms = rooms;
        this.members = members;
        this.roomApplicationService = roomApplicationService;
    }

    public AgentRoomState state(String roomId, String token) {
        authorize(token);
        RoomEntity room = rooms.findById(roomId).orElse(null);
        if (room == null) return new AgentRoomState(false, List.of());
        LocalDateTime now = AuthService.utcNow();
        boolean active = room.realtimeEnabled && room.closedAt == null && room.expiresAt.isAfter(now);
        List<AgentMemberState> activeMembers = members.findByRoomIdAndStatusAndLeftAtIsNull(roomId, "approved")
                .stream()
                .map(member -> new AgentMemberState(member.livekitIdentity, member.userId, member.sttConsent,
                        member.systemAudioConsent, member.noiseFilterEnabled,
                        member.sourceLanguage, member.targetLanguage))
                .toList();
        return new AgentRoomState(active, activeMembers);
    }

    public ResponseEntity<Map<String, Object>> sendSpeechChat(
            String roomId, AgentSpeechChatRequest body, String token) {
        authorize(token);
        if (body == null || body.livekitIdentity() == null || body.livekitIdentity().isBlank()
                || body.text() == null || body.text().isBlank() || body.text().length() > 2000
                || body.utteranceId() == null
                || !("microphone".equals(body.audioSource()) || "system_audio".equals(body.audioSource()))) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "Speech message is invalid.");
        }
        try {
            UUID.fromString(body.utteranceId());
        } catch (IllegalArgumentException exception) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", "Speech message is invalid.");
        }
        AgentRoomState current = state(roomId, token);
        AgentMemberState speaker = current.members().stream()
                .filter(member -> member.livekitIdentity().equals(body.livekitIdentity()))
                .findFirst()
                .orElseThrow(() -> new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN",
                        "Speech recognition is not enabled for this member."));
        boolean consented = "microphone".equals(body.audioSource())
                ? speaker.sttConsent() : speaker.systemAudioConsent();
        if (!current.active() || !consented) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN",
                    "Speech recognition is not enabled for this member.");
        }
        return roomApplicationService.sendSpeechChat(
                roomId, speaker.userId(), body.text(), body.utteranceId(), body.audioSource());
    }

    private void authorize(String token) {
        String expected = properties.internalToken();
        if (expected == null || expected.isBlank()) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "PROVIDER_NOT_CONFIGURED",
                    "Internal agent access is not configured.");
        }
        if (!AuthService.secureEqual(expected, token)) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHORIZED", "Internal authentication is required.");
        }
    }
}

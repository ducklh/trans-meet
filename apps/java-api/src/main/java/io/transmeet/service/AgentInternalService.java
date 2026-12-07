package io.transmeet.service;

import io.transmeet.exception.ApiException;

import static io.transmeet.dto.ApiDtos.*;

import io.transmeet.exception.ApiException;
import io.transmeet.config.TransMeetProperties;
import io.transmeet.entity.RoomEntity;
import io.transmeet.repository.RoomMemberRepository;
import io.transmeet.repository.RoomRepository;
import java.time.LocalDateTime;
import java.util.List;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

@Service
public class AgentInternalService {
    private final TransMeetProperties properties;
    private final RoomRepository rooms;
    private final RoomMemberRepository members;

    public AgentInternalService(
            TransMeetProperties properties, RoomRepository rooms, RoomMemberRepository members) {
        this.properties = properties;
        this.rooms = rooms;
        this.members = members;
    }

    public AgentRoomState state(String roomId, String token) {
        String expected = properties.internalToken();
        if (expected == null || expected.isBlank()) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "PROVIDER_NOT_CONFIGURED",
                    "Internal agent access is not configured.");
        }
        if (!AuthService.secureEqual(expected, token)) {
            throw new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHORIZED", "Internal authentication is required.");
        }
        RoomEntity room = rooms.findById(roomId).orElse(null);
        if (room == null) return new AgentRoomState(false, List.of());
        LocalDateTime now = AuthService.utcNow();
        boolean active = room.realtimeEnabled && room.closedAt == null && room.expiresAt.isAfter(now);
        List<AgentMemberState> activeMembers = members.findByRoomIdAndStatusAndLeftAtIsNull(roomId, "approved")
                .stream()
                .map(member -> new AgentMemberState(member.livekitIdentity, member.userId, member.sttConsent,
                        member.receiveCaptions, member.sourceLanguage, member.targetLanguage))
                .toList();
        return new AgentRoomState(active, activeMembers);
    }
}

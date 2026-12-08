package io.transmeet.service;

import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import io.transmeet.config.TransMeetProperties;
import io.transmeet.dto.ApiDtos.AgentSpeechChatRequest;
import io.transmeet.entity.RoomEntity;
import io.transmeet.entity.RoomMemberEntity;
import io.transmeet.exception.ApiException;
import io.transmeet.repository.RoomMemberRepository;
import io.transmeet.repository.RoomRepository;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;

class AgentInternalServiceTest {
    @Test
    void speechChatRequiresConsentForItsAudioSource() {
        String roomId = "room-1";
        String identity = "participant-1";
        String utteranceId = UUID.randomUUID().toString();
        TransMeetProperties properties = mock(TransMeetProperties.class);
        RoomRepository rooms = mock(RoomRepository.class);
        RoomMemberRepository members = mock(RoomMemberRepository.class);
        RoomApplicationService roomApplicationService = mock(RoomApplicationService.class);
        RoomEntity room = new RoomEntity();
        room.id = roomId;
        room.realtimeEnabled = true;
        room.expiresAt = LocalDateTime.now().plusMinutes(5);
        RoomMemberEntity member = new RoomMemberEntity();
        member.roomId = roomId;
        member.userId = "user-1";
        member.livekitIdentity = identity;
        member.sttConsent = false;
        member.systemAudioConsent = true;

        when(properties.internalToken()).thenReturn("internal-secret");
        when(rooms.findById(roomId)).thenReturn(Optional.of(room));
        when(members.findByRoomIdAndStatusAndLeftAtIsNull(roomId, "approved")).thenReturn(List.of(member));
        ResponseEntity<Map<String, Object>> expected = ResponseEntity.ok(Map.of("messageId", "message-1"));
        when(roomApplicationService.sendSpeechChat(
                roomId, member.userId, "captured speech", utteranceId, "system_audio"))
                .thenReturn(expected);
        AgentInternalService service = new AgentInternalService(properties, rooms, members, roomApplicationService);

        assertThrows(ApiException.class, () -> service.sendSpeechChat(roomId,
                new AgentSpeechChatRequest(identity, utteranceId, "captured speech", "microphone"),
                "internal-secret"));
        assertSame(expected, service.sendSpeechChat(roomId,
                new AgentSpeechChatRequest(identity, utteranceId, "captured speech", "system_audio"),
                "internal-secret"));
        verify(roomApplicationService).sendSpeechChat(
                roomId, member.userId, "captured speech", utteranceId, "system_audio");
    }
}

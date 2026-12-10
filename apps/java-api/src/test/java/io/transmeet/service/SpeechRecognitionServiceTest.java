package io.transmeet.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.transmeet.config.TransMeetProperties;
import io.transmeet.entity.RoomEntity;
import io.transmeet.entity.RoomMemberEntity;
import io.transmeet.repository.RoomMemberRepository;
import io.transmeet.repository.RoomRepository;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

class SpeechRecognitionServiceTest {
    @Test
    void longTranscriptsAreSplitWithoutBreakingSurrogatePairs() {
        String text = "a".repeat(1_999) + "😀" + "b".repeat(20);

        List<SpeechRecognitionService.FinalizedMessage> messages =
                SpeechRecognitionService.splitTranscript(text, 2_000);

        assertEquals(text, messages.stream().map(SpeechRecognitionService.FinalizedMessage::text)
                .reduce("", String::concat));
        assertTrue(messages.stream().allMatch(message -> message.text().length() <= 2_000));
    }

    @Test
    void microphoneAndSystemAudioRequireTheirOwnConsent() {
        RoomRepository rooms = mock(RoomRepository.class);
        RoomMemberRepository members = mock(RoomMemberRepository.class);
        RoomEntity room = activeRoom();
        RoomMemberEntity member = approvedMember();
        member.sttConsent = true;
        member.systemAudioConsent = false;
        when(rooms.findById(room.id)).thenReturn(Optional.of(room));
        when(members.findByRoomIdAndUserId(room.id, member.userId)).thenReturn(Optional.of(member));
        SpeechRecognitionService service = service(rooms, members);

        assertTrue(service.isAuthorized(room.id, member.userId, "microphone"));
        assertFalse(service.isAuthorized(room.id, member.userId, "system_audio"));
    }

    private SpeechRecognitionService service(RoomRepository rooms, RoomMemberRepository members) {
        return new SpeechRecognitionService(
                mock(TransMeetProperties.class),
                rooms,
                members,
                mock(RoomOperations.class),
                mock(RoomApplicationService.class),
                new ObjectMapper());
    }

    private RoomEntity activeRoom() {
        RoomEntity room = new RoomEntity();
        room.id = "room-1";
        room.realtimeEnabled = true;
        room.expiresAt = LocalDateTime.now().plusMinutes(5);
        return room;
    }

    private RoomMemberEntity approvedMember() {
        RoomMemberEntity member = new RoomMemberEntity();
        member.roomId = "room-1";
        member.userId = "user-1";
        member.status = "approved";
        return member;
    }
}

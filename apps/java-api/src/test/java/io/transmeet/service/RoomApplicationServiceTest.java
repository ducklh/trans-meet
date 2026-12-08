package io.transmeet.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import io.transmeet.config.TransMeetProperties;
import io.transmeet.dto.ApiDtos.RealtimeRequest;
import io.transmeet.dto.ApiDtos.RoomPreferencesRequest;
import io.transmeet.entity.RoomEntity;
import io.transmeet.entity.RoomMemberEntity;
import io.transmeet.entity.UserEntity;
import io.transmeet.repository.RoomChatMessageRepository;
import io.transmeet.repository.RoomChatTranslationRepository;
import io.transmeet.repository.RoomInviteRepository;
import io.transmeet.repository.RoomMemberRepository;
import io.transmeet.repository.RoomRepository;
import io.transmeet.repository.UserRepository;
import jakarta.servlet.http.HttpServletRequest;
import java.time.LocalDateTime;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;

class RoomApplicationServiceTest {
    @Test
    void systemAudioConsentAutomaticallyEnablesRealtime() {
        AuthService auth = mock(AuthService.class);
        UserRepository users = mock(UserRepository.class);
        RoomRepository rooms = mock(RoomRepository.class);
        RoomMemberRepository members = mock(RoomMemberRepository.class);
        RoomInviteRepository invites = mock(RoomInviteRepository.class);
        RoomChatMessageRepository messages = mock(RoomChatMessageRepository.class);
        RoomChatTranslationRepository chatTranslations = mock(RoomChatTranslationRepository.class);
        AuditService audit = mock(AuditService.class);
        RoomOperations operations = mock(RoomOperations.class);
        LiveKitService liveKit = mock(LiveKitService.class);
        TranslationService translator = mock(TranslationService.class);
        TransMeetProperties properties = mock(TransMeetProperties.class);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        HttpServletRequest request = mock(HttpServletRequest.class);

        UserEntity user = new UserEntity();
        user.id = "user-1";
        when(auth.requireUser(request)).thenReturn(user);

        RoomEntity room = new RoomEntity();
        room.id = "room-1";
        room.expiresAt = LocalDateTime.now().plusMinutes(5);
        when(rooms.findById(room.id)).thenReturn(Optional.of(room));
        RoomMemberEntity member = new RoomMemberEntity();
        member.id = "member-1";
        member.roomId = room.id;
        member.userId = user.id;
        when(members.findByRoomIdAndUserIdAndStatusAndLeftAtIsNull(room.id, user.id, "approved"))
                .thenReturn(java.util.List.of(member));
        when(properties.translation()).thenReturn(new TransMeetProperties.Translation(
                "gemini", null, "gemini-key", null, null, null, null, null, 2000));
        when(members.countByRoomIdAndStatusAndLeftAtIsNullAndSttConsentTrue(room.id, "approved")).thenReturn(0L);
        when(members.countByRoomIdAndStatusAndLeftAtIsNullAndSystemAudioConsentTrue(room.id, "approved"))
                .thenReturn(1L);
        when(liveKit.createDispatch(room.id)).thenReturn("dispatch-1");

        RoomApplicationService service = new RoomApplicationService(
                auth, users, rooms, members, invites, messages, chatTranslations, audit,
                operations, liveKit, translator, properties, redis);

        Map<String, Object> result = service.preferences(request, room.id,
                new RoomPreferencesRequest(null, true, null, null, null));

        assertEquals(true, result.get("realtimeEnabled"));
        assertEquals(true, result.get("systemAudioConsent"));
        verify(liveKit).createDispatch(room.id);
    }

    @Test
    void enablesRealtimeWhenMemberConsentsToSystemAudioWithoutMicrophoneConsent() {
        AuthService auth = mock(AuthService.class);
        UserRepository users = mock(UserRepository.class);
        RoomRepository rooms = mock(RoomRepository.class);
        RoomMemberRepository members = mock(RoomMemberRepository.class);
        RoomInviteRepository invites = mock(RoomInviteRepository.class);
        RoomChatMessageRepository messages = mock(RoomChatMessageRepository.class);
        RoomChatTranslationRepository chatTranslations = mock(RoomChatTranslationRepository.class);
        AuditService audit = mock(AuditService.class);
        RoomOperations operations = mock(RoomOperations.class);
        LiveKitService liveKit = mock(LiveKitService.class);
        TranslationService translator = mock(TranslationService.class);
        TransMeetProperties properties = mock(TransMeetProperties.class);
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        HttpServletRequest request = mock(HttpServletRequest.class);

        UserEntity host = new UserEntity();
        host.id = "host-1";
        when(auth.requireUser(request)).thenReturn(host);

        RoomEntity room = new RoomEntity();
        room.id = "room-1";
        room.hostId = host.id;
        room.expiresAt = LocalDateTime.now().plusMinutes(5);
        when(rooms.findById(room.id)).thenReturn(Optional.of(room));
        when(properties.translation()).thenReturn(new TransMeetProperties.Translation(
                "gemini", null, "gemini-key", null, null, null, null, null, 2000));
        when(members.countByRoomIdAndStatusAndLeftAtIsNullAndSttConsentTrue(room.id, "approved")).thenReturn(0L);
        when(members.countByRoomIdAndStatusAndLeftAtIsNullAndSystemAudioConsentTrue(room.id, "approved"))
                .thenReturn(1L);
        when(liveKit.createDispatch(room.id)).thenReturn("dispatch-1");

        RoomApplicationService service = new RoomApplicationService(
                auth, users, rooms, members, invites, messages, chatTranslations, audit,
                operations, liveKit, translator, properties, redis);

        Map<String, Boolean> result = service.realtime(request, room.id, new RealtimeRequest(true));

        assertEquals(Map.of("enabled", true), result);
        verify(liveKit).createDispatch(room.id);
    }
}

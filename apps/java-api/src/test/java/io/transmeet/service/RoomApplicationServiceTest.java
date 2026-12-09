package io.transmeet.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import io.transmeet.config.TransMeetProperties;
import io.transmeet.dto.ApiDtos.RealtimeRequest;
import io.transmeet.dto.ApiDtos.CreateRoomRequest;
import io.transmeet.dto.ApiDtos.JoinRoomRequest;
import io.transmeet.dto.ApiDtos.RoomPreferencesRequest;
import io.transmeet.entity.RoomEntity;
import io.transmeet.entity.RoomMemberEntity;
import io.transmeet.entity.UserEntity;
import io.transmeet.exception.ApiException;
import io.transmeet.repository.RoomChatMessageRepository;
import io.transmeet.repository.RoomChatTranslationRepository;
import io.transmeet.repository.RoomInviteRepository;
import io.transmeet.repository.RoomMemberRepository;
import io.transmeet.repository.RoomRepository;
import io.transmeet.repository.UserRepository;
import jakarta.servlet.http.HttpServletRequest;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.redis.core.StringRedisTemplate;

class RoomApplicationServiceTest {
    @Test
    void createsRoomWithHostSelectedLanguageDirection() {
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
        when(auth.requireVerifiedUser(request)).thenReturn(host);
        when(rooms.save(org.mockito.ArgumentMatchers.any(RoomEntity.class)))
                .thenAnswer(invocation -> invocation.getArgument(0));

        RoomApplicationService service = new RoomApplicationService(
                auth, users, rooms, members, invites, messages, chatTranslations, audit,
                operations, liveKit, translator, properties, redis);

        service.create(request, new CreateRoomRequest("Pair room", null, true, "vi", "ja"));

        ArgumentCaptor<RoomEntity> roomCaptor = ArgumentCaptor.forClass(RoomEntity.class);
        verify(rooms).save(roomCaptor.capture());
        assertEquals("vi", roomCaptor.getValue().sourceLanguage);
        assertEquals("ja", roomCaptor.getValue().targetLanguage);
        ArgumentCaptor<RoomMemberEntity> memberCaptor = ArgumentCaptor.forClass(RoomMemberEntity.class);
        verify(members).save(memberCaptor.capture());
        assertEquals("vi", memberCaptor.getValue().sourceLanguage);
        assertEquals("ja", memberCaptor.getValue().targetLanguage);
    }

    @Test
    void newRoomMembersStartInTheReverseLanguageDirection() {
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
        user.id = "member-1";
        user.preferredLanguage = "fr";
        when(auth.requireVerifiedUser(request)).thenReturn(user);
        RoomEntity room = new RoomEntity();
        room.id = "room-1";
        room.code = "room-code";
        room.sourceLanguage = "vi";
        room.targetLanguage = "ja";
        room.lobbyEnabled = false;
        room.expiresAt = LocalDateTime.now().plusMinutes(5);
        when(rooms.findByCode(room.code)).thenReturn(Optional.of(room));
        when(rooms.findByIdForUpdate(room.id)).thenReturn(Optional.of(room));
        when(members.findByRoomIdAndUserId(room.id, user.id)).thenReturn(Optional.empty());

        RoomApplicationService service = new RoomApplicationService(
                auth, users, rooms, members, invites, messages, chatTranslations, audit,
                operations, liveKit, translator, properties, redis);

        service.join(request, new JoinRoomRequest(room.code, null, null));

        ArgumentCaptor<RoomMemberEntity> memberCaptor = ArgumentCaptor.forClass(RoomMemberEntity.class);
        verify(members).save(memberCaptor.capture());
        assertEquals("ja", memberCaptor.getValue().sourceLanguage);
        assertEquals("vi", memberCaptor.getValue().targetLanguage);
        assertEquals(true, memberCaptor.getValue().languagePreferencesSet);
    }

    @Test
    void rejectsLanguagePreferencesOutsideTheHostSelectedPair() {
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
        user.id = "member-1";
        when(auth.requireUser(request)).thenReturn(user);
        RoomEntity room = new RoomEntity();
        room.id = "room-1";
        room.sourceLanguage = "vi";
        room.targetLanguage = "ja";
        room.expiresAt = LocalDateTime.now().plusMinutes(5);
        when(rooms.findByIdForUpdate(room.id)).thenReturn(Optional.of(room));
        RoomMemberEntity member = new RoomMemberEntity();
        member.id = "member-room-1";
        member.userId = user.id;
        member.roomId = room.id;
        member.sourceLanguage = "ja";
        member.targetLanguage = "vi";
        when(members.findByRoomIdAndUserIdAndStatusAndLeftAtIsNull(room.id, user.id, "approved"))
                .thenReturn(List.of(member));

        RoomApplicationService service = new RoomApplicationService(
                auth, users, rooms, members, invites, messages, chatTranslations, audit,
                operations, liveKit, translator, properties, redis);

        assertThrows(ApiException.class, () -> service.preferences(request, room.id,
                new RoomPreferencesRequest(null, null, null, "fr", null, null)));
        verify(members, org.mockito.Mockito.never()).save(member);
    }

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
        when(rooms.findByIdForUpdate(room.id)).thenReturn(Optional.of(room));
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
                new RoomPreferencesRequest(null, true, null, null, null, true));

        assertEquals(true, result.get("realtimeEnabled"));
        assertEquals(true, result.get("systemAudioConsent"));
        assertEquals(true, result.get("noiseFilterEnabled"));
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
        when(rooms.findByIdForUpdate(room.id)).thenReturn(Optional.of(room));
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

    @Test
    void closingRoomDeletesOnlyWhenItHasNoChatMessages() {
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

        RoomEntity emptyRoom = new RoomEntity();
        emptyRoom.id = "empty-room";
        emptyRoom.hostId = host.id;
        RoomEntity roomWithMessage = new RoomEntity();
        roomWithMessage.id = "room-with-message";
        roomWithMessage.hostId = host.id;
        when(rooms.findByIdForUpdate(emptyRoom.id)).thenReturn(Optional.of(emptyRoom));
        when(rooms.findByIdForUpdate(roomWithMessage.id)).thenReturn(Optional.of(roomWithMessage));
        when(invites.findByRoomIdAndRevokedAtIsNull(emptyRoom.id)).thenReturn(List.of());
        when(invites.findByRoomIdAndRevokedAtIsNull(roomWithMessage.id)).thenReturn(List.of());
        when(members.findByRoomIdAndStatusIn(emptyRoom.id, List.of("approved", "pending"))).thenReturn(List.of());
        when(members.findByRoomIdAndStatusIn(roomWithMessage.id, List.of("approved", "pending"))).thenReturn(List.of());
        when(messages.countByRoomId(emptyRoom.id)).thenReturn(0L);
        when(messages.countByRoomId(roomWithMessage.id)).thenReturn(1L);

        RoomApplicationService service = new RoomApplicationService(
                auth, users, rooms, members, invites, messages, chatTranslations, audit,
                operations, liveKit, translator, properties, redis);

        assertEquals(Map.of("ok", true, "deleted", true), service.close(request, emptyRoom.id));
        assertEquals(Map.of("ok", true, "deleted", false), service.close(request, roomWithMessage.id));
        verify(rooms).delete(emptyRoom);
        verify(rooms, org.mockito.Mockito.never()).delete(roomWithMessage);
    }

    @Test
    void onlyHostCanDeleteARoomAndItsHistory() {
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

        RoomEntity ownedRoom = new RoomEntity();
        ownedRoom.id = "owned-room";
        ownedRoom.hostId = host.id;
        ownedRoom.closedAt = LocalDateTime.now();
        RoomEntity otherRoom = new RoomEntity();
        otherRoom.id = "other-room";
        otherRoom.hostId = "other-host";
        when(rooms.findByIdForUpdate(ownedRoom.id)).thenReturn(Optional.of(ownedRoom));
        when(rooms.findByIdForUpdate(otherRoom.id)).thenReturn(Optional.of(otherRoom));

        RoomApplicationService service = new RoomApplicationService(
                auth, users, rooms, members, invites, messages, chatTranslations, audit,
                operations, liveKit, translator, properties, redis);

        assertEquals(Map.of("ok", true), service.delete(request, ownedRoom.id));
        assertThrows(ApiException.class, () -> service.delete(request, otherRoom.id));
        verify(rooms).delete(ownedRoom);
        verify(rooms, org.mockito.Mockito.never()).delete(otherRoom);
    }
}

package io.transmeet.service;

import io.transmeet.exception.ApiException;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import io.transmeet.exception.ApiException;
import io.transmeet.repository.*;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class RoomOperations {
    private final RoomRepository rooms;
    private final RoomMemberRepository members;
    private final RoomInviteRepository invites;
    private final LiveKitService liveKit;
    private final StringRedisTemplate redis;
    private final ObjectMapper objectMapper;
    private final AuditService audit;

    public RoomOperations(
            RoomRepository rooms,
            RoomMemberRepository members,
            RoomInviteRepository invites,
            LiveKitService liveKit,
            StringRedisTemplate redis,
            ObjectMapper objectMapper,
            AuditService audit) {
        this.rooms = rooms;
        this.members = members;
        this.invites = invites;
        this.liveKit = liveKit;
        this.redis = redis;
        this.objectMapper = objectMapper;
        this.audit = audit;
    }

    public void publish(String roomId, String channel, Map<String, ?> event) {
        redis.convertAndSend("room:" + roomId + ":" + channel, encode(event));
    }

    public void disconnectUser(String userId) {
        members.findByUserIdAndStatusIn(userId, List.of("approved", "pending")).stream()
                .filter(member -> member.leftAt == null)
                .forEach(member -> liveKit.disconnectIdentity(member.roomId, member.livekitIdentity));
    }

    @Transactional
    public void closeForAccountDeletion(String userId) {
        LocalDateTime now = AuthService.utcNow();
        List<RoomEntity> owned = rooms.findByHostIdOrderByCreatedAtDesc(userId).stream()
                .filter(room -> room.closedAt == null)
                .toList();
    for (RoomEntity room : owned) {
            List<RoomMemberEntity> active = members.findByRoomIdAndStatusIn(room.id, List.of("approved", "pending"))
                    .stream().filter(member -> member.leftAt == null).toList();
            room.closedAt = now;
            room.locked = true;
            room.realtimeEnabled = false;
            room.realtimeDispatchId = null;
            room.authVersion++;
            rooms.save(room);
            invites.findByRoomIdAndRevokedAtIsNull(room.id).forEach(invite -> invite.revokedAt = now);
            invites.saveAll(invites.findByRoomIdAndRevokedAtIsNull(room.id));
    for (RoomMemberEntity member : active) {
                member.status = "left";
                member.leftAt = now;
                member.sttConsent = false;
                member.systemAudioConsent = false;
                liveKit.disconnectIdentity(room.id, member.livekitIdentity);
            }
            members.saveAll(active);
    publish(room.id, "events", Map.of("type", "room-closed"));
    publish(room.id, "control", Map.of("type", "room-closed"));
        }
        members.findByUserIdAndStatusIn(userId, List.of("approved", "pending")).stream()
                .filter(member -> member.leftAt == null)
                .forEach(member -> {
                    member.status = "left";
                    member.leftAt = now;
                    member.sttConsent = false;
                    member.systemAudioConsent = false;
                    members.save(member);
                    liveKit.disconnectIdentity(member.roomId, member.livekitIdentity);
                });
    }

    public void disconnectIdentity(String roomId, String identity) {
        liveKit.disconnectIdentity(roomId, identity);
    }

    public String encode(Map<String, ?> event) {
        try {
            return objectMapper.writeValueAsString(event);
        } catch (JsonProcessingException exception) {
    throw new IllegalArgumentException("Unable to serialize room event.", exception);
        }
    }

    public ApiException notFound() {
    return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "Room not found.");
    }
}

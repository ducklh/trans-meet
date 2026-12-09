package io.transmeet.service;

import io.transmeet.exception.ApiException;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import static io.transmeet.dto.ApiDtos.*;
import io.transmeet.exception.ApiException;
import io.transmeet.job.DocumentProcessor;
import io.transmeet.service.*;

import io.transmeet.repository.*;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.constraints.Size;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;











@org.springframework.stereotype.Service
public class RoomApplicationService {
    private static final Set<String> LANGUAGE_CODES = TranslationService.TARGET_CODES;
    private static final String ROOM_PASSWORD_REQUIRED = "Room password must contain 10-128 characters.";
    private final AuthService auth;
    private final UserRepository users;
    private final RoomRepository rooms;
    private final RoomMemberRepository members;
    private final RoomInviteRepository invites;
    private final RoomChatMessageRepository messages;
    private final RoomChatTranslationRepository chatTranslations;
    private final AuditService audit;
    private final RoomOperations operations;
    private final LiveKitService liveKit;
    private final TranslationService translator;
    private final io.transmeet.config.TransMeetProperties properties;
    private final org.springframework.data.redis.core.StringRedisTemplate redis;

    public RoomApplicationService(
            AuthService auth, UserRepository users, RoomRepository rooms, RoomMemberRepository members,
            RoomInviteRepository invites, RoomChatMessageRepository messages,
            RoomChatTranslationRepository chatTranslations, AuditService audit,
            RoomOperations operations, LiveKitService liveKit, TranslationService translator,
            io.transmeet.config.TransMeetProperties properties,
            org.springframework.data.redis.core.StringRedisTemplate redis) {
        this.auth = auth;
        this.users = users;
        this.rooms = rooms;
        this.members = members;
        this.invites = invites;
        this.messages = messages;
        this.chatTranslations = chatTranslations;
        this.audit = audit;
        this.operations = operations;
        this.liveKit = liveKit;
        this.translator = translator;
        this.properties = properties;
        this.redis = redis;
    }

    @PostMapping
    @Transactional
    public org.springframework.http.ResponseEntity<Map<String, Object>> create(
            HttpServletRequest request, CreateRoomRequest body) {
        UserEntity user = auth.requireVerifiedUser(request);
        String name = body == null || body.name() == null ? "Meeting" : body.name().trim();
        name = name.isBlank() ? "Meeting" : name.substring(0, Math.min(100, name.length()));
        String password = body == null ? null : body.password();
        if (password != null && (password.length() < 10 || password.length() > 128)) {
            throw invalid(ROOM_PASSWORD_REQUIRED);
        }
        String sourceLanguage = body == null ? null : body.sourceLanguage();
        String targetLanguage = body == null ? null : body.targetLanguage();
        if (sourceLanguage == null || targetLanguage == null
                || !LANGUAGE_CODES.contains(sourceLanguage) || !LANGUAGE_CODES.contains(targetLanguage)
                || sourceLanguage.equals(targetLanguage)) {
            throw invalid("Choose two different supported room languages.");
        }
        RoomEntity room = new RoomEntity();
        room.id = UUID.randomUUID().toString();
        room.code = Base64.getUrlEncoder().withoutPadding().encodeToString(randomBytes(8));
        room.hostId = user.id;
        room.name = name;
        room.sourceLanguage = sourceLanguage;
        room.targetLanguage = targetLanguage;
        room.passwordHash = password == null || password.isEmpty() ? null : auth.encodePassword(password);
        room.lobbyEnabled = body == null || body.lobbyEnabled() == null || body.lobbyEnabled();
        room.locked = false;
        room.realtimeEnabled = false;
        room.authVersion = 0;
        room.createdAt = AuthService.utcNow();
        room.expiresAt = room.createdAt.plusHours(8);
        rooms.save(room);
        RoomMemberEntity host = new RoomMemberEntity();
        host.id = UUID.randomUUID().toString();
        host.roomId = room.id;
        host.userId = user.id;
        host.role = "host";
        host.status = "approved";
        host.sttConsent = false;
        host.systemAudioConsent = false;
        host.receiveCaptions = false;
        host.sourceLanguage = room.sourceLanguage;
        host.targetLanguage = room.targetLanguage;
        host.languagePreferencesSet = true;
        host.livekitIdentity = user.id + ":" + UUID.randomUUID();
        host.joinedAt = room.createdAt;
        members.save(host);
        audit.record("room.created", user.id, room.id);
        return org.springframework.http.ResponseEntity.status(HttpStatus.CREATED).body(Map.of(
                "id", room.id, "code", room.code, "name", room.name
        ));
    }

    @GetMapping
    public Map<String, Object> list(HttpServletRequest request) {
        UserEntity user = auth.requireVerifiedUser(request);
        Map<String, RoomMemberEntity> visibleMemberships = new LinkedHashMap<>();
        members.findByUserIdAndStatusIn(user.id, List.of("approved", "left")).stream()
                .filter(member -> member.status.equals("approved") ? member.leftAt == null : member.leftAt != null)
                .forEach(member -> visibleMemberships.put(member.roomId, member));
        List<RoomEntity> visibleRooms = new ArrayList<>(rooms.findByHostIdOrderByCreatedAtDesc(user.id));
        for (String roomId : visibleMemberships.keySet()) {
            rooms.findById(roomId).ifPresent(room -> {
                if (visibleRooms.stream().noneMatch(item -> item.id.equals(room.id))) visibleRooms.add(room);
            });
        }
        visibleRooms.sort(Comparator.comparing((RoomEntity room) -> room.createdAt).reversed());
        List<Map<String, Object>> result = visibleRooms.stream().map(room -> {
            RoomMemberEntity member = visibleMemberships.get(room.id);
            RoomChatMessageEntity lastMessage = messages.findByRoomIdOrderByCreatedAtDesc(room.id, PageRequest.of(0, 1))
                    .stream().findFirst().orElse(null);
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", room.id);
            item.put("code", room.code);
            item.put("name", room.name);
            item.put("roomSourceLanguage", room.sourceLanguage);
            item.put("roomTargetLanguage", room.targetLanguage);
            item.put("role", member == null ? "host" : member.role);
            item.put("status", member == null ? "left" : member.status);
            item.put("locked", room.locked);
            item.put("closedAt", room.closedAt == null ? null : iso(room.closedAt));
            item.put("expiresAt", iso(room.expiresAt));
            item.put("createdAt", iso(room.createdAt));
            item.put("lastMessageAt", lastMessage == null ? null : iso(lastMessage.createdAt));
            return item;
        }).toList();
        return Map.of("rooms", result);
    }
    @Transactional
    public Map<String, String> rename(HttpServletRequest request, String id,
            RoomNameRequest body) {
        UserEntity user = auth.requireVerifiedUser(request);
        String name = body == null || body.name() == null ? "" : body.name().trim();
        if (name.isEmpty() || name.length() > 100) throw invalid("Room name must contain 1-100 characters.");
        RoomEntity room = rooms.findByIdForUpdate(id).filter(value -> value.hostId.equals(user.id))
                .orElseThrow(() -> notFound("Room not found."));
        room.name = name;
        rooms.save(room);
        audit.record("room.renamed", user.id, room.id);
        return Map.of("id", room.id, "name", room.name);
    }
    @Transactional
    public org.springframework.http.ResponseEntity<Map<String, Object>> join(
            HttpServletRequest request, JoinRoomRequest body) {
        UserEntity user = auth.requireVerifiedUser(request);
        String code = body == null || body.code() == null ? "" : body.code();
        String inviteToken = body == null || body.inviteToken() == null ? "" : body.inviteToken();
        RoomInviteEntity invite = inviteToken.isBlank() ? null
                : invites.findFirstByTokenHashAndRevokedAtIsNullAndExpiresAtAfter(
                        AuthService.hash(inviteToken), AuthService.utcNow()).orElse(null);
        RoomEntity room = !code.isBlank() ? rooms.findByCode(code).orElse(null)
                : invite == null ? null : rooms.findById(invite.roomId).orElse(null);
        if (room != null) room = rooms.findByIdForUpdate(room.id).orElse(null);
        if (!inviteToken.isBlank() && (invite == null || (!code.isBlank() && !invite.roomId.equals(room == null ? null : room.id)))) {
            throw notFound("Invitation is invalid or expired.");
        }
        LocalDateTime now = AuthService.utcNow();
        if (room == null || room.closedAt != null || room.locked || !room.expiresAt.isAfter(now)) {
            throw notFound("Room is unavailable.");
        }
        if (room.passwordHash != null && !auth.matchesPassword(body == null || body.password() == null ? "" : body.password(), room.passwordHash)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "Room password is incorrect.");
        }
        RoomMemberEntity member = members.findByRoomIdAndUserId(room.id, user.id).orElse(null);
        if (member != null && member.status.equals("kicked")) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "You can no longer join this room.");
        }
        String status = room.lobbyEnabled ? "pending" : "approved";
        if (member == null) {
            member = new RoomMemberEntity();
            member.id = UUID.randomUUID().toString();
            member.roomId = room.id;
            member.userId = user.id;
            member.role = "participant";
            member.sourceLanguage = room.targetLanguage;
            member.targetLanguage = room.sourceLanguage;
            member.languagePreferencesSet = true;
            member.livekitIdentity = user.id + ":" + UUID.randomUUID();
        } else if (member.leftAt != null) {
            member.livekitIdentity = user.id + ":" + UUID.randomUUID();
        }
        member.status = status;
        member.leftAt = null;
        member.joinedAt = now;
        members.save(member);
        audit.record("room.join_requested", user.id, room.id);
        return org.springframework.http.ResponseEntity.status(HttpStatus.ACCEPTED).body(Map.of(
                "roomId", room.id, "status", status,
                "message", status.equals("pending") ? "Waiting for host approval." : "Ready to join."
        ));
    }
    @Transactional
    public Map<String, String> rejoin(HttpServletRequest request, String id) {
        UserEntity user = auth.requireVerifiedUser(request);
        LocalDateTime now = AuthService.utcNow();
        RoomEntity room = rooms.findByIdForUpdate(id)
                .filter(value -> value.closedAt == null && !value.locked && value.expiresAt.isAfter(now))
                .orElseThrow(() -> new ApiException(HttpStatus.CONFLICT, "CONFLICT", "This room is no longer available to rejoin."));
        RoomMemberEntity member = members.findByRoomIdAndUserId(room.id, user.id)
                .filter(value -> !value.role.equals("host") && value.status.equals("left") && value.leftAt != null)
                .orElseThrow(() -> new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "You cannot rejoin this room."));
        member.status = room.lobbyEnabled ? "pending" : "approved";
        member.leftAt = null;
        member.joinedAt = now;
        member.sttConsent = false;
        member.systemAudioConsent = false;
        member.livekitIdentity = user.id + ":" + UUID.randomUUID();
        members.save(member);
        audit.record("room.rejoin_requested", user.id, room.id);
        operations.publish(room.id, "events", Map.of("type", "lobby-updated"));
        return Map.of("roomId", room.id, "status", member.status,
                "message", member.status.equals("pending") ? "Waiting for host approval." : "Ready to rejoin.");
    }
    public Map<String, Object> membership(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        RoomMemberEntity member = members.findByRoomIdAndUserId(id, user.id)
                .orElseThrow(() -> notFound("Room membership is no longer active."));
        RoomEntity room = rooms.findById(id).orElseThrow(() -> notFound("Room membership is no longer active."));
        if (room.closedAt != null) throw notFound("Room membership is no longer active.");
        return Map.of("status", member.status, "locked", room.locked);
    }
    @Transactional
    public Map<String, Integer> approve(HttpServletRequest request, String id,
            ApproveMemberRequest body) {
        UserEntity user = auth.requireUser(request);
        if (body == null || body.userId() == null || (!"approve".equals(body.action()) && !"reject".equals(body.action()))) {
            throw invalid("A member and approve/reject action are required.");
        }
        RoomEntity room = rooms.findByIdForUpdate(id).filter(value -> value.hostId.equals(user.id) && value.closedAt == null)
                .orElseThrow(() -> notFound("Room not found."));
        boolean rejecting = "reject".equals(body.action());
        if (room.locked && !rejecting) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "Unlock the room before approving new participants.");
        }
        RoomMemberEntity member = members.findByRoomIdAndUserId(room.id, body.userId())
                .filter(value -> value.status.equals("pending") && value.leftAt == null).orElse(null);
        int count = 0;
        if (member != null) {
            member.status = rejecting ? "rejected" : "approved";
            if (rejecting) member.leftAt = AuthService.utcNow();
            members.save(member);
            count = 1;
        }
        audit.record(rejecting ? "room.member_rejected" : "room.member_approved", user.id, body.userId());
        operations.publish(room.id, "events", Map.of("type", "lobby-updated"));
        return rejecting ? Map.of("approved", 0, "rejected", count) : Map.of("approved", count, "rejected", 0);
    }
    public Map<String, Object> pending(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        RoomEntity room = rooms.findById(id).filter(value -> value.hostId.equals(user.id) && value.closedAt == null)
                .orElseThrow(() -> notFound("Room not found."));
        List<Map<String, String>> result = members.findByRoomIdAndStatusAndLeftAtIsNull(room.id, "pending").stream()
                .map(member -> Map.of("id", member.id, "userId", member.userId, "joinedAt", iso(member.joinedAt)))
                .toList();
        return Map.of("members", result);
    }
    @Transactional
    public Map<String, Boolean> lock(HttpServletRequest request, String id,
            LockRoomRequest body) {
        UserEntity user = auth.requireUser(request);
        boolean locked = body == null || !Boolean.FALSE.equals(body.locked());
        RoomEntity room = rooms.findByIdForUpdate(id).filter(value -> value.hostId.equals(user.id) && value.closedAt == null)
                .orElseThrow(() -> notFound("Room not found."));
        room.locked = locked;
        room.authVersion++;
        rooms.save(room);
        if (locked) {
            List<RoomMemberEntity> active = members.findByRoomIdAndStatusAndLeftAtIsNull(room.id, "approved")
                    .stream().filter(member -> !member.role.equals("host")).toList();
            active.forEach(member -> {
                member.status = "left";
                member.leftAt = AuthService.utcNow();
                member.sttConsent = false;
                member.systemAudioConsent = false;
                liveKit.disconnectIdentity(room.id, member.livekitIdentity);
            });
            members.saveAll(active);
        }
        audit.record(locked ? "room.locked" : "room.unlocked", user.id, room.id);
        operations.publish(room.id, "events", Map.of("type", locked ? "room-locked" : "room-unlocked"));
        operations.publish(room.id, "control", Map.of("type", "membership-changed"));
        return Map.of("ok", true, "locked", locked);
    }
    @Transactional
    public Map<String, String> rotateInvite(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        RoomEntity room = rooms.findByIdForUpdate(id)
                .filter(value -> value.hostId.equals(user.id) && value.closedAt == null
                        && value.expiresAt.isAfter(AuthService.utcNow()))
                .orElseThrow(() -> notFound("Room not found."));
        LocalDateTime now = AuthService.utcNow();
        invites.findByRoomIdAndRevokedAtIsNull(room.id).forEach(invite -> invite.revokedAt = now);
        invites.saveAll(invites.findByRoomIdAndRevokedAtIsNull(room.id));
        String token = AuthService.randomToken();
        RoomInviteEntity invite = new RoomInviteEntity();
        invite.id = UUID.randomUUID().toString();
        invite.roomId = room.id;
        invite.tokenHash = AuthService.hash(token);
        invite.expiresAt = room.expiresAt;
        invites.save(invite);
        audit.record("room.invite_rotated", user.id, room.id);
        return Map.of("token", token, "expiresAt", iso(room.expiresAt));
    }
    @Transactional
    public Map<String, Boolean> leave(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        rooms.findByIdForUpdate(id).orElseThrow(() -> notFound("Room not found."));
        RoomMemberEntity member = members.findByRoomIdAndUserId(id, user.id)
                .filter(value -> value.leftAt == null)
                .orElseThrow(() -> notFound("Room membership not found."));
        if (member.role.equals("host")) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "The host must end the room instead of leaving it.");
        }
        member.leftAt = AuthService.utcNow();
        member.status = member.status.equals("pending") ? "rejected" : "left";
        member.sttConsent = false;
        member.systemAudioConsent = false;
        members.save(member);
        audit.record(member.status.equals("rejected") ? "room.member_rejected" : "room.member_left", user.id, id);
        liveKit.disconnectIdentity(id, member.livekitIdentity);
        operations.publish(id, "events", Map.of("type", "member-left", "userId", user.id));
        return Map.of("ok", true);
    }
    @Transactional
    public Map<String, Boolean> kick(HttpServletRequest request, String id,
            KickMemberRequest body) {
        UserEntity user = auth.requireUser(request);
        if (body == null || body.userId() == null) throw notFound("Room member not found.");
        RoomEntity room = rooms.findByIdForUpdate(id)
                .filter(value -> value.hostId.equals(user.id) && value.closedAt == null)
                .orElseThrow(() -> notFound("Room member not found."));
        RoomMemberEntity member = members.findByRoomIdAndUserId(room.id, body.userId())
                .filter(value -> !value.role.equals("host") && value.leftAt == null)
                .orElseThrow(() -> notFound("Room member not found."));
        member.status = "kicked";
        member.leftAt = AuthService.utcNow();
        member.sttConsent = false;
        member.systemAudioConsent = false;
        members.save(member);
        audit.record("room.member_kicked", user.id, member.id);
        liveKit.disconnectIdentity(room.id, member.livekitIdentity);
        operations.publish(room.id, "events", Map.of("type", "member-removed", "userId", member.userId));
        return Map.of("ok", true);
    }
    @Transactional
    public Map<String, Boolean> close(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        RoomEntity room = rooms.findByIdForUpdate(id)
                .filter(value -> value.hostId.equals(user.id) && value.closedAt == null)
                .orElseThrow(() -> notFound("Room not found."));
        boolean hasMessages = messages.countByRoomId(room.id) > 0;
        closeRoom(room, user.id, !hasMessages);
        if (!hasMessages) {
            audit.record("room.auto_deleted", user.id, room.id);
            rooms.delete(room);
            return Map.of("ok", true, "deleted", true);
        }
        return Map.of("ok", true, "deleted", false);
    }

    @Transactional
    public Map<String, Boolean> delete(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        RoomEntity room = rooms.findByIdForUpdate(id)
                .filter(value -> value.hostId.equals(user.id))
                .orElseThrow(() -> notFound("Room not found."));
        if (room.closedAt == null) closeRoom(room, user.id, true);
        audit.record("room.deleted", user.id, room.id);
        rooms.delete(room);
        return Map.of("ok", true);
    }

    private void closeRoom(RoomEntity room, String userId, boolean deleted) {
        room.closedAt = AuthService.utcNow();
        room.realtimeEnabled = false;
        String dispatchId = room.realtimeDispatchId;
        room.realtimeDispatchId = null;
        room.authVersion++;
        rooms.save(room);
        audit.record("room.closed", userId, room.id);
        LocalDateTime now = AuthService.utcNow();
        invites.findByRoomIdAndRevokedAtIsNull(room.id).forEach(invite -> invite.revokedAt = now);
        invites.saveAll(invites.findByRoomIdAndRevokedAtIsNull(room.id));
        List<RoomMemberEntity> active = members.findByRoomIdAndStatusIn(room.id, List.of("approved", "pending"))
                .stream().filter(member -> member.leftAt == null).toList();
        for (RoomMemberEntity member : active) {
            member.leftAt = now;
            member.sttConsent = false;
            member.systemAudioConsent = false;
            member.status = member.status.equals("pending") ? "rejected" : "left";
            liveKit.disconnectIdentity(room.id, member.livekitIdentity);
        }
        members.saveAll(active);
        if (dispatchId != null) liveKit.deleteDispatch(dispatchId, room.id);
        operations.publish(room.id, "events", Map.of("type", deleted ? "room-deleted" : "room-closed"));
        operations.publish(room.id, "control", Map.of("type", "room-closed"));
    }
    @Transactional
    public Map<String, Boolean> realtime(HttpServletRequest request, String id,
            RealtimeRequest body) {
        UserEntity user = auth.requireUser(request);
        if (body == null || body.enabled() == null) throw invalid("An enabled value is required.");
        RoomEntity room = rooms.findByIdForUpdate(id)
                .filter(value -> value.hostId.equals(user.id) && value.closedAt == null
                        && value.expiresAt.isAfter(AuthService.utcNow()))
                .orElseThrow(() -> notFound("Room not found."));
        if (!body.enabled()) {
            String dispatchId = room.realtimeDispatchId;
            room.realtimeEnabled = false;
            room.realtimeDispatchId = null;
            room.authVersion++;
            rooms.save(room);
            audit.record("room.realtime_disabled", user.id, room.id);
            operations.publish(room.id, "events", Map.of("type", "realtime-disabled"));
            operations.publish(room.id, "control", Map.of("type", "realtime-disabled"));
            if (dispatchId != null) liveKit.deleteDispatch(dispatchId, room.id);
            return Map.of("enabled", false);
        }
        enableRealtime(room, user.id);
        return Map.of("enabled", true);
    }
    @Transactional
    public Map<String, Object> preferences(HttpServletRequest request, String id,
            RoomPreferencesRequest body) {
        UserEntity user = auth.requireUser(request);
        if (body == null) throw invalid("Room preferences are invalid.");
        if ((body.sourceLanguage() != null && !body.sourceLanguage().equals("auto")
                && !LANGUAGE_CODES.contains(body.sourceLanguage()))
                || (body.targetLanguage() != null && !LANGUAGE_CODES.contains(body.targetLanguage()))) {
            throw invalid("Room preferences are invalid.");
        }
        RoomMemberEntity member = activeMember(id, user.id);
        RoomEntity room = activeRoomForUpdate(id);
        String sourceLanguage = body.sourceLanguage() == null ? member.sourceLanguage : body.sourceLanguage();
        String targetLanguage = body.targetLanguage() == null ? member.targetLanguage : body.targetLanguage();
        if ((body.sourceLanguage() != null || body.targetLanguage() != null)
                && (!isRoomLanguage(room, sourceLanguage) || !isRoomLanguage(room, targetLanguage)
                        || sourceLanguage.equals(targetLanguage))) {
            throw invalid("Room language choices must use the two languages selected by the host.");
        }
        if (body.sttConsent() != null) member.sttConsent = body.sttConsent();
        if (body.systemAudioConsent() != null) member.systemAudioConsent = body.systemAudioConsent();
        if (body.receiveCaptions() != null) member.receiveCaptions = body.receiveCaptions();
        if (body.sourceLanguage() != null) {
            member.sourceLanguage = body.sourceLanguage().equals("auto") ? null : body.sourceLanguage();
            member.languagePreferencesSet = true;
        }
        if (body.targetLanguage() != null) {
            member.targetLanguage = body.targetLanguage();
            member.languagePreferencesSet = true;
        }
        if (body.noiseFilterEnabled() != null) member.noiseFilterEnabled = body.noiseFilterEnabled();
        members.save(member);
        if (Boolean.TRUE.equals(body.sttConsent()) || Boolean.TRUE.equals(body.systemAudioConsent())) {
            enableRealtime(room, user.id);
        }
        audit.record("room.preferences_updated", user.id, member.id);
        operations.publish(id, "events", Map.of("type", "member-preferences-updated"));
        operations.publish(id, "control", Map.of("type", "member-preferences-updated"));
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("sttConsent", member.sttConsent);
        response.put("systemAudioConsent", member.systemAudioConsent);
        response.put("noiseFilterEnabled", member.noiseFilterEnabled);
        response.put("receiveCaptions", member.receiveCaptions);
        response.put("sourceLanguage", member.sourceLanguage);
        response.put("targetLanguage", member.targetLanguage);
        response.put("realtimeEnabled", room.realtimeEnabled);
        return response;
    }

    private void enableRealtime(RoomEntity room, String userId) {
        if (room.realtimeEnabled) return;
        if (properties.translation().geminiApiKey() == null || properties.translation().geminiApiKey().isBlank()) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "PROVIDER_NOT_CONFIGURED",
                    "Gemini must be configured for realtime speech processing.");
        }
        if (members.countByRoomIdAndStatusAndLeftAtIsNullAndSttConsentTrue(room.id, "approved") == 0
                && members.countByRoomIdAndStatusAndLeftAtIsNullAndSystemAudioConsentTrue(room.id, "approved") == 0) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT",
                    "At least one active member must consent before enabling realtime processing.");
        }
        room.realtimeEnabled = true;
        room.authVersion++;
        rooms.save(room);
        String dispatchId;
        try {
            dispatchId = liveKit.createDispatch(room.id);
        } catch (RuntimeException exception) {
            room.realtimeEnabled = false;
            rooms.save(room);
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "PROVIDER_UNAVAILABLE",
                    "Realtime captions could not be started.");
        }
        room.realtimeDispatchId = dispatchId;
        rooms.save(room);
        audit.record("room.realtime_enabled", userId, room.id);
        operations.publish(room.id, "events", Map.of("type", "realtime-enabled"));
        operations.publish(room.id, "control", Map.of("type", "realtime-enabled"));
    }

    @Transactional
    public org.springframework.http.ResponseEntity<Map<String, Object>> sendChat(
            HttpServletRequest request, String id, ChatSendRequest body) {
        UserEntity user = auth.requireVerifiedUser(request);
        if (body == null || body.text() == null || body.text().isBlank() || body.text().length() > 2000
                || (body.sourceLanguage() != null && !body.sourceLanguage().equals("auto")
                && !LANGUAGE_CODES.contains(body.sourceLanguage()))) {
            throw invalid("Message is required and must be at most 2000 characters.");
        }
        RoomMemberEntity sender = activeMember(id, user.id);
        return createChatMessage(id, sender, body.text(), body.sourceLanguage(), null, null);
    }

    @Transactional
    public org.springframework.http.ResponseEntity<Map<String, Object>> sendSpeechChat(
            String id, String senderId, String text, String utteranceId, String audioSource) {
        if (text == null || text.isBlank() || text.length() > 2000) {
            throw invalid("Message is required and must be at most 2000 characters.");
        }
        RoomMemberEntity sender = activeMember(id, senderId);
        return createChatMessage(id, sender, text, sender.sourceLanguage, utteranceId, audioSource);
    }

    private org.springframework.http.ResponseEntity<Map<String, Object>> createChatMessage(
            String id, RoomMemberEntity sender, String rawText, String requestedSourceLanguage,
            String utteranceId, String audioSource) {
        RoomEntity room = activeRoom(id);
        boolean sourceConsented = "microphone".equals(audioSource)
                ? sender.sttConsent : "system_audio".equals(audioSource) && sender.systemAudioConsent;
        if (utteranceId != null && (!room.realtimeEnabled || !sourceConsented)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN",
                    "Speech recognition is not enabled for this member.");
        }
        String text = rawText.trim();
        String sourceLanguage = requestedSourceLanguage == null || requestedSourceLanguage.equals("auto")
                ? sender.sourceLanguage : requestedSourceLanguage;
        List<RoomMemberEntity> active = members.findByRoomIdAndStatusAndLeftAtIsNull(id, "approved");
        Map<String, String> recipientTargets = new LinkedHashMap<>();
        for (RoomMemberEntity recipient : active) {
            if (!recipient.userId.equals(sender.userId)) {
                recipientTargets.put(recipient.userId,
                        recipient.sourceLanguage == null ? recipient.targetLanguage : recipient.sourceLanguage);
            }
        }
        Map<String, TranslationResult> translatedByLanguage = new LinkedHashMap<>();
        Set<String> targets = new java.util.LinkedHashSet<>(recipientTargets.values());
        targets.add(sender.targetLanguage);
        for (String target : targets) {
            try {
                TranslationResult result = sourceLanguage != null
                        && sourceLanguage.split("-")[0].equalsIgnoreCase(target.split("-")[0])
                        ? new TranslationResult(text, sourceLanguage, "same-language", "none")
                        : translator.translate(new TranslationInput(text, sourceLanguage, target));
                translatedByLanguage.put(target, result);
            } catch (TranslationFailure exception) {
                int status = "PROVIDER_NOT_CONFIGURED".equals(exception.code) ? 503 : 502;
                throw new ApiException(HttpStatus.valueOf(status), exception.code, exception.getMessage());
            }
        }
        RoomEntity roomForWrite = activeRoomForUpdate(id);
        if (utteranceId != null && (!roomForWrite.realtimeEnabled || !sourceConsented)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN",
                    "Speech recognition is not enabled for this member.");
        }
        LocalDateTime createdAt = AuthService.utcNow();
        RoomChatMessageEntity message = new RoomChatMessageEntity();
        message.id = UUID.randomUUID().toString();
        message.roomId = id;
        message.senderId = sender.userId;
        message.sourceText = text;
        message.sourceLanguage = sourceLanguage;
        message.audioSource = audioSource == null ? "text" : audioSource;
        message.status = "PENDING";
        message.createdAt = createdAt;
        messages.save(message);
        try {
            for (Map.Entry<String, String> recipient : recipientTargets.entrySet()) {
                TranslationResult translated = translatedByLanguage.get(recipient.getValue());
                persistChatTranslation(message.id, recipient.getKey(), recipient.getValue(), translated.translatedText());
                operations.publish(id, "events", chatEvent(message, sender.userId, recipient.getKey(), recipient.getValue(),
                        translated, createdAt, utteranceId));
            }
            TranslationResult senderTranslation = translatedByLanguage.get(sender.targetLanguage);
            persistChatTranslation(message.id, sender.userId, sender.targetLanguage, senderTranslation.translatedText());
            message.sourceLanguage = senderTranslation.detectedSourceLanguage() == null
                    ? sourceLanguage : senderTranslation.detectedSourceLanguage();
            message.status = "COMPLETED";
            messages.save(message);
            if (utteranceId != null) {
                operations.publish(id, "events", chatEvent(message, sender.userId, sender.userId,
                        sender.targetLanguage, senderTranslation, createdAt, utteranceId));
            }
            Map<String, Object> response = new LinkedHashMap<>();
            response.put("messageId", message.id);
            if (message.sourceLanguage != null) response.put("sourceLanguage", message.sourceLanguage);
            response.put("targetLanguage", sender.targetLanguage);
            response.put("translatedText", senderTranslation.translatedText());
            response.put("createdAt", iso(createdAt));
            return org.springframework.http.ResponseEntity.status(HttpStatus.ACCEPTED).body(response);
        } catch (RuntimeException exception) {
            message.status = "FAILED";
            messages.save(message);
            throw exception;
        }
    }
    public Map<String, Object> chatHistory(HttpServletRequest request, String id,
            String before) {
        UserEntity user = auth.requireVerifiedUser(request);
        RoomMemberEntity member = members.findByRoomIdAndUserId(id, user.id)
                .filter(value -> (value.status.equals("approved") && value.leftAt == null)
                        || (value.status.equals("left") && value.leftAt != null))
                .orElseThrow(() -> new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN",
                        "You are not allowed to view this room history."));
        LocalDateTime beforeTime = null;
        if (before != null) {
            RoomChatMessageEntity cursor = messages.findById(before)
                    .filter(value -> value.roomId.equals(member.roomId))
                    .orElseThrow(() -> invalid("Chat history cursor is invalid."));
            beforeTime = cursor.createdAt;
        }
        List<RoomChatMessageEntity> page = (beforeTime == null
                ? messages.findByRoomIdOrderByCreatedAtDesc(id, PageRequest.of(0, 101))
                : messages.findByRoomIdAndCreatedAtLessThanOrderByCreatedAtDesc(
                        id, beforeTime, PageRequest.of(0, 101)));
        boolean hasMore = page.size() > 100;
        List<Map<String, Object>> result = new ArrayList<>();
        for (RoomChatMessageEntity item : page.stream().limit(100).sorted(Comparator.comparing(value -> value.createdAt)).toList()) {
            RoomChatTranslationEntity translation = chatTranslations.findByMessageIdAndRecipientId(item.id, user.id).orElse(null);
            Map<String, Object> value = new LinkedHashMap<>();
            value.put("messageId", item.id);
            value.put("senderId", item.senderId == null ? "" : item.senderId);
            value.put("sourceText", item.sourceText);
            value.put("sourceLanguage", item.sourceLanguage);
            value.put("audioSource", item.audioSource);
            value.put("targetLanguage", translation == null ? null : translation.targetLanguage);
            value.put("translatedText", translation == null ? null : translation.translatedText);
            value.put("translationStatus", item.status.equals("PENDING") ? "pending"
                    : item.status.equals("FAILED") ? "failed"
                    : translation == null ? "unavailable" : "complete");
            value.put("createdAt", iso(item.createdAt));
            result.add(value);
        }
        return Map.of("hasMore", hasMore, "messages", result);
    }
    public Map<String, Object> livekitToken(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        RoomEntity room = activeRoom(id);
        RoomMemberEntity member = activeMember(id, user.id);
        if (room.locked && !room.hostId.equals(user.id)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "Room membership is not active.");
        }
        if (properties.livekit().apiKey() == null || properties.livekit().apiKey().isBlank()
                || properties.livekit().apiSecret() == null || properties.livekit().apiSecret().isBlank()) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "PROVIDER_NOT_CONFIGURED", "LiveKit is not configured.");
        }
        return Map.of("token", liveKit.participantToken(member, user.id), "url", liveKit.publicUrl(), "expiresIn", 60);
    }
    public Map<String, Object> eventTicket(HttpServletRequest request, String id) {
        SessionContext session = auth.requireSession(request);
        activeMember(id, session.user().id);
        if (rooms.findById(id).filter(value -> value.closedAt == null).isEmpty()) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "Room membership is not active.");
        }
        String ticket = AuthService.randomToken();
        String ticketKey = "room:ws-ticket:" + AuthService.hash(ticket);
        Boolean stored = redis.opsForValue().setIfAbsent(
                ticketKey, operations.encode(Map.of("roomId", id, "userId", session.user().id, "sessionId", session.session().id)),
                java.time.Duration.ofSeconds(60));
        if (!Boolean.TRUE.equals(stored)) {
            throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "UNAVAILABLE", "Could not create a room connection.");
        }
        return Map.of("ticket", ticket, "expiresIn", 60);
    }
    @Transactional
    public Map<String, Object> details(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        RoomEntity room = activeRoom(id);
        RoomMemberEntity member = activeMember(id, user.id);
        if (!member.languagePreferencesSet) {
            member.sourceLanguage = member.role.equals("host") ? room.sourceLanguage : room.targetLanguage;
            member.targetLanguage = member.role.equals("host") ? room.targetLanguage : room.sourceLanguage;
            member.languagePreferencesSet = true;
            members.save(member);
        }
        List<Map<String, Object>> activeMembers = members.findByRoomIdAndStatusAndLeftAtIsNull(id, "approved")
                .stream().map(item -> Map.<String, Object>of(
                        "userId", item.userId,
                        "role", item.role,
                        "sttConsent", item.sttConsent,
                        "receiveCaptions", item.receiveCaptions,
                        "targetLanguage", item.targetLanguage
                )).toList();
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("id", room.id);
        response.put("code", room.code);
        response.put("name", room.name);
        response.put("roomSourceLanguage", room.sourceLanguage);
        response.put("roomTargetLanguage", room.targetLanguage);
        response.put("locked", room.locked);
        response.put("realtimeEnabled", room.realtimeEnabled);
        response.put("realtimeAvailable", properties.translation().geminiApiKey() != null
                && !properties.translation().geminiApiKey().isBlank());
        response.put("role", member.role);
        response.put("sttConsent", member.sttConsent);
        response.put("systemAudioConsent", member.systemAudioConsent);
        response.put("noiseFilterEnabled", member.noiseFilterEnabled);
        response.put("receiveCaptions", member.receiveCaptions);
        response.put("sourceLanguage", member.sourceLanguage);
        response.put("targetLanguage", member.targetLanguage);
        response.put("languagePreferencesSet", member.languagePreferencesSet);
        response.put("preferredLanguage", user.preferredLanguage);
        response.put("members", activeMembers);
        return response;
    }

    private static boolean isRoomLanguage(RoomEntity room, String language) {
        return language != null && (language.equals(room.sourceLanguage) || language.equals(room.targetLanguage));
    }

    private RoomMemberEntity activeMember(String roomId, String userId) {
        return members.findByRoomIdAndUserIdAndStatusAndLeftAtIsNull(roomId, userId, "approved")
                .stream().findFirst()
                .orElseThrow(() -> new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "You are not an active room member."));
    }

    private RoomEntity activeRoom(String roomId) {
        LocalDateTime now = AuthService.utcNow();
        return rooms.findById(roomId)
                .filter(room -> room.closedAt == null && room.expiresAt.isAfter(now))
                .orElseThrow(() -> new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "Room is unavailable."));
    }

    private RoomEntity activeRoomForUpdate(String roomId) {
        LocalDateTime now = AuthService.utcNow();
        return rooms.findByIdForUpdate(roomId)
                .filter(room -> room.closedAt == null && room.expiresAt.isAfter(now))
                .orElseThrow(() -> new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "Room is unavailable."));
    }

    private void persistChatTranslation(String messageId, String recipientId, String targetLanguage, String text) {
        RoomChatTranslationEntity translation = new RoomChatTranslationEntity();
        translation.id = UUID.randomUUID().toString();
        translation.messageId = messageId;
        translation.recipientId = recipientId;
        translation.targetLanguage = targetLanguage;
        translation.translatedText = text;
        chatTranslations.save(translation);
    }

    private Map<String, Object> chatEvent(
            RoomChatMessageEntity message, String senderId, String recipientId, String targetLanguage,
            TranslationResult translation, LocalDateTime createdAt, String utteranceId) {
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("type", "chat-message");
        event.put("messageId", message.id);
        event.put("senderId", senderId);
        event.put("recipientId", recipientId);
        event.put("sourceText", message.sourceText);
        event.put("sourceLanguage", translation.detectedSourceLanguage() == null
                ? message.sourceLanguage : translation.detectedSourceLanguage());
        event.put("targetLanguage", targetLanguage);
        event.put("translatedText", translation.translatedText());
        event.put("audioSource", message.audioSource);
        event.put("createdAt", iso(createdAt));
        if (utteranceId != null) event.put("utteranceId", utteranceId);
        return event;
    }

    private static String iso(LocalDateTime value) {
        return value.toInstant(ZoneOffset.UTC).toString();
    }

    private static byte[] randomBytes(int size) {
        byte[] bytes = new byte[size];
        new java.security.SecureRandom().nextBytes(bytes);
        return bytes;
    }

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_INPUT", message);
    }

    private static ApiException notFound(String message) {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", message);
    }
}

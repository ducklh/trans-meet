package io.transmeet.controller;

import io.transmeet.entity.*;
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
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import static io.transmeet.dto.ApiDtos.*;
import io.transmeet.service.RoomApplicationService;

@RestController
@RequestMapping("/api/v1/rooms")
public class RoomController {
    private final RoomApplicationService service;

    public RoomController(RoomApplicationService service) {
        this.service = service;
    }

    @PostMapping
    org.springframework.http.ResponseEntity<Map<String, Object>> create(
            HttpServletRequest request, @RequestBody(required = false) CreateRoomRequest body) {
        return service.create(request, body);
    }
    @GetMapping
    Map<String, Object> list(HttpServletRequest request) {
        return service.list(request);
    }
    @PatchMapping("/{id}")
    Map<String, String> rename(HttpServletRequest request, @PathVariable String id,
            @RequestBody(required = false) RoomNameRequest body) {
        return service.rename(request, id, body);
    }
    @DeleteMapping("/{id}")
    Map<String, Boolean> delete(HttpServletRequest request, @PathVariable String id) {
        return service.delete(request, id);
    }
    @PostMapping("/join")
    org.springframework.http.ResponseEntity<Map<String, Object>> join(
            HttpServletRequest request, @RequestBody(required = false) JoinRoomRequest body) {
        return service.join(request, body);
    }
    @PostMapping("/{id}/rejoin")
    Map<String, String> rejoin(HttpServletRequest request, @PathVariable String id) {
        return service.rejoin(request, id);
    }
    @GetMapping("/{id}/membership")
    Map<String, Object> membership(HttpServletRequest request, @PathVariable String id) {
        return service.membership(request, id);
    }
    @PostMapping("/{id}/approve")
    Map<String, Integer> approve(HttpServletRequest request, @PathVariable String id,
            @RequestBody(required = false) ApproveMemberRequest body) {
        return service.approve(request, id, body);
    }
    @GetMapping("/{id}/pending")
    Map<String, Object> pending(HttpServletRequest request, @PathVariable String id) {
        return service.pending(request, id);
    }
    @PostMapping("/{id}/lock")
    Map<String, Boolean> lock(HttpServletRequest request, @PathVariable String id,
            @RequestBody(required = false) LockRoomRequest body) {
        return service.lock(request, id, body);
    }
    @PostMapping("/{id}/rotate-invite")
    Map<String, String> rotateInvite(HttpServletRequest request, @PathVariable String id) {
        return service.rotateInvite(request, id);
    }
    @PostMapping("/{id}/leave")
    Map<String, Boolean> leave(HttpServletRequest request, @PathVariable String id) {
        return service.leave(request, id);
    }
    @PostMapping("/{id}/kick")
    Map<String, Boolean> kick(HttpServletRequest request, @PathVariable String id,
            @RequestBody(required = false) KickMemberRequest body) {
        return service.kick(request, id, body);
    }
    @PostMapping("/{id}/close")
    Map<String, Boolean> close(HttpServletRequest request, @PathVariable String id) {
        return service.close(request, id);
    }
    @PatchMapping("/{id}/realtime")
    Map<String, Boolean> realtime(HttpServletRequest request, @PathVariable String id,
            @RequestBody(required = false) RealtimeRequest body) {
        return service.realtime(request, id, body);
    }
    @PatchMapping("/{id}/preferences")
    Map<String, Object> preferences(HttpServletRequest request, @PathVariable String id,
            @RequestBody(required = false) RoomPreferencesRequest body) {
        return service.preferences(request, id, body);
    }
    @PostMapping("/{id}/chat")
    org.springframework.http.ResponseEntity<Map<String, Object>> sendChat(
            HttpServletRequest request, @PathVariable String id, @RequestBody(required = false) ChatSendRequest body) {
        return service.sendChat(request, id, body);
    }
    @GetMapping("/{id}/chat")
    Map<String, Object> chatHistory(HttpServletRequest request, @PathVariable String id,
            @RequestParam(required = false) String before) {
        return service.chatHistory(request, id, before);
    }
    @PostMapping("/{id}/livekit-token")
    Map<String, Object> livekitToken(HttpServletRequest request, @PathVariable String id) {
        return service.livekitToken(request, id);
    }
    @PostMapping("/{id}/events-ticket")
    Map<String, Object> eventTicket(HttpServletRequest request, @PathVariable String id) {
        return service.eventTicket(request, id);
    }
    @GetMapping("/{id}")
    Map<String, Object> details(HttpServletRequest request, @PathVariable String id) {
        return service.details(request, id);
    }
}

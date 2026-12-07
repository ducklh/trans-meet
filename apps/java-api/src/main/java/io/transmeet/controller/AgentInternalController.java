package io.transmeet.controller;

import static io.transmeet.dto.ApiDtos.AgentRoomState;
import static io.transmeet.dto.ApiDtos.AgentSpeechChatRequest;

import io.transmeet.service.AgentInternalService;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.http.ResponseEntity;

@RestController
@RequestMapping("/api/v1/internal/agent/rooms")
public class AgentInternalController {
    private final AgentInternalService service;

    public AgentInternalController(AgentInternalService service) {
        this.service = service;
    }

    @GetMapping("/{roomId}")
    public AgentRoomState state(
            @PathVariable String roomId,
            @RequestHeader(name = "X-Internal-Token", required = false) String token) {
        return service.state(roomId, token);
    }

    @PostMapping("/{roomId}/chat")
    public ResponseEntity<Map<String, Object>> sendSpeechChat(
            @PathVariable String roomId,
            @RequestBody(required = false) AgentSpeechChatRequest body,
            @RequestHeader(name = "X-Internal-Token", required = false) String token) {
        return service.sendSpeechChat(roomId, body, token);
    }
}

package io.transmeet.controller;

import static io.transmeet.dto.ApiDtos.AgentRoomState;

import io.transmeet.service.AgentInternalService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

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
}

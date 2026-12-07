package io.transmeet.controller;

import io.transmeet.service.HealthService;
import io.transmeet.service.HealthService.HealthResponse;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class HealthController {
    private final HealthService health;

    public HealthController(HealthService health) {
        this.health = health;
    }

    @GetMapping("/health/live")
    public HealthResponse live() {
        return health.live();
    }

    @GetMapping("/health/ready")
    public ResponseEntity<HealthResponse> ready() {
        return health.ready();
    }
}

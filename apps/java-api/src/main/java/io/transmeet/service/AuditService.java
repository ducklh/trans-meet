package io.transmeet.service;

import io.transmeet.exception.ApiException;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import io.transmeet.exception.ApiException;
import io.transmeet.repository.*;

import java.time.ZoneOffset;
import java.util.UUID;
import org.springframework.stereotype.Service;

@Service
public class AuditService {
    private final AuditEventRepository events;

    public AuditService(AuditEventRepository events) {
        this.events = events;
    }

    public void record(String action, String actorId, String resourceId) {
        AuditEventEntity event = new AuditEventEntity();
        event.id = UUID.randomUUID().toString();
        event.action = action;
        event.actorId = actorId;
        event.resourceId = resourceId;
        event.createdAt = AuthService.utcNow();
        events.save(event);
    }
}

package io.transmeet.entity;

import java.time.LocalDateTime;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "AuditEvent", indexes = @Index(name = "AuditEvent_createdAt_idx", columnList = "createdAt"))
public class AuditEventEntity {
    @Id public String id;
    public String actorId;
    @Column(nullable = false) public String action;
    public String resourceId;
    @Column(nullable = false) public LocalDateTime createdAt;
    public AuditEventEntity() {}
}

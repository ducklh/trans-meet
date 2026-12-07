package io.transmeet.entity;

import java.time.LocalDateTime;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "Session", indexes = @Index(name = "Session_userId_revokedAt_idx", columnList = "userId, revokedAt"))
public class SessionEntity {
    @Id public String id;
    @Column(nullable = false) public String userId;
    @Column(nullable = false) public String tokenHash;
    @Column(nullable = false) public String csrfHash;
    @Column(nullable = false) public LocalDateTime createdAt;
    @Column(nullable = false) public LocalDateTime lastSeenAt;
    @Column(nullable = false) public LocalDateTime idleExpires;
    @Column(nullable = false) public LocalDateTime expiresAt;
    public LocalDateTime revokedAt;
    public SessionEntity() {}
}

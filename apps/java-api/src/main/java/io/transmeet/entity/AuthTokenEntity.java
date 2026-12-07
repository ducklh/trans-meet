package io.transmeet.entity;

import java.time.LocalDateTime;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "AuthToken", indexes = @Index(name = "AuthToken_userId_kind_idx", columnList = "userId, kind"))
public class AuthTokenEntity {
    @Id public String id;
    @Column(nullable = false) public String userId;
    @Column(nullable = false) public String tokenHash;
    @Column(nullable = false) public String kind;
    @Column(nullable = false) public LocalDateTime expiresAt;
    public LocalDateTime usedAt;
    public AuthTokenEntity() {}
}

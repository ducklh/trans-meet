package io.transmeet.entity;

import java.time.LocalDateTime;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "RoomInvite", indexes = @Index(name = "RoomInvite_tokenHash_key", columnList = "tokenHash", unique = true))
public class RoomInviteEntity {
    @Id public String id;
    @Column(nullable = false) public String roomId;
    @Column(nullable = false) public String tokenHash;
    @Column(nullable = false) public LocalDateTime expiresAt;
    public LocalDateTime revokedAt;
    public RoomInviteEntity() {}
}

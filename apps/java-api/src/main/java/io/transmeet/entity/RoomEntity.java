package io.transmeet.entity;

import java.time.LocalDateTime;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "Room", indexes = @Index(name = "Room_hostId_createdAt_idx", columnList = "hostId, createdAt"))
public class RoomEntity {
    @Id public String id;
    @Column(nullable = false) public String code;
    @Column(nullable = false) public String hostId;
    @Column(nullable = false) public String name;
    @Column(nullable = false) public String sourceLanguage;
    @Column(nullable = false) public String targetLanguage;
    public String passwordHash;
    @Column(nullable = false) public boolean lobbyEnabled;
    @Column(nullable = false) public boolean locked;
    @Column(nullable = false) public boolean realtimeEnabled;
    public String realtimeDispatchId;
    public LocalDateTime closedAt;
    @Column(nullable = false) public int authVersion;
    @Column(nullable = false) public LocalDateTime createdAt;
    @Column(nullable = false) public LocalDateTime expiresAt;
    public RoomEntity() {}
}

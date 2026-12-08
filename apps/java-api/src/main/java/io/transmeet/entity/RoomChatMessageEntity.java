package io.transmeet.entity;

import java.time.LocalDateTime;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "RoomChatMessage", indexes = @Index(name = "RoomChatMessage_roomId_createdAt_idx", columnList = "roomId, createdAt"))
public class RoomChatMessageEntity {
    @Id public String id;
    @Column(nullable = false) public String roomId;
    public String senderId;
    @Column(nullable = false, columnDefinition = "TEXT") public String sourceText;
    public String sourceLanguage;
    @Column(nullable = false) public String audioSource;
    @Column(nullable = false) public String status;
    @Column(nullable = false) public LocalDateTime createdAt;
    public RoomChatMessageEntity() {}
}

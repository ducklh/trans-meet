package io.transmeet.entity;

import java.time.LocalDateTime;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "RoomChatTranslation", uniqueConstraints =
        @UniqueConstraint(name = "RoomChatTranslation_messageId_recipientId_key", columnNames = {"messageId", "recipientId"}))
public class RoomChatTranslationEntity {
    @Id public String id;
    @Column(nullable = false) public String messageId;
    @Column(nullable = false) public String recipientId;
    @Column(nullable = false) public String targetLanguage;
    @Column(nullable = false, columnDefinition = "TEXT") public String translatedText;
    public RoomChatTranslationEntity() {}
}

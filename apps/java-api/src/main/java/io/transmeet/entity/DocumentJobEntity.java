package io.transmeet.entity;

import java.time.LocalDateTime;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "DocumentJob", indexes = {
        @Index(name = "DocumentJob_userId_createdAt_idx", columnList = "userId, createdAt"),
        @Index(name = "DocumentJob_status_createdAt_idx", columnList = "status, createdAt")
})
public class DocumentJobEntity {
    @Id public String id;
    @Column(nullable = false) public String userId;
    @Column(nullable = false) public String filename;
    public String incomingKey;
    public String snapshotKey;
    public String resultKey;
    @Column(nullable = false) public String status;
    public String sourceLanguage;
    @Column(nullable = false) public String targetLanguage;
    @Column(nullable = false) public String mimeType;
    @Column(nullable = false) public int sizeBytes;
    public String sha256;
    @Column(nullable = false) public int progress;
    public String errorCode;
    @Column(nullable = false) public LocalDateTime createdAt;
    @Column(nullable = false) public LocalDateTime expiresAt;
    public LocalDateTime deletedAt;
    public DocumentJobEntity() {}
}

package io.transmeet.entity;

import java.time.LocalDateTime;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "TranslationRecord", indexes = @Index(name = "TranslationRecord_userId_createdAt_idx", columnList = "userId, createdAt"))
public class TranslationRecordEntity {
    @Id public String id;
    @Column(nullable = false) public String userId;
    public String sourceLanguage;
    @Column(nullable = false) public String targetLanguage;
    @Column(nullable = false, columnDefinition = "TEXT") public String sourceText;
    @Column(nullable = false, columnDefinition = "TEXT") public String translatedText;
    @Column(nullable = false) public String provider;
    @Column(nullable = false) public String model;
    @Column(nullable = false) public LocalDateTime createdAt;
    public TranslationRecordEntity() {}
}

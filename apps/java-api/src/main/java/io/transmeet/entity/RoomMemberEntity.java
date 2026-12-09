package io.transmeet.entity;

import java.time.LocalDateTime;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "RoomMember", uniqueConstraints = {
        @UniqueConstraint(name = "RoomMember_roomId_userId_key", columnNames = {"roomId", "userId"}),
        @UniqueConstraint(name = "RoomMember_livekitIdentity_key", columnNames = "livekitIdentity")
}, indexes = @Index(name = "RoomMember_roomId_status_idx", columnList = "roomId, status"))
public class RoomMemberEntity {
    @Id public String id;
    @Column(nullable = false) public String roomId;
    @Column(nullable = false) public String userId;
    @Column(nullable = false) public String role;
    @Column(nullable = false) public String status;
    @Column(nullable = false) public boolean sttConsent;
    @Column(nullable = false) public boolean systemAudioConsent;
    @Column(nullable = false) public boolean noiseFilterEnabled;
    @Column(nullable = false) public boolean receiveCaptions;
    public String sourceLanguage;
    @Column(nullable = false) public String targetLanguage;
    @Column(nullable = false) public boolean languagePreferencesSet;
    @Column(nullable = false) public String livekitIdentity;
    @Column(nullable = false) public LocalDateTime joinedAt;
    public LocalDateTime leftAt;
    public RoomMemberEntity() {}
}

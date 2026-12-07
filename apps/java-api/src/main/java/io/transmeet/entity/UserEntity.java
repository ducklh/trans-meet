package io.transmeet.entity;

import java.time.LocalDateTime;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "User", indexes = {
        @Index(name = "User_email_key", columnList = "email", unique = true)
})
public class UserEntity {
    @Id public String id;
    @Column(nullable = false) public String email;
    @Column(nullable = false) public String passwordHash;
    @Column(nullable = false) public boolean emailVerified;
    @Column(nullable = false) public String role;
    @Column(nullable = false) public boolean locked;
    public String preferredLanguage;
    @Column(nullable = false) public LocalDateTime createdAt;
    @Column(nullable = false) public LocalDateTime updatedAt;
    public UserEntity() {}
}

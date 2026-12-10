package io.transmeet.service;

import java.time.LocalDateTime;

public class AuthSession {
    public String id;
    public String userId;
    public String tokenHash;
    public String csrfHash;
    public LocalDateTime createdAt;
    public LocalDateTime lastSeenAt;
    public LocalDateTime idleExpires;
    public LocalDateTime expiresAt;
    public LocalDateTime revokedAt;

    public AuthSession() {}
}

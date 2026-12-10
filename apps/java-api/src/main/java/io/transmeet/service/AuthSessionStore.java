package io.transmeet.service;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

public interface AuthSessionStore {
    Optional<AuthSession> findById(String id);

    Optional<AuthSession> findByTokenHash(String tokenHash);

    List<AuthSession> findByUserIdAndRevokedAtIsNullAndExpiresAtAfter(String userId, LocalDateTime now);

    long countByRevokedAtIsNullAndExpiresAtAfter(LocalDateTime now);

    AuthSession save(AuthSession session);

    List<AuthSession> saveAll(Iterable<AuthSession> sessions);
}

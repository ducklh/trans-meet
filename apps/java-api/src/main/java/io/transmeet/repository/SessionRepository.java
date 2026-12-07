package io.transmeet.repository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import io.transmeet.entity.*;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface SessionRepository extends JpaRepository<SessionEntity, String> {
    Optional<SessionEntity> findByTokenHash(String tokenHash);
    List<SessionEntity> findByUserIdAndRevokedAtIsNullAndExpiresAtAfter(String userId, LocalDateTime now);
    long countByRevokedAtIsNullAndExpiresAtAfter(LocalDateTime now);
}

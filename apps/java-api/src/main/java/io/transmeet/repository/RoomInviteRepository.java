package io.transmeet.repository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import io.transmeet.entity.*;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface RoomInviteRepository extends JpaRepository<RoomInviteEntity, String> {
    Optional<RoomInviteEntity> findFirstByTokenHashAndRevokedAtIsNullAndExpiresAtAfter(String tokenHash, LocalDateTime now);
    List<RoomInviteEntity> findByRoomIdAndRevokedAtIsNull(String roomId);
}

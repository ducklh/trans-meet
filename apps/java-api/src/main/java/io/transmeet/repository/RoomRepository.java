package io.transmeet.repository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import io.transmeet.entity.*;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface RoomRepository extends JpaRepository<RoomEntity, String> {
    Optional<RoomEntity> findByCode(String code);
    List<RoomEntity> findByHostIdOrderByCreatedAtDesc(String hostId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select room from RoomEntity room where room.id = :id")
    Optional<RoomEntity> findByIdForUpdate(@Param("id") String id);
}

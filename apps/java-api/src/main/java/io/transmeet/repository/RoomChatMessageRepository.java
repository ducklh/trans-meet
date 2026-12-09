package io.transmeet.repository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import io.transmeet.entity.*;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface RoomChatMessageRepository extends JpaRepository<RoomChatMessageEntity, String> {
    long countByRoomId(String roomId);
    List<RoomChatMessageEntity> findByRoomIdOrderByCreatedAtDesc(String roomId, org.springframework.data.domain.Pageable pageable);
    List<RoomChatMessageEntity> findByRoomIdAndCreatedAtLessThanOrderByCreatedAtDesc(
            String roomId, LocalDateTime before, org.springframework.data.domain.Pageable pageable);
}

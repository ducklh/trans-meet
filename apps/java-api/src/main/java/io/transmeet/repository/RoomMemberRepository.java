package io.transmeet.repository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import io.transmeet.entity.*;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface RoomMemberRepository extends JpaRepository<RoomMemberEntity, String> {
    Optional<RoomMemberEntity> findByRoomIdAndUserId(String roomId, String userId);
    List<RoomMemberEntity> findByRoomIdAndStatusAndLeftAtIsNull(String roomId, String status);
    List<RoomMemberEntity> findByRoomIdAndStatusAndSttConsentTrueAndLeftAtIsNull(String roomId, String status);
    List<RoomMemberEntity> findByRoomIdAndUserIdAndStatusAndLeftAtIsNull(String roomId, String userId, String status);
    List<RoomMemberEntity> findByUserIdAndStatusIn(String userId, List<String> statuses);
    List<RoomMemberEntity> findByRoomIdAndStatusIn(String roomId, List<String> statuses);
    long countByRoomIdAndStatusAndLeftAtIsNullAndSttConsentTrue(String roomId, String status);
    long countByRoomIdAndStatusAndLeftAtIsNullAndSystemAudioConsentTrue(String roomId, String status);
}

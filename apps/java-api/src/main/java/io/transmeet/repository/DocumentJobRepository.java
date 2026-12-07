package io.transmeet.repository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import io.transmeet.entity.*;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface DocumentJobRepository extends JpaRepository<DocumentJobEntity, String> {
    Optional<DocumentJobEntity> findByIdAndUserIdAndDeletedAtIsNull(String id, String userId);
    List<DocumentJobEntity> findByUserId(String userId);
    List<DocumentJobEntity> findByStatusAndDeletedAtIsNullOrderByCreatedAtAsc(String status);
    List<DocumentJobEntity> findTop100ByExpiresAtLessThanEqualAndDeletedAtIsNull(LocalDateTime now);
    @org.springframework.data.jpa.repository.Modifying
    @org.springframework.transaction.annotation.Transactional
    @org.springframework.data.jpa.repository.Query(
            "update DocumentJobEntity j set j.status = :next, j.progress = :progress where j.id = :id and j.status = :expected and j.deletedAt is null")
    int transition(@Param("id") String id, @Param("expected") String expected,
            @Param("next") String next, @Param("progress") int progress);
    @org.springframework.data.jpa.repository.Modifying
    @org.springframework.transaction.annotation.Transactional
    @org.springframework.data.jpa.repository.Query(
            "update DocumentJobEntity j set j.progress = :progress where j.id = :id and j.status = 'TRANSLATING' and j.deletedAt is null")
    int updateProgress(@Param("id") String id, @Param("progress") int progress);
    @org.springframework.data.jpa.repository.Modifying
    @org.springframework.transaction.annotation.Transactional
    @org.springframework.data.jpa.repository.Query(
            "update DocumentJobEntity j set j.sha256 = :sha256, j.sizeBytes = :size where j.id = :id and j.status = 'SCANNING' and j.deletedAt is null")
    int recordScan(@Param("id") String id, @Param("sha256") String sha256, @Param("size") int size);
    @org.springframework.data.jpa.repository.Modifying
    @org.springframework.transaction.annotation.Transactional
    @org.springframework.data.jpa.repository.Query(
            "update DocumentJobEntity j set j.resultKey = :resultKey, j.progress = 100, j.status = 'COMPLETED' where j.id = :id and j.status = 'TRANSLATING' and j.deletedAt is null")
    int complete(@Param("id") String id, @Param("resultKey") String resultKey);
    @org.springframework.data.jpa.repository.Modifying
    @org.springframework.transaction.annotation.Transactional
    @org.springframework.data.jpa.repository.Query(
            "update DocumentJobEntity j set j.status = :status, j.errorCode = :errorCode where j.id = :id and j.status not in ('COMPLETED', 'DELETED') and j.deletedAt is null")
    int fail(@Param("id") String id, @Param("status") String status, @Param("errorCode") String errorCode);
    @Query(value = "SELECT * FROM \"DocumentJob\" WHERE \"status\" = 'QUEUED' AND \"deletedAt\" IS NULL ORDER BY \"createdAt\" FOR UPDATE SKIP LOCKED LIMIT 1", nativeQuery = true)
    Optional<DocumentJobEntity> claimNextQueued();
}

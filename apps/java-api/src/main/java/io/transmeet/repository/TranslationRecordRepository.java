package io.transmeet.repository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import io.transmeet.entity.*;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface TranslationRecordRepository extends JpaRepository<TranslationRecordEntity, String> {
    List<TranslationRecordEntity> findTop100ByUserIdOrderByCreatedAtDesc(String userId);
    Optional<TranslationRecordEntity> findByIdAndUserId(String id, String userId);
}

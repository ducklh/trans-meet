package io.transmeet.repository;

import io.transmeet.entity.SensitiveTermEntity;
import java.util.List;
import java.util.Optional;
import org.springframework.data.jpa.repository.JpaRepository;

public interface SensitiveTermRepository extends JpaRepository<SensitiveTermEntity, String> {
    List<SensitiveTermEntity> findAllByOrderByCreatedAtDesc();
    Optional<SensitiveTermEntity> findByTermIgnoreCase(String term);
}

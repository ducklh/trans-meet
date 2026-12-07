package io.transmeet.repository;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import io.transmeet.entity.*;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface UserRepository extends JpaRepository<UserEntity, String> {
    Optional<UserEntity> findByEmail(String email);
}

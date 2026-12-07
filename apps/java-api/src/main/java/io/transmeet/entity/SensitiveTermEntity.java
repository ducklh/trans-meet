package io.transmeet.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import java.time.LocalDateTime;

@Entity
@Table(name = "SensitiveTerm", indexes = @Index(name = "SensitiveTerm_createdAt_idx", columnList = "createdAt"))
public class SensitiveTermEntity {
    @Id public String id;
    @Column(nullable = false) public String term;
    public String createdBy;
    @Column(nullable = false) public LocalDateTime createdAt;

    public SensitiveTermEntity() {}
}

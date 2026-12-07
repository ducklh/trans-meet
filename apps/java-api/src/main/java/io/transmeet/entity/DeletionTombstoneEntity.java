package io.transmeet.entity;

import java.time.LocalDateTime;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;

@Entity
@Table(name = "DeletionTombstone")
public class DeletionTombstoneEntity {
    @Id public String id;
    @Column(nullable = false) public String subject;
    @Column(nullable = false) public LocalDateTime deletedAt;
    public DeletionTombstoneEntity() {}
}

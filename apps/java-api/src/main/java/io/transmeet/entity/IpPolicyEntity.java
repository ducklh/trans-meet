package io.transmeet.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.Table;
import java.time.LocalDateTime;

@Entity
@Table(name = "IpPolicy", indexes = @Index(name = "IpPolicy_expiresAt_idx", columnList = "expiresAt"))
public class IpPolicyEntity {
    @Id public String id;
    @Column(nullable = false) public String policyType;
    @Column(nullable = false) public String cidr;
    @Column(nullable = false) public String reason;
    public String createdBy;
    @Column(nullable = false) public LocalDateTime createdAt;
    public LocalDateTime expiresAt;

    public IpPolicyEntity() {}
}

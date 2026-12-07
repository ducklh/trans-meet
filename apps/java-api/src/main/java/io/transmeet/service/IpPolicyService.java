package io.transmeet.service;

import io.transmeet.entity.IpPolicyEntity;
import io.transmeet.repository.IpPolicyRepository;
import java.time.LocalDateTime;
import java.util.List;
import org.springframework.stereotype.Service;

@Service
public class IpPolicyService {
    private final IpPolicyRepository policies;

    public IpPolicyService(IpPolicyRepository policies) {
        this.policies = policies;
    }

    public List<IpPolicyEntity> activePolicies() {
        LocalDateTime now = AuthService.utcNow();
        return policies.findAll().stream()
                .filter(policy -> policy.expiresAt == null || policy.expiresAt.isAfter(now))
                .toList();
    }

    public boolean permits(String address, List<IpPolicyEntity> activePolicies) {
        List<IpPolicyEntity> active = activePolicies.stream()
                .filter(policy -> policy.expiresAt == null || policy.expiresAt.isAfter(AuthService.utcNow()))
                .toList();
        if (active.stream().anyMatch(policy -> policy.policyType.equals("BLOCK")
                && IpNetwork.parse(policy.cidr).contains(address))) {
            return false;
        }
        List<IpPolicyEntity> allow = active.stream()
                .filter(policy -> policy.policyType.equals("ALLOW"))
                .toList();
        return allow.isEmpty() || allow.stream().anyMatch(policy -> IpNetwork.parse(policy.cidr).contains(address));
    }
}

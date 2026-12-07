package io.transmeet.service;

import io.transmeet.entity.AuditEventEntity;
import io.transmeet.entity.IpPolicyEntity;
import io.transmeet.entity.SensitiveTermEntity;
import io.transmeet.entity.SessionEntity;
import io.transmeet.entity.UserEntity;
import io.transmeet.exception.ApiException;
import io.transmeet.repository.AuditEventRepository;
import io.transmeet.repository.IpPolicyRepository;
import io.transmeet.repository.SensitiveTermRepository;
import io.transmeet.repository.SessionRepository;
import io.transmeet.repository.UserRepository;
import jakarta.servlet.http.HttpServletRequest;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AdminService {
    private final AuthService auth;
    private final UserRepository users;
    private final SessionRepository sessions;
    private final AuditEventRepository auditEvents;
    private final IpPolicyRepository ipPolicies;
    private final SensitiveTermRepository sensitiveTerms;
    private final IpPolicyService ipPolicyService;
    private final AuditService audit;
    private final RoomOperations rooms;

    public AdminService(
            AuthService auth,
            UserRepository users,
            SessionRepository sessions,
            AuditEventRepository auditEvents,
            IpPolicyRepository ipPolicies,
            SensitiveTermRepository sensitiveTerms,
            IpPolicyService ipPolicyService,
            AuditService audit,
            RoomOperations rooms) {
        this.auth = auth;
        this.users = users;
        this.sessions = sessions;
        this.auditEvents = auditEvents;
        this.ipPolicies = ipPolicies;
        this.sensitiveTerms = sensitiveTerms;
        this.ipPolicyService = ipPolicyService;
        this.audit = audit;
        this.rooms = rooms;
    }

    public AdminIdentity currentAdmin(HttpServletRequest request) {
        UserEntity admin = requireAdmin(request);
        audit.record("admin.session.viewed", admin.id, null);
        return new AdminIdentity(admin.id, admin.email, admin.role);
    }

    public Dashboard dashboard(HttpServletRequest request) {
        UserEntity admin = requireAdmin(request);
        LocalDateTime now = AuthService.utcNow();
        audit.record("admin.dashboard.viewed", admin.id, null);
        return new Dashboard(
                users.count(),
                users.countByLockedTrue(),
                sessions.countByRevokedAtIsNullAndExpiresAtAfter(now),
                auditEvents.count());
    }

    public List<AdminUser> searchUsers(HttpServletRequest request, String query) {
        UserEntity admin = requireAdmin(request);
        audit.record("admin.users.searched", admin.id, null);
        if (query == null || query.isBlank()) return List.of();
        String normalized = query.trim();
        if (normalized.length() < 2 || normalized.length() > 254) {
            throw invalid("Search must contain 2-254 characters.");
        }
        return users.findByEmailContainingIgnoreCaseOrderByEmailAsc(normalized, PageRequest.of(0, 25)).stream()
                .map(AdminUser::from)
                .toList();
    }

    @Transactional
    public ActionResult setUserLocked(HttpServletRequest request, String userId, boolean locked) {
        UserEntity admin = requireAdmin(request);
        UserEntity user = users.findById(userId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "User not found."));
        if (locked && admin.id.equals(user.id)) {
            throw new ApiException(HttpStatus.CONFLICT, "SELF_LOCKOUT", "You cannot lock your own account.");
        }
        if (locked && "ADMIN".equals(user.role) && users.countByRoleAndLockedFalse("ADMIN") <= 1) {
            throw new ApiException(HttpStatus.CONFLICT, "LAST_ADMIN", "The last active administrator cannot be locked.");
        }
        user.locked = locked;
        user.updatedAt = AuthService.utcNow();
        users.save(user);
        audit.record(locked ? "admin.user.locked" : "admin.user.unlocked", admin.id, user.id);
        if (locked) {
            LocalDateTime now = AuthService.utcNow();
            List<SessionEntity> activeSessions = sessions
                    .findByUserIdAndRevokedAtIsNullAndExpiresAtAfter(user.id, now);
            activeSessions.forEach(session -> session.revokedAt = now);
            sessions.saveAll(activeSessions);
            rooms.disconnectUser(user.id);
        }
        return new ActionResult(true);
    }

    @Transactional
    public ActionResult revokeUserSessions(HttpServletRequest request, String userId) {
        UserEntity admin = requireAdmin(request);
        users.findById(userId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "User not found."));
        LocalDateTime now = AuthService.utcNow();
        List<SessionEntity> activeSessions = sessions
                .findByUserIdAndRevokedAtIsNullAndExpiresAtAfter(userId, now);
        boolean self = admin.id.equals(userId);
        List<SessionEntity> revoked = new ArrayList<>();
        for (SessionEntity session : activeSessions) {
            if (!self || !session.id.equals(auth.resolveSession(request).session().id)) {
                session.revokedAt = now;
                revoked.add(session);
            }
        }
        sessions.saveAll(revoked);
        audit.record("admin.user.sessions_revoked", admin.id, userId);
        rooms.disconnectUser(userId);
        return new ActionResult(true);
    }

    public List<IpPolicy> listIpPolicies(HttpServletRequest request) {
        UserEntity admin = requireAdmin(request);
        audit.record("admin.ip_policies.viewed", admin.id, null);
        return ipPolicies.findAll().stream()
                .sorted((left, right) -> right.createdAt.compareTo(left.createdAt))
                .map(IpPolicy::from)
                .toList();
    }

    @Transactional
    public IpPolicy createIpPolicy(HttpServletRequest request, CreateIpPolicy body) {
        UserEntity admin = requireAdmin(request);
        if (body == null || body.policyType() == null
                || !List.of("ALLOW", "BLOCK").contains(body.policyType().toUpperCase(Locale.ROOT))) {
            throw invalid("Policy type must be ALLOW or BLOCK.");
        }
        String cidr;
        try {
            cidr = IpNetwork.parse(body.cidr()).canonicalCidr();
        } catch (IllegalArgumentException exception) {
            throw invalid("Provide a valid IP address or CIDR range.");
        }
        String reason = body.reason() == null ? "" : body.reason().trim();
        if (reason.length() < 3 || reason.length() > 500) {
            throw invalid("Reason must contain 3-500 characters.");
        }
        LocalDateTime expiresAt = parseExpiry(body.expiresAt());
        IpPolicyEntity policy = new IpPolicyEntity();
        policy.id = UUID.randomUUID().toString();
        policy.policyType = body.policyType().toUpperCase(Locale.ROOT);
        policy.cidr = cidr;
        policy.reason = reason;
        policy.createdBy = admin.id;
        policy.createdAt = AuthService.utcNow();
        policy.expiresAt = expiresAt;
        List<IpPolicyEntity> proposed = new ArrayList<>(ipPolicies.findAll());
        proposed.add(policy);
        assertAdminRemainsAllowed(request, proposed);
        ipPolicies.save(policy);
        audit.record("admin.ip_policy.created", admin.id, policy.id);
        return IpPolicy.from(policy);
    }

    @Transactional
    public ActionResult deleteIpPolicy(HttpServletRequest request, String policyId) {
        UserEntity admin = requireAdmin(request);
        IpPolicyEntity existing = ipPolicies.findById(policyId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "IP policy not found."));
        List<IpPolicyEntity> proposed = ipPolicies.findAll().stream()
                .filter(policy -> !policy.id.equals(policyId))
                .toList();
        assertAdminRemainsAllowed(request, proposed);
        ipPolicies.delete(existing);
        audit.record("admin.ip_policy.deleted", admin.id, policyId);
        return new ActionResult(true);
    }

    public List<SensitiveTerm> listSensitiveTerms(HttpServletRequest request) {
        UserEntity admin = requireAdmin(request);
        audit.record("admin.sensitive_terms.viewed", admin.id, null);
        return sensitiveTerms.findAllByOrderByCreatedAtDesc().stream()
                .map(SensitiveTerm::from)
                .toList();
    }

    @Transactional
    public SensitiveTerm createSensitiveTerm(HttpServletRequest request, CreateSensitiveTerm body) {
        UserEntity admin = requireAdmin(request);
        String term = body == null || body.term() == null ? "" : body.term().trim();
        if (term.isBlank() || term.length() > 120 || term.matches("(?i).*\\[(?:MASK|TERM)_\\d+].*")) {
            throw invalid("Sensitive term must contain 1-120 characters and cannot use reserved placeholders.");
        }
        if (sensitiveTerms.findByTermIgnoreCase(term).isPresent()) {
            throw new ApiException(HttpStatus.CONFLICT, "ALREADY_EXISTS", "Sensitive term already exists.");
        }
        SensitiveTermEntity entity = new SensitiveTermEntity();
        entity.id = UUID.randomUUID().toString();
        entity.term = term;
        entity.createdBy = admin.id;
        entity.createdAt = AuthService.utcNow();
        try {
            sensitiveTerms.saveAndFlush(entity);
        } catch (DataIntegrityViolationException exception) {
            throw new ApiException(HttpStatus.CONFLICT, "ALREADY_EXISTS", "Sensitive term already exists.");
        }
        audit.record("admin.sensitive_term.created", admin.id, entity.id);
        return SensitiveTerm.from(entity);
    }

    @Transactional
    public ActionResult deleteSensitiveTerm(HttpServletRequest request, String termId) {
        UserEntity admin = requireAdmin(request);
        SensitiveTermEntity entity = sensitiveTerms.findById(termId)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "Sensitive term not found."));
        sensitiveTerms.delete(entity);
        audit.record("admin.sensitive_term.deleted", admin.id, termId);
        return new ActionResult(true);
    }

    public List<AuditEntry> listAuditEvents(HttpServletRequest request, int requestedLimit) {
        UserEntity admin = requireAdmin(request);
        audit.record("admin.audit_log.viewed", admin.id, null);
        int limit = Math.max(1, Math.min(requestedLimit, 200));
        return auditEvents.findAllByOrderByCreatedAtDesc(PageRequest.of(0, limit)).stream()
                .map(AuditEntry::from)
                .toList();
    }

    private UserEntity requireAdmin(HttpServletRequest request) {
        UserEntity user = auth.requireUser(request);
        if (!"ADMIN".equals(user.role)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "Administrator access is required.");
        }
        return user;
    }

    private void assertAdminRemainsAllowed(HttpServletRequest request, List<IpPolicyEntity> proposed) {
        Object value = request.getAttribute("transmeet.clientIp");
        String address = value instanceof String ip ? ip : request.getRemoteAddr();
        if (!ipPolicyService.permits(address, proposed)) {
            throw new ApiException(HttpStatus.CONFLICT, "IP_POLICY_WOULD_LOCK_OUT",
                    "This policy would block your current administrator session.");
        }
    }

    private LocalDateTime parseExpiry(String value) {
        if (value == null || value.isBlank()) return null;
        try {
            LocalDateTime expiresAt = OffsetDateTime.parse(value).withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime();
            if (!expiresAt.isAfter(AuthService.utcNow())) throw invalid("Expiry must be in the future.");
            return expiresAt;
        } catch (java.time.format.DateTimeParseException exception) {
            throw invalid("Expiry must be an ISO-8601 timestamp with a timezone.");
        }
    }

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_INPUT", message);
    }

    public record AdminIdentity(String id, String email, String role) {}
    public record Dashboard(long users, long lockedUsers, long activeSessions, long auditEvents) {}
    public record AdminUser(String id, String email, boolean emailVerified, String role, boolean locked, String createdAt) {
        static AdminUser from(UserEntity user) {
            return new AdminUser(user.id, user.email, user.emailVerified, user.role, user.locked, iso(user.createdAt));
        }
    }
    public record CreateIpPolicy(String policyType, String cidr, String reason, String expiresAt) {}
    public record IpPolicy(String id, String policyType, String cidr, String reason, String createdAt, String expiresAt) {
        static IpPolicy from(IpPolicyEntity entity) {
            return new IpPolicy(entity.id, entity.policyType, entity.cidr, entity.reason,
                    iso(entity.createdAt), entity.expiresAt == null ? null : iso(entity.expiresAt));
        }
    }
    public record CreateSensitiveTerm(String term) {}
    public record SensitiveTerm(String id, String term, String createdAt) {
        static SensitiveTerm from(SensitiveTermEntity entity) {
            return new SensitiveTerm(entity.id, entity.term, iso(entity.createdAt));
        }
    }
    public record AuditEntry(String id, String actorId, String action, String resourceId, String createdAt) {
        static AuditEntry from(AuditEventEntity entity) {
            return new AuditEntry(entity.id, entity.actorId, entity.action, entity.resourceId, iso(entity.createdAt));
        }
    }
    public record ActionResult(boolean success) {}

    private static String iso(LocalDateTime value) {
        return value.toInstant(ZoneOffset.UTC).toString();
    }
}

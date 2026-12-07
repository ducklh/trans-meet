package io.transmeet;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.transmeet.entity.SessionEntity;
import io.transmeet.entity.AuditEventEntity;
import io.transmeet.entity.UserEntity;
import io.transmeet.exception.ApiException;
import io.transmeet.repository.AuditEventRepository;
import io.transmeet.repository.IpPolicyRepository;
import io.transmeet.repository.SensitiveTermRepository;
import io.transmeet.repository.SessionRepository;
import io.transmeet.repository.UserRepository;
import io.transmeet.service.AdminService;
import io.transmeet.service.AuditService;
import io.transmeet.service.AuthService;
import io.transmeet.service.IpPolicyService;
import io.transmeet.service.RoomOperations;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.Optional;
import java.time.LocalDateTime;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.ArgumentCaptor;
import org.mockito.junit.jupiter.MockitoExtension;

@ExtendWith(MockitoExtension.class)
class AdminServiceTest {
    @Mock AuthService auth;
    @Mock UserRepository users;
    @Mock SessionRepository sessions;
    @Mock AuditEventRepository auditEvents;
    @Mock IpPolicyRepository ipPolicies;
    @Mock SensitiveTermRepository sensitiveTerms;
    @Mock IpPolicyService ipPolicyService;
    @Mock AuditEventRepository events;
    @Mock RoomOperations rooms;
    @Mock HttpServletRequest request;
    private AdminService service;
    private UserEntity admin;

    @BeforeEach
    void setUp() {
        service = new AdminService(
                auth, users, sessions, auditEvents, ipPolicies, sensitiveTerms,
                ipPolicyService, new AuditService(events), rooms);
        admin = new UserEntity();
        admin.id = "admin-1";
        admin.email = "admin@example.test";
        admin.role = "ADMIN";
        when(auth.requireUser(request)).thenReturn(admin);
    }

    @Test
    void rejectsNonAdminAtTheServiceBoundary() {
        UserEntity member = new UserEntity();
        member.role = "USER";
        when(auth.requireUser(request)).thenReturn(member);

        ApiException error = assertThrows(ApiException.class, () -> service.searchUsers(request, "user"));

        assertEquals(403, error.status().value());
    }

    @Test
    void lockingUserRevokesActiveSessions() {
        UserEntity target = new UserEntity();
        target.id = "user-2";
        target.role = "USER";
        SessionEntity session = new SessionEntity();
        session.id = "session-1";
        session.userId = target.id;
        when(users.findById(target.id)).thenReturn(Optional.of(target));
        when(sessions.findByUserIdAndRevokedAtIsNullAndExpiresAtAfter(
                org.mockito.ArgumentMatchers.eq(target.id), any(LocalDateTime.class)))
                .thenReturn(List.of(session));

        service.setUserLocked(request, target.id, true);

        assertEquals(true, target.locked);
        assertNotNull(session.revokedAt);
        verify(users).save(target);
        verify(sessions).saveAll(List.of(session));
        verify(rooms).disconnectUser(target.id);
        ArgumentCaptor<AuditEventEntity> event = ArgumentCaptor.forClass(AuditEventEntity.class);
        verify(events).save(event.capture());
        assertEquals("admin.user.locked", event.getValue().action);
        assertEquals(admin.id, event.getValue().actorId);
    }

    @Test
    void preventsAdminLockingTheirOwnAccount() {
        when(users.findById(admin.id)).thenReturn(Optional.of(admin));

        ApiException error = assertThrows(
                ApiException.class, () -> service.setUserLocked(request, admin.id, true));

        assertEquals("SELF_LOCKOUT", error.code());
        verify(users, never()).save(any());
    }

    @Test
    void rejectsIpPolicyThatWouldBlockTheCurrentAdmin() {
        when(request.getAttribute("transmeet.clientIp")).thenReturn("198.51.100.8");
        when(ipPolicies.findAll()).thenReturn(List.of());
        when(ipPolicyService.permits(eq("198.51.100.8"), anyList()))
                .thenReturn(false);

        ApiException error = assertThrows(ApiException.class, () -> service.createIpPolicy(
                request, new AdminService.CreateIpPolicy("BLOCK", "198.51.100.8", "Incident response", null)));

        assertEquals("IP_POLICY_WOULD_LOCK_OUT", error.code());
        verify(ipPolicies, never()).save(any());
    }
}

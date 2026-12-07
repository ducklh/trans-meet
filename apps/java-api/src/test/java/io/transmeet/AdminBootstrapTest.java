package io.transmeet;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import io.transmeet.config.TransMeetProperties;
import io.transmeet.entity.UserEntity;
import io.transmeet.repository.UserRepository;
import io.transmeet.service.AdminBootstrap;
import io.transmeet.service.AuditService;
import io.transmeet.service.AuthService;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.boot.ApplicationArguments;
import org.springframework.security.crypto.password.PasswordEncoder;

class AdminBootstrapTest {
    @Test
    void createsFirstAdminOnlyFromExplicitBootstrapCredentials() throws Exception {
        UserRepository users = mock(UserRepository.class);
        PasswordEncoder encoder = mock(PasswordEncoder.class);
        AuditService audit = mock(AuditService.class);
        String password = "unique-bootstrap-password";
        when(users.findByEmail("owner@example.test")).thenReturn(Optional.empty());
        when(encoder.encode(password)).thenReturn("encoded-hash");
        AdminBootstrap bootstrap = new AdminBootstrap(
                properties("owner@example.test", password), users, encoder, audit);

        bootstrap.run(mock(ApplicationArguments.class));

        ArgumentCaptor<UserEntity> captor = ArgumentCaptor.forClass(UserEntity.class);
        verify(users).save(captor.capture());
        UserEntity admin = captor.getValue();
        assertEquals("owner@example.test", admin.email);
        assertEquals("ADMIN", admin.role);
        assertEquals("encoded-hash", admin.passwordHash);
        assertTrue(admin.emailVerified);
        assertFalse(admin.locked);
        verify(audit).record("admin.bootstrap_configured", admin.id, admin.id);
    }

    @Test
    void doesNotSeedAnAdminWithoutExplicitCredentials() throws Exception {
        UserRepository users = mock(UserRepository.class);
        AdminBootstrap bootstrap = new AdminBootstrap(
                properties("", ""), users, mock(PasswordEncoder.class), mock(AuditService.class));

        bootstrap.run(mock(ApplicationArguments.class));

        verify(users, never()).findByEmail(org.mockito.ArgumentMatchers.anyString());
    }

    private static TransMeetProperties properties(String email, String password) {
        return new TransMeetProperties(
                "http://localhost:3000", "http://localhost:3001", false, "transmeet", 12, 2,
                null, null, null, null, null, "internal", "", email, password);
    }
}

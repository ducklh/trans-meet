package io.transmeet.service;

import io.transmeet.entity.UserEntity;
import io.transmeet.repository.UserRepository;
import io.transmeet.config.TransMeetProperties;
import java.util.Locale;
import java.util.UUID;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
public class AdminBootstrap implements ApplicationRunner {
    private final TransMeetProperties properties;
    private final UserRepository users;
    private final PasswordEncoder passwordEncoder;
    private final AuditService audit;

    public AdminBootstrap(
            TransMeetProperties properties, UserRepository users, PasswordEncoder passwordEncoder, AuditService audit) {
        this.properties = properties;
        this.users = users;
        this.passwordEncoder = passwordEncoder;
        this.audit = audit;
    }

    @Override
    @Transactional
    public void run(ApplicationArguments arguments) {
        String email = properties.bootstrapAdminEmail();
        String password = properties.bootstrapAdminPassword();
        boolean hasEmail = email != null && !email.isBlank();
        boolean hasPassword = password != null && !password.isBlank();
        if (!hasEmail && !hasPassword) return;
        if (!hasEmail || !hasPassword || password.length() < 16 || password.length() > 128) {
            throw new IllegalStateException(
                    "ADMIN_BOOTSTRAP_EMAIL and a 16-128 character ADMIN_BOOTSTRAP_PASSWORD must be configured together.");
        }
        String normalizedEmail = email.trim().toLowerCase(Locale.ROOT);
        if (!normalizedEmail.matches("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")) {
            throw new IllegalStateException("ADMIN_BOOTSTRAP_EMAIL must be a valid email address.");
        }
        UserEntity user = users.findByEmail(normalizedEmail).orElse(null);
        boolean created = user == null;
        if (created) {
            user = new UserEntity();
            user.id = UUID.randomUUID().toString();
            user.email = normalizedEmail;
            user.passwordHash = passwordEncoder.encode(password);
            user.emailVerified = true;
            user.createdAt = AuthService.utcNow();
            user.updatedAt = user.createdAt;
        } else if (!passwordEncoder.matches(password, user.passwordHash)) {
            throw new IllegalStateException(
                    "Configured bootstrap password does not match the existing account; no account was changed.");
        }
        boolean changed = created || !"ADMIN".equals(user.role) || user.locked;
        user.role = "ADMIN";
        user.locked = false;
        if (changed) {
            user.updatedAt = AuthService.utcNow();
            users.save(user);
            audit.record("admin.bootstrap_configured", user.id, user.id);
        }
    }
}

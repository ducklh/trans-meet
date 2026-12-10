package io.transmeet.service;

import io.transmeet.exception.ApiException;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import static io.transmeet.dto.ApiDtos.*;
import io.transmeet.exception.ApiException;
import io.transmeet.service.*;

import io.transmeet.repository.*;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;







@org.springframework.stereotype.Service
public class AuthApplicationService {
    private static final Set<String> SUPPORTED_LANGUAGES = Set.of("en", "vi", "ja", "ko", "zh", "fr", "de", "es");

    private final AuthService auth;
    private final UserRepository users;
    private final AuthSessionStore sessions;
    private final AuthTokenRepository tokens;
    private final AuditService audit;
    private final MailService mail;
    private final RoomOperations rooms;
    private final DeletionTombstoneRepository tombstones;

    public AuthApplicationService(
            AuthService auth,
            UserRepository users,
            AuthSessionStore sessions,
            AuthTokenRepository tokens,
            AuditService audit,
            MailService mail,
            RoomOperations rooms,
            DeletionTombstoneRepository tombstones) {
        this.auth = auth;
        this.users = users;
        this.sessions = sessions;
        this.tokens = tokens;
        this.audit = audit;
        this.mail = mail;
        this.rooms = rooms;
        this.tombstones = tombstones;
    }
    public CsrfResponse csrf(HttpServletRequest request) {
        SessionContext context = auth.requireSession(request);
        String csrf = AuthService.randomToken();
        context.session().csrfHash = AuthService.hash(csrf);
        sessions.save(context.session());
        return new CsrfResponse(csrf);
    }
    @Transactional
    public org.springframework.http.ResponseEntity<MessageResponse> register(
            @Valid RegisterRequest body) {
        String email = body == null || body.email() == null ? "" : body.email().trim().toLowerCase();
        String password = body == null || body.password() == null ? "" : body.password();
        if (email.isBlank() || email.length() > 254 || !email.matches("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")
                || password.length() < 12 || password.length() > 128) {
            throw invalid("Provide a valid email and a password of 12-128 characters.");
        }
        UserEntity user = new UserEntity();
        user.id = UUID.randomUUID().toString();
        user.email = email;
        user.passwordHash = auth.encodePassword(password);
        user.emailVerified = false;
        user.role = "USER";
        user.locked = false;
        user.createdAt = AuthService.utcNow();
        user.updatedAt = user.createdAt;
        try {
            users.saveAndFlush(user);
        } catch (DataIntegrityViolationException exception) {
            return org.springframework.http.ResponseEntity.accepted()
                    .body(new MessageResponse("If registration is available, a verification email has been sent."));
        }
        audit.record("auth.register", user.id, user.id);
        String rawToken = createToken(user.id, "verify-email", 24);
        String verificationUrl = mail.actionUrl("verify-email", rawToken);
        mail.sendActionEmail(email, "Xác minh tài khoản Trans Meet",
                "Xác minh tài khoản", "Chào mừng đến với Trans Meet",
                "Cảm ơn bạn đã đăng ký. Hãy xác minh địa chỉ email để hoàn tất thiết lập tài khoản và bắt đầu sử dụng ứng dụng.",
                "Xác minh email", verificationUrl,
                "Liên kết xác minh có hiệu lực trong 24 giờ. Nếu bạn không tạo tài khoản này, hãy bỏ qua email.",
                "Mở " + verificationUrl + " để xác minh tài khoản.");
        return org.springframework.http.ResponseEntity.accepted()
                .body(new MessageResponse("If registration is available, a verification email has been sent."));
    }
    public org.springframework.http.ResponseEntity<LoginResponse> login(
            LoginRequest body,
            HttpServletResponse response) {
        String email = body == null || body.email() == null ? "" : body.email().trim().toLowerCase();
        String password = body == null || body.password() == null ? "" : body.password();
        UserEntity user = users.findByEmail(email).orElse(null);
        boolean valid = auth.matchesPassword(password, user == null ? auth.dummyPasswordHash() : user.passwordHash);
        if (user == null || !valid) {
            audit.record("auth.login_failed", user == null ? null : user.id, null);
            throw new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHORIZED", "Invalid email or password.");
        }
        if (user.locked) {
            audit.record("auth.login_blocked", user.id, null);
            throw new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHORIZED", "Invalid email or password.");
        }
        String csrf = auth.createSession(user.id, response);
        audit.record("auth.login", user.id, null);
        return org.springframework.http.ResponseEntity.ok(new LoginResponse(userSummary(user), csrf));
    }
    public UserResponse me(HttpServletRequest request) {
        return new UserResponse(userSummary(auth.requireUser(request)));
    }
    public PreferenceResponse preferences(HttpServletRequest request, PreferenceRequest body) {
        UserEntity user = auth.requireUser(request);
        if (body == null || body.preferredLanguage() == null || !SUPPORTED_LANGUAGES.contains(body.preferredLanguage())) {
            throw invalid("Choose a supported default language.");
        }
        user.preferredLanguage = body.preferredLanguage();
        user.updatedAt = AuthService.utcNow();
        users.save(user);
        audit.record("user.language_preference_updated", user.id, null);
        return new PreferenceResponse(user.preferredLanguage);
    }
    public SessionsResponse sessions(HttpServletRequest request) {
        SessionContext current = auth.requireSession(request);
        List<SessionResponse> result = sessions.findByUserIdAndRevokedAtIsNullAndExpiresAtAfter(
                        current.user().id, AuthService.utcNow()).stream()
                .map(session -> new SessionResponse(
                        session.id, iso(session.createdAt), iso(session.lastSeenAt),
                        iso(session.expiresAt), session.id.equals(current.session().id))).toList();
        return new SessionsResponse(result);
    }
    public OkResponse revokeSession(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        AuthSession session = sessions.findById(id)
                .filter(value -> value.userId.equals(user.id) && value.revokedAt == null)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "Session not found."));
        session.revokedAt = AuthService.utcNow();
        sessions.save(session);
        audit.record("auth.session_revoked", user.id, session.id);
        rooms.disconnectUser(user.id);
        return new OkResponse(true);
    }
    public OkResponse logout(HttpServletRequest request, HttpServletResponse response) {
        SessionContext session = auth.resolveSession(request);
        if (session != null) {
            session.session().revokedAt = AuthService.utcNow();
            sessions.save(session.session());
            audit.record("auth.logout", session.user().id, session.session().id);
            rooms.disconnectUser(session.user().id);
        }
        auth.clearCookie(response);
        return new OkResponse(true);
    }
    @Transactional
    public OkResponse verifyEmail(TokenRequest body) {
        AuthTokenEntity token = findToken(body == null ? null : body.token(), "verify-email");
        token.usedAt = AuthService.utcNow();
        tokens.save(token);
        UserEntity user = users.findById(token.userId).orElseThrow();
        user.emailVerified = true;
        user.updatedAt = AuthService.utcNow();
        users.save(user);
        audit.record("auth.email_verified", user.id, user.id);
        return new OkResponse(true);
    }
    public org.springframework.http.ResponseEntity<MessageResponse> forgotPassword(
            Map<String, Object> body) {
        String email = body != null && body.get("email") instanceof String value
                ? value.trim().toLowerCase() : "";
        users.findByEmail(email).ifPresent(user -> {
            String rawToken = createToken(user.id, "reset-password", 0.5);
            String resetUrl = mail.actionUrl("reset-password", rawToken);
            mail.sendActionEmail(email, "Đặt lại mật khẩu Trans Meet",
                    "Đặt lại mật khẩu", "Yêu cầu khôi phục tài khoản",
                    "Chúng tôi đã nhận được yêu cầu đặt lại mật khẩu cho tài khoản Trans Meet của bạn.",
                    "Tạo mật khẩu mới", resetUrl,
                    "Liên kết đặt lại mật khẩu có hiệu lực trong 30 phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.",
                    "Mở " + resetUrl + " để đặt lại mật khẩu.");
        });
        return org.springframework.http.ResponseEntity.ok(
                new MessageResponse("If the account exists, recovery instructions have been sent."));
    }
    @Transactional
    public OkResponse resetPassword(ResetPasswordRequest body) {
        String password = body == null || body.password() == null ? "" : body.password();
        if (password.length() < 12 || password.length() > 128) {
            throw invalid("Password must contain 12-128 characters.");
        }
        AuthTokenEntity token = findToken(body.token(), "reset-password");
        LocalDateTime now = AuthService.utcNow();
        List<AuthTokenEntity> resetTokens = tokens.findByUserIdAndKindAndUsedAtIsNull(token.userId, "reset-password");
        resetTokens.forEach(value -> value.usedAt = now);
        tokens.saveAll(resetTokens);
        UserEntity user = users.findById(token.userId).orElseThrow();
        user.passwordHash = auth.encodePassword(password);
        user.updatedAt = now;
        users.save(user);
        List<AuthSession> activeSessions =
                sessions.findByUserIdAndRevokedAtIsNullAndExpiresAtAfter(user.id, now);
        activeSessions.forEach(session -> session.revokedAt = now);
        sessions.saveAll(activeSessions);
        token.usedAt = now;
        tokens.save(token);
        audit.record("auth.password_reset", user.id, user.id);
        rooms.disconnectUser(user.id);
        return new OkResponse(true);
    }
    @Transactional
    public OkResponse deleteAccount(
            HttpServletRequest request, HttpServletResponse response, Map<String, Object> body) {
        UserEntity user = auth.requireUser(request);
        String password = body != null && body.get("password") instanceof String value ? value : "";
        SessionContext context = auth.requireSession(request);
        if (password.isBlank() || !auth.matchesPassword(password, user.passwordHash)) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "The password is incorrect.");
        }
        rooms.closeForAccountDeletion(user.id);
        LocalDateTime now = AuthService.utcNow();
        List<AuthSession> activeSessions = sessions
                .findByUserIdAndRevokedAtIsNullAndExpiresAtAfter(user.id, now);
        activeSessions.forEach(session -> session.revokedAt = now);
        sessions.saveAll(activeSessions);
        audit.record("auth.account_deleted", user.id, user.id);
        DeletionTombstoneEntity tombstone = new DeletionTombstoneEntity();
        tombstone.id = UUID.randomUUID().toString();
        tombstone.subject = AuthService.hash(user.id);
        tombstone.deletedAt = AuthService.utcNow();
        tombstones.save(tombstone);
        users.delete(user);
        auth.clearCookie(response);
        return new OkResponse(true);
    }

    private String createToken(String userId, String kind, double hours) {
        String raw = AuthService.randomToken();
        AuthTokenEntity token = new AuthTokenEntity();
        token.id = UUID.randomUUID().toString();
        token.userId = userId;
        token.tokenHash = AuthService.hash(raw);
        token.kind = kind;
        token.expiresAt = AuthService.utcNow().plusSeconds((long) (hours * 3600));
        tokens.save(token);
        return raw;
    }

    private AuthTokenEntity findToken(String rawToken, String kind) {
        if (rawToken == null || rawToken.isBlank()) throw invalid("Token is required.");
        return tokens.findFirstByTokenHashAndKindAndUsedAtIsNullAndExpiresAtAfter(
                        AuthService.hash(rawToken), kind, AuthService.utcNow())
                .orElseThrow(() -> invalid(kind.equals("verify-email")
                        ? "Verification token is invalid or expired."
                        : "Reset token is invalid or expired."));
    }

    private static UserResponseDto userSummary(UserEntity user) {
        return new UserResponseDto(user.id, user.email, user.emailVerified, user.preferredLanguage);
    }

    private static String iso(LocalDateTime value) {
        return value.toInstant(ZoneOffset.UTC).toString();
    }

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_INPUT", message);
    }
}

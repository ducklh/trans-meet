package io.transmeet.service;

import io.transmeet.exception.ApiException;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import io.transmeet.exception.ApiException;
import io.transmeet.repository.*;

import io.transmeet.config.TransMeetProperties;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Base64;
import java.util.HexFormat;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class AuthService {
    public static final String SESSION_ATTRIBUTE = "transmeet.session";
    public static final String USER_ATTRIBUTE = "transmeet.user";
    private static final SecureRandom RANDOM = new SecureRandom();

    private final SessionRepository sessions;
    private final UserRepository users;
    private final PasswordEncoder passwordEncoder;
    private final TransMeetProperties properties;
    private final String dummyPasswordHash;

    public AuthService(
            SessionRepository sessions,
            UserRepository users,
            PasswordEncoder passwordEncoder,
            TransMeetProperties properties) {
        this.sessions = sessions;
        this.users = users;
        this.passwordEncoder = passwordEncoder;
        this.properties = properties;
        this.dummyPasswordHash = passwordEncoder.encode(randomToken());
    }

    public static String randomToken() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    public static String hash(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException exception) {
    throw new IllegalStateException("SHA-256 is required by the Java runtime.", exception);
        }
    }

    public static boolean secureEqual(String left, String right) {
    if (left == null || right == null) return false;
        return MessageDigest.isEqual(left.getBytes(StandardCharsets.UTF_8), right.getBytes(StandardCharsets.UTF_8));
    }

    @Transactional
    public SessionContext resolveSession(HttpServletRequest request) {
        Object existing = request.getAttribute(SESSION_ATTRIBUTE);
    if (existing instanceof SessionEntity session) {
            UserEntity user = (UserEntity) request.getAttribute(USER_ATTRIBUTE);
            return user == null ? null : new SessionContext(session, user);
        }
        String token = cookieValue(request, sessionCookieName());
    if (token == null || token.isBlank()) return null;
        LocalDateTime now = utcNow();
        SessionEntity session = sessions.findByTokenHash(hash(token)).orElse(null);
    if (session == null || session.revokedAt != null
                || !session.expiresAt.isAfter(now) || !session.idleExpires.isAfter(now)) return null;
        UserEntity user = users.findById(session.userId).orElse(null);
    if (user == null || user.locked) {
        session.revokedAt = now;
        sessions.save(session);
        return null;
    }
        session.lastSeenAt = now;
        session.idleExpires = min(now.plusHours(properties.idleHours()), session.expiresAt);
        sessions.save(session);
        request.setAttribute(SESSION_ATTRIBUTE, session);
        request.setAttribute(USER_ATTRIBUTE, user);
    return new SessionContext(session, user);
    }

    public SessionContext resolveToken(String token) {
    if (token == null || token.isBlank()) return null;
    return resolveTokenHash(hash(token));
    }

    public SessionContext resolveSessionId(String id) {
    return touchSessionId(id);
    }

    public SessionContext touchSessionId(String id) {
    if (id == null || id.isBlank()) return null;
        LocalDateTime now = utcNow();
        SessionEntity session = sessions.findById(id).orElse(null);
    if (session == null || session.revokedAt != null
                || !session.expiresAt.isAfter(now) || !session.idleExpires.isAfter(now)) return null;
        UserEntity user = users.findById(session.userId).orElse(null);
    if (user == null || user.locked) {
            session.revokedAt = now;
            sessions.save(session);
            return null;
        }
        session.lastSeenAt = now;
        session.idleExpires = min(now.plusHours(properties.idleHours()), session.expiresAt);
        sessions.save(session);
    return new SessionContext(session, user);
    }

    public SessionContext validateSessionId(String id) {
    if (id == null || id.isBlank()) return null;
        LocalDateTime now = utcNow();
        SessionEntity session = sessions.findById(id).orElse(null);
    if (session == null || session.revokedAt != null
                || !session.expiresAt.isAfter(now) || !session.idleExpires.isAfter(now)) return null;
        UserEntity user = users.findById(session.userId).orElse(null);
        return user == null || user.locked ? null : new SessionContext(session, user);
    }

    public SessionContext requireSession(HttpServletRequest request) {
        SessionContext session = resolveSession(request);
    if (session == null) {
    throw new ApiException(org.springframework.http.HttpStatus.UNAUTHORIZED, "UNAUTHORIZED", "Please sign in.");
        }
        return session;
    }

    public UserEntity requireUser(HttpServletRequest request) {
    return requireSession(request).user();
    }

    public UserEntity requireVerifiedUser(HttpServletRequest request) {
        UserEntity user = requireUser(request);
    if (!user.emailVerified) {
    throw new ApiException(org.springframework.http.HttpStatus.FORBIDDEN, "FORBIDDEN",
                    "Verify your email address before using this feature.");
        }
        return user;
    }

    public String createSession(String userId, HttpServletResponse response) {
        String token = randomToken();
        String csrf = randomToken();
        LocalDateTime now = utcNow();
        SessionEntity session = new SessionEntity();
        session.id = java.util.UUID.randomUUID().toString();
        session.userId = userId;
        session.tokenHash = hash(token);
        session.csrfHash = hash(csrf);
        session.createdAt = now;
        session.lastSeenAt = now;
        session.idleExpires = now.plusHours(properties.idleHours());
        session.expiresAt = now.plusHours(properties.sessionHours());
        sessions.save(session);
    setCookie(response, token, session.expiresAt);
        return csrf;
    }

    public void setCookie(HttpServletResponse response, String token, LocalDateTime expiresAt) {
        boolean production = "production".equalsIgnoreCase(System.getenv("NODE_ENV"));
        boolean secure = properties.cookieSecure() || properties.appBaseUrl().startsWith("https://") || production;
        ResponseCookie cookie = ResponseCookie.from(sessionCookieName(), token)
                .httpOnly(true)
                .secure(secure)
                .sameSite("Lax")
                .path("/")
                .maxAge(java.time.Duration.between(LocalDateTime.now(ZoneOffset.UTC), expiresAt))
                .build();
        response.addHeader(HttpHeaders.SET_COOKIE, cookie.toString());
    }

    public void clearCookie(HttpServletResponse response) {
        boolean production = "production".equalsIgnoreCase(System.getenv("NODE_ENV"));
        boolean secure = properties.cookieSecure() || properties.appBaseUrl().startsWith("https://") || production;
        ResponseCookie cookie = ResponseCookie.from(sessionCookieName(), "")
                .httpOnly(true)
                .secure(secure)
                .sameSite("Lax")
                .path("/")
                .maxAge(0)
                .build();
        response.addHeader(HttpHeaders.SET_COOKIE, cookie.toString());
    }

    public boolean matchesPassword(String password, String passwordHash) {
        return passwordEncoder.matches(password, passwordHash);
    }

    public String encodePassword(String password) {
        return passwordEncoder.encode(password);
    }

    public String dummyPasswordHash() {
        return dummyPasswordHash;
    }

    public static LocalDateTime utcNow() {
        return LocalDateTime.now(ZoneOffset.UTC);
    }

    public static LocalDateTime min(LocalDateTime left, LocalDateTime right) {
        return left.isBefore(right) ? left : right;
    }

    public String sessionCookieName() {
        return "production".equalsIgnoreCase(System.getenv("NODE_ENV")) ? "__Host-transmeet" : properties.cookieName();
    }

    private String cookieValue(HttpServletRequest request, String name) {
        Cookie[] cookies = request.getCookies();
    if (cookies == null) return null;
    for (Cookie cookie : cookies) {
    if (name.equals(cookie.getName())) return cookie.getValue();
        }
        return null;
    }

    private SessionContext resolveTokenHash(String tokenHash) {
        LocalDateTime now = utcNow();
        SessionEntity session = sessions.findByTokenHash(tokenHash).orElse(null);
    if (session == null || session.revokedAt != null
                || !session.expiresAt.isAfter(now) || !session.idleExpires.isAfter(now)) return null;
        UserEntity user = users.findById(session.userId).orElse(null);
    if (user == null || user.locked) {
            session.revokedAt = now;
            sessions.save(session);
            return null;
        }
        session.lastSeenAt = now;
        session.idleExpires = min(now.plusHours(properties.idleHours()), session.expiresAt);
        sessions.save(session);
    return new SessionContext(session, user);
    }
}

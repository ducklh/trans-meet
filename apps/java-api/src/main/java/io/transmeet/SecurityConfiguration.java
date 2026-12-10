package io.transmeet;

import io.transmeet.exception.ApiException;

import io.transmeet.service.*;

import io.transmeet.entity.*;
import io.transmeet.repository.*;

import io.transmeet.config.AppConfiguration;
import io.transmeet.config.TransMeetProperties;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.URI;
import java.util.List;
import java.util.Optional;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.http.HttpMethod;
import org.springframework.security.crypto.argon2.Argon2PasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;
import org.springframework.web.servlet.HandlerMapping;

import static org.springframework.http.HttpStatus.FORBIDDEN;

@Configuration
class SecurityConfiguration {
    @Bean
    SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        // Existing request filters and application services enforce origin, CSRF, authentication, and authorization.
        return http
                .authorizeHttpRequests(authorize -> authorize.anyRequest().permitAll())
                .csrf(AbstractHttpConfigurer::disable)
                .formLogin(AbstractHttpConfigurer::disable)
                .httpBasic(AbstractHttpConfigurer::disable)
                .build();
    }

    @Bean
    PasswordEncoder passwordEncoder() {
        return new Argon2PasswordEncoder(16, 32, 1, 65536, 3);
    }

    @Bean
    WebMvcConfigurer rateLimitConfigurer(RedisRateLimitInterceptor rateLimiter) {
        return new WebMvcConfigurer() {
            @Override
            public void addInterceptors(InterceptorRegistry registry) {
                registry.addInterceptor(rateLimiter).addPathPatterns("/api/**");
            }
        };
    }
}

@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 10)
class BrowserSecurityFilter extends OncePerRequestFilter {
    private final TransMeetProperties properties;
    private final AuthService authService;
    private final ObjectMapper objectMapper;

    BrowserSecurityFilter(TransMeetProperties properties, AuthService authService, ObjectMapper objectMapper) {
        this.properties = properties;
        this.authService = authService;
        this.objectMapper = objectMapper;
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        request.setAttribute("requestId", java.util.UUID.randomUUID().toString());
        if (request.getRequestURI().startsWith("/health/")) {
            chain.doFilter(request, response);
            return;
        }
        String origin = request.getHeader("Origin");
        String referer = request.getHeader("Referer");
        boolean originAllowed = isAllowedOrigin(origin, referer, request.getHeader("Sec-Fetch-Site"));
        boolean ticketedCodespacesSocket = request.getRequestURI().matches("/api/v1/rooms/[^/]+/events/?")
                && "http://localhost:3000".equals(origin)
                && request.getHeader("Sec-WebSocket-Protocol") != null
                && java.util.Arrays.stream(request.getHeader("Sec-WebSocket-Protocol").split(","))
                        .map(String::trim)
                        .anyMatch(protocol -> protocol.matches("trans-meet-ticket\\.[A-Za-z0-9_-]{43}"))
                && properties.codespaces() != null
                && properties.codespaces().name() != null
                && properties.codespaces().name().matches("[a-z0-9-]+")
                && properties.codespaces().domain() != null
                && properties.codespaces().domain().matches("[a-z0-9.-]+");
        originAllowed = originAllowed || ticketedCodespacesSocket;
        boolean safe = HttpMethod.GET.matches(request.getMethod())
                || HttpMethod.HEAD.matches(request.getMethod())
                || HttpMethod.OPTIONS.matches(request.getMethod());
        if ((origin != null && !originAllowed) || (!safe && !originAllowed)) {
            writeError(response, request, FORBIDDEN.value(), "FORBIDDEN", "Origin is not allowed.");
            return;
        }
        if (safe) {
            chain.doFilter(request, response);
            return;
        }
        SessionContext context = authService.resolveSession(request);
        if (context == null) {
            chain.doFilter(request, response);
            return;
        }
        String csrf = request.getHeader("X-CSRF-Token");
        if (csrf == null || !AuthService.secureEqual(context.session().csrfHash, AuthService.hash(csrf))) {
            writeError(response, request, FORBIDDEN.value(), "FORBIDDEN", "CSRF token is missing or invalid.");
            return;
        }
        request.setAttribute(AuthService.SESSION_ATTRIBUTE, context.session());
        request.setAttribute(AuthService.USER_ATTRIBUTE, context.user());
        chain.doFilter(request, response);
    }

    private void writeError(
            HttpServletResponse response, HttpServletRequest request, int status, String code, String message)
            throws IOException {
        response.setStatus(status);
        response.setContentType("application/json");
        objectMapper.writeValue(response.getOutputStream(), java.util.Map.of(
                "error", java.util.Map.of(
                        "code", code,
                        "message", message,
                        "requestId", request.getAttribute("requestId")
                )
        ));
    }

    private boolean isAllowedOrigin(String origin, String referer, String fetchSite) {
        List<String> allowedOrigins = AppConfiguration.allowedOrigins(properties);
        if (origin != null && allowedOrigins.contains(origin)) return true;
        if (properties.codespaces() == null
                || properties.codespaces().name() == null
                || !properties.codespaces().name().matches("[a-z0-9-]+")
                || properties.codespaces().domain() == null
                || !properties.codespaces().domain().matches("[a-z0-9.-]+")
                || !("http://localhost:3000".equals(origin) || "http://localhost:3001".equals(origin))) {
            return false;
        }
        String codespaceOrigin = allowedOrigins.get(0);
        if ("same-origin".equals(fetchSite)) return true;
        if (referer == null) return false;
        try {
            URI parsedReferer = URI.create(referer);
            String refererOrigin = parsedReferer.getScheme() + "://" + parsedReferer.getAuthority();
            return parsedReferer.getScheme() != null
                    && parsedReferer.getAuthority() != null
                    && (codespaceOrigin.equals(refererOrigin) || origin.equals(refererOrigin));
        } catch (IllegalArgumentException exception) {
            return false;
        }
    }
}

@Component
class RedisRateLimitInterceptor implements HandlerInterceptor {
    private static final long FIFTEEN_MINUTES = 900_000L;
    private static final DefaultRedisScript<Long> INCREMENT_SCRIPT = new DefaultRedisScript<>(
            "local count = redis.call('INCR', KEYS[1]); "
                    + "if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); end; "
                    + "return count;",
            Long.class
    );
    private final StringRedisTemplate redis;

    RedisRateLimitInterceptor(StringRedisTemplate redis) {
        this.redis = redis;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) {
        String path = request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE) instanceof String pattern
                ? pattern : request.getRequestURI();
        Optional<RateLimitPolicy> selectedPolicy = policyFor(path);
        if (selectedPolicy.isEmpty()) return true;
        RateLimitPolicy policy = selectedPolicy.orElseThrow();
        String ip = request.getRemoteAddr() == null ? "unknown" : request.getRemoteAddr();
        String key = "api:rate:" + ip + ":" + path + ":" + policy.windowMillis();
        Long count = redis.execute(INCREMENT_SCRIPT, List.of(key), Long.toString(policy.windowMillis()));
        if (count != null && count > policy.maxRequests()) {
            throw new ApiException(org.springframework.http.HttpStatus.TOO_MANY_REQUESTS, "RATE_LIMITED", "Too many requests.");
        }
        return true;
    }

    static Optional<RateLimitPolicy> policyFor(String path) {
        if (path.matches(".*/auth/(register|login|verify-email|forgot-password|reset-password|account)$")) {
            return Optional.of(new RateLimitPolicy(20, FIFTEEN_MINUTES));
        }
        return Optional.empty();
    }

    record RateLimitPolicy(int maxRequests, long windowMillis) {}
}
